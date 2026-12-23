import { createHash } from 'node:crypto';
import type { Locator as PwLocator, Page } from 'playwright';
import { SAFETY_STOP_MARK, watchStoppedNavigation, type OriginGuard } from '@smokejumper/core';
import { resolveSpecUrl } from '@smokejumper/spec';
import { urlAssertionHolds } from './url-match';
import type { Action, Assertion, Locator } from './schemas';

/** milliseconds the executor waits to resolve a locator, to act, for network idle, and to settle after a step */
export interface Timeouts {
  resolveMs: number;
  actionMs: number;
  idleMs: number;
  settleMs: number;
}

/** What one action, one wait or one check needs of the flow it runs in. */
export interface ActionScope {
  page: Page;
  base: URL;
  guard: OriginGuard;
  /** The stop on record for the whole flow (a navigation the guard stopped in any tab), or null. */
  halted: Halted;
  timeouts: Timeouts;
  /** Goes on in a tab that an action opened (D436); called between the actions of one step. */
  followTab?: () => Promise<void>;
}

const POLL_MS = 100;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** A step left the app origin (D151); never healed, never retried through the model. */
export class OffOriginError extends Error {
  constructor(readonly origin: string) {
    super(`navigated off-origin to ${origin}`);
    this.name = 'OffOriginError';
  }
}
/**
 * A step's navigation was stopped by the signed-in guard (D304): a flow cannot sign out of a signed-in run. The step fails
 * at once, is never retried, and is never healed (the click would be stopped again, after a paid model call).
 */
export class SafetyStopError extends Error {
  constructor(readonly path: string) {
    super(`${SAFETY_STOP_MARK} ${path}: a flow cannot sign out of, or delete in, a signed-in run, so this step fails at once and is not retried or healed`);
    this.name = 'SafetyStopError';
  }
}
/** The stop on record for the whole flow (a navigation the guard stopped in any tab), or null. */
export type Halted = () => SafetyStopError | null;
export const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0] as string;

export function locate(page: Page, t: Locator): PwLocator {
  if ('role' in t) return page.getByRole(t.role as Parameters<Page['getByRole']>[0], { name: t.name, ...(t.exact ? { exact: true } : {}) });
  if ('label' in t) return page.getByLabel(t.label);
  if ('placeholder' in t) return page.getByPlaceholder(t.placeholder);
  if ('testId' in t) return page.getByTestId(t.testId);
  if ('text' in t) return page.getByText(t.text);
  return page.locator(t.css);
}

async function pollUntil<T>(ms: number, probe: () => Promise<T | null>): Promise<T | null> {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await probe();
    if (found !== null) return found;
    if (Date.now() >= deadline) return null;
    await sleep(POLL_MS);
  }
}

/** The one visible element a locator names, or an error saying how many it matched. */
async function resolveOne(page: Page, t: Locator, ms: number): Promise<PwLocator> {
  const visible = locate(page, t).filter({ visible: true });
  let seen = 0;
  const found = await pollUntil(ms, async () => {
    seen = await visible.count();
    return seen === 1 ? visible : null;
  });
  if (!found) {
    throw new Error(seen === 0 ? `no visible element matches ${JSON.stringify(t)}` : `${JSON.stringify(t)} matches ${seen} visible elements, expected exactly one`);
  }
  return found;
}

async function fingerprintOf(el: PwLocator): Promise<string> {
  const raw = await el.evaluate((node) => {
    const e = node as HTMLElement & { labels?: NodeListOf<HTMLLabelElement>; value?: string };
    const name = e.getAttribute('aria-label') ?? e.labels?.[0]?.textContent ?? (e.textContent ?? '').trim().slice(0, 80) ?? e.value ?? '';
    return [e.tagName.toLowerCase(), e.getAttribute('role') ?? '', name.trim(), e.id, e.getAttribute('data-testid') ?? ''].join('|');
  });
  return createHash('sha256').update(raw).digest('hex');
}

/** One action, then the origin check: a navigation the guard aborted, or a page that is not on the app origin, fails the step. */
async function runAction(scope: ActionScope, action: Action): Promise<string | undefined> {
  const { page, guard } = scope;
  let fp: string | undefined;
  // a navigation the signed-in guard stops never commits, so the action would wait for it until its own timeout
  const watch = watchStoppedNavigation(page);
  try {
    const performing = perform(scope, action);
    if (watch === undefined) fp = await performing;
    else {
      performing.catch(() => undefined); // the action that lost the race may still fail later: that is no news
      fp = await Promise.race([performing, watch.stopped.then((path) => Promise.reject(new SafetyStopError(path)))]);
    }
  } catch (e) {
    if (e instanceof SafetyStopError) throw e;
    if (watch?.path != null) throw new SafetyStopError(watch.path);
    const blocked = guard.takeBlocked();
    if (blocked !== null) throw new OffOriginError(blocked);
    throw e;
  } finally {
    watch?.close();
  }
  if (watch?.path != null) throw new SafetyStopError(watch.path);
  const foreign = guard.foreignOrigin(page);
  if (foreign !== null) throw new OffOriginError(foreign);
  return fp;
}

async function perform(scope: ActionScope, action: Action): Promise<string | undefined> {
  const { page, base, halted } = scope;
  const { resolveMs, actionMs } = scope.timeouts;
  // A stop that is on record when the action is about to act is read here, after the element was found (that can take
  // seconds) and before it is touched: the per-action watch hears the navigations of its own page only (B3, D354).
  const stopIfHalted = (): void => {
    const stop = halted();
    if (stop !== null) throw stop;
  };
  switch (action.kind) {
    case 'goto': {
      const url = new URL(resolveSpecUrl(base.href, action.path));
      if (url.origin !== base.origin) throw new Error(`goto ${action.path} leaves ${base.origin}`);
      stopIfHalted();
      // a redirect hop is not routable, so where the goto ended is checked by runAction
      await page.goto(url.href, { waitUntil: 'load', timeout: 30_000 });
      return undefined;
    }
    case 'wait':
      await page.waitForTimeout(action.ms);
      return undefined;
    case 'press': {
      if (!action.target) {
        stopIfHalted();
        await page.keyboard.press(action.key);
        return undefined;
      }
      const el = await resolveOne(page, action.target, resolveMs);
      stopIfHalted();
      const fp = await fingerprintOf(el);
      await el.press(action.key, { timeout: actionMs });
      return fp;
    }
    default: {
      const el = await resolveOne(page, action.target, resolveMs);
      stopIfHalted();
      const fp = await fingerprintOf(el);
      if (action.kind === 'click') await el.click({ timeout: actionMs });
      else if (action.kind === 'fill') await el.fill(action.value, { timeout: actionMs });
      else if (action.kind === 'select') await el.selectOption(action.value, { timeout: actionMs });
      else if (action.kind === 'check') await el.check({ timeout: actionMs });
      else await el.uncheck({ timeout: actionMs });
      return fp;
    }
  }
}

export async function runActions(scope: ActionScope, actions: Action[]): Promise<string | undefined> {
  let first: string | undefined;
  for (const [index, a] of actions.entries()) {
    // the next action of one step is for the tab the last one opened
    if (index > 0) await scope.followTab?.();
    // a stop that landed during an earlier action (a tab it opened, a handler that awaited) ends the step before the next one acts
    const stop = scope.halted();
    if (stop !== null) throw stop;
    const fp = await runAction(scope, a);
    first ??= fp;
  }
  return first;
}

/** The first rule alternative that needs no element, or whose element is unique and visible, within the resolve time. */
export async function firstResolvable(scope: ActionScope, alternatives: Action[]): Promise<Action | null> {
  return pollUntil(scope.timeouts.resolveMs, async () => {
    for (const alt of alternatives) {
      if (!('target' in alt) || alt.target === undefined) return alt;
      if ((await locate(scope.page, alt.target).filter({ visible: true }).count()) === 1) return alt;
    }
    return null;
  });
}

async function checkUrl(scope: ActionScope, a: Extract<Assertion, { kind: 'url' }>): Promise<void> {
  const { page, base } = scope;
  const ok = await pollUntil(scope.timeouts.resolveMs, async () => (urlAssertionHolds(page.url(), base.href, a.pathIncludes, a.anchored === true) ? true : null));
  if (ok) return;
  const landed = new URL(page.url());
  if (landed.origin !== base.origin) throw new Error(`the page is on ${landed.origin}, not ${base.origin}`);
  throw new Error(`the URL ${landed.pathname}${landed.search} does not match ${JSON.stringify(a.pathIncludes)}`);
}

export async function check(scope: ActionScope, assertions: Assertion[]): Promise<void> {
  const { resolveMs } = scope.timeouts;
  for (const a of assertions) {
    if (a.kind === 'url') {
      await checkUrl(scope, a);
      continue;
    }
    const visible = locate(scope.page, a.target).filter({ visible: true });
    if (a.kind === 'visible') {
      const ok = await pollUntil(resolveMs, async () => ((await visible.count()) > 0 ? true : null));
      if (!ok) throw new Error(`no visible element matches ${JSON.stringify(a.target)}`);
    } else {
      const ok = await pollUntil(resolveMs, async () => {
        if ((await visible.count()) === 0) return null;
        return (await visible.first().innerText()).includes(a.contains) ? true : null;
      });
      if (!ok) throw new Error(`no visible element matching ${JSON.stringify(a.target)} contains ${JSON.stringify(a.contains)}`);
    }
  }
}

export async function settle(scope: ActionScope): Promise<void> {
  await scope.page.waitForLoadState('networkidle', { timeout: scope.timeouts.idleMs }).catch(() => undefined);
  await scope.page.waitForTimeout(scope.timeouts.settleMs);
}
