import { createHash } from 'node:crypto';
import type { Locator as PwLocator, Page } from 'playwright';
import {
  captureAriaSnapshot,
  guardOrigin,
  SAFETY_STOP_MARK,
  watchStoppedNavigation,
  type FlowExecutor,
  type FlowResult,
  type Logger,
  type OriginGuard,
  type StepResult,
} from '@smokejumper/core';
import { resolveSpecUrl, type Flow, type Spec } from '@smokejumper/spec';
import { ActionCache, cacheKey } from './cache';
import type { ModelClient } from './model-client';
import { buildResolverPrompt } from './prompts/resolver';
import { parseExpectRule, parseStepRule } from './rules';
import { urlAssertionHolds } from './url-match';
import {
  ResolverExpectOutputSchema,
  ResolverStepOutputSchema,
  type Action,
  type Assertion,
  type CacheEntry,
  type Locator,
} from './schemas';

export interface FlowExecutorOptions {
  cacheDir: string;
  client: ModelClient | null;
  model: string;
  log: Logger;
  /** milliseconds; the defaults are the design doc's: 5000 to resolve a locator and to act, 2000 for network idle, 300 to settle */
  timeouts?: { resolveMs?: number; actionMs?: number; idleMs?: number; settleMs?: number };
}

export interface ConfiguredFlowExecutor extends FlowExecutor {
  warnings(): string[];
}

type Skip = 'skipped-budget' | 'skipped-no-model';
const POLL_MS = 100;
/** Haiku 5.5 thinks by default and thinking counts toward max_tokens, so the cap leaves room for both (D231). */
const RESOLVER_MAX_TOKENS = 4000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** A step left the app origin (D151); never healed, never retried through the model. */
class OffOriginError extends Error {
  constructor(readonly origin: string) {
    super(`navigated off-origin to ${origin}`);
    this.name = 'OffOriginError';
  }
}
/**
 * A step's navigation was stopped by the signed-in guard (D304): a flow cannot sign out of a signed-in run. The step fails
 * at once, is never retried, and is never healed (the click would be stopped again, after a paid model call).
 */
class SafetyStopError extends Error {
  constructor(readonly path: string) {
    super(`${SAFETY_STOP_MARK} ${path}: a flow cannot sign out of, or delete in, a signed-in run, so this step fails at once and is not retried or healed`);
    this.name = 'SafetyStopError';
  }
}
/** The stop on record for the whole flow (a navigation the guard stopped in any tab), or null. */
type Halted = () => SafetyStopError | null;
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0] as string;

function locate(page: Page, t: Locator): PwLocator {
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

export function createFlowExecutor(opts: FlowExecutorOptions): ConfiguredFlowExecutor {
  const { client, model, log } = opts;
  const resolveMs = opts.timeouts?.resolveMs ?? 5000;
  const actionMs = opts.timeouts?.actionMs ?? 5000;
  const idleMs = opts.timeouts?.idleMs ?? 2000;
  const settleMs = opts.timeouts?.settleMs ?? 300;
  const warnings: string[] = [];
  const warn = (w: string): void => {
    if (!warnings.includes(w)) warnings.push(w);
  };
  const caches = new Map<string, Promise<ActionCache>>();
  const cacheFor = (spec: Spec): Promise<ActionCache> => {
    let p = caches.get(spec.id);
    if (!p) {
      p = ActionCache.load(opts.cacheDir, spec.id, spec.frontmatter.route).then((c) => {
        for (const w of c.warnings) warn(w);
        return c;
      });
      caches.set(spec.id, p);
    }
    return p;
  };

  /** One action, then the origin check: a navigation the guard aborted, or a page that is not on the app origin, fails the step. */
  async function runAction(page: Page, action: Action, base: URL, guard: OriginGuard, halted: Halted): Promise<string | undefined> {
    let fp: string | undefined;
    // a navigation the signed-in guard stops never commits, so the action would wait for it until its own timeout
    const watch = watchStoppedNavigation(page);
    try {
      const performing = perform(page, action, base, halted);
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

  async function perform(page: Page, action: Action, base: URL, halted: Halted): Promise<string | undefined> {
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

  async function runActions(page: Page, actions: Action[], base: URL, guard: OriginGuard, halted: Halted): Promise<string | undefined> {
    let first: string | undefined;
    for (const a of actions) {
      // a stop that landed during an earlier action (a tab it opened, a handler that awaited) ends the step before the next one acts
      const stop = halted();
      if (stop !== null) throw stop;
      const fp = await runAction(page, a, base, guard, halted);
      first ??= fp;
    }
    return first;
  }

  /** The first rule alternative that needs no element, or whose element is unique and visible, within the resolve time. */
  async function firstResolvable(page: Page, alternatives: Action[]): Promise<Action | null> {
    return pollUntil(resolveMs, async () => {
      for (const alt of alternatives) {
        if (!('target' in alt) || alt.target === undefined) return alt;
        if ((await locate(page, alt.target).filter({ visible: true }).count()) === 1) return alt;
      }
      return null;
    });
  }

  async function check(page: Page, base: URL, assertions: Assertion[]): Promise<void> {
    for (const a of assertions) {
      if (a.kind === 'url') {
        const ok = await pollUntil(resolveMs, async () => (urlAssertionHolds(page.url(), base.href, a.pathIncludes, a.anchored === true) ? true : null));
        if (ok) continue;
        const landed = new URL(page.url());
        if (landed.origin !== base.origin) throw new Error(`the page is on ${landed.origin}, not ${base.origin}`);
        throw new Error(`the URL ${landed.pathname}${landed.search} does not match ${JSON.stringify(a.pathIncludes)}`);
      }
      const visible = locate(page, a.target).filter({ visible: true });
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

  async function settle(page: Page): Promise<void> {
    await page.waitForLoadState('networkidle', { timeout: idleMs }).catch(() => undefined);
    await page.waitForTimeout(settleMs);
  }

  type FlowRun = Pick<FlowResult, 'status' | 'steps' | 'expect' | 'error'> & { retryable?: boolean };

  /**
   * The steps of one attempt of a flow. What its steps would write to the cache is held until the attempt ends and written
   * only when no stop is on record then: a navigation that the guard stopped can land during the settle of the step that
   * started it, or during a later step or the expectation, and the step that started it is not told from the one that was
   * running when it landed, so a flow that ended with a stop remembers none of its steps (F7, B2, D354). A flow that ended for
   * any other reason writes them all, as before, so a retry finds them.
   */
  async function runFlow(
    page: Page,
    spec: Spec,
    flow: Flow,
    base: URL,
    guard: OriginGuard,
    setPhase: (p: string) => void,
    counters: { calls: number },
    stoppedPath: () => string | null,
  ): Promise<FlowRun> {
    const cache = await cacheFor(spec);
    const held: CacheEntry[] = [];
    try {
      return await runSteps(page, spec, flow, base, guard, setPhase, counters, stoppedPath, cache, held);
    } finally {
      if (stoppedPath() === null) for (const entry of held) cache.set(entry);
    }
  }

  async function runSteps(
    page: Page,
    spec: Spec,
    flow: Flow,
    base: URL,
    guard: OriginGuard,
    setPhase: (p: string) => void,
    counters: { calls: number },
    stoppedPath: () => string | null,
    cache: ActionCache,
    held: CacheEntry[],
  ): Promise<FlowRun> {
    const route = spec.frontmatter.route;
    const steps: StepResult[] = [];
    let offOrigin = false;
    let safetyStopped = false;
    // a navigation the guard stopped after an action had returned (B6): a flow-wide fact, read before every model call and retry
    const lateStop: Halted = () => {
      const path = stoppedPath();
      return path === null ? null : new SafetyStopError(path);
    };

    // What the step that is being resolved would write to the cache: held once the step has passed its settle check (F7).
    const pending: { entry: CacheEntry | undefined } = { entry: undefined };

    async function resolveStep(index: number, text: string): Promise<StepResult> {
      const key = cacheKey(route, flow.id, index, text);
      const cached = cache.get(key);
      let healedFrom: Action[] | undefined;
      let lastError = '';
      const done = (status: StepResult['status'], resolvedBy?: StepResult['resolvedBy'], error?: string): StepResult => ({
        index,
        text,
        status,
        ...(resolvedBy ? { resolvedBy } : {}),
        ...(error !== undefined ? { error } : {}),
      });
      const remember = (actions: Action[], fp: string | undefined, by: 'rules' | 'model'): void => {
        pending.entry = {
          key,
          flowId: flow.id,
          stepIndex: index,
          stepText: text,
          kind: 'step',
          actions,
          ...(fp ? { domFingerprint: fp } : {}),
          resolvedBy: by,
          ...(by === 'model' ? { model } : {}),
          updatedAt: new Date().toISOString(),
          ...(healedFrom ? { healedFrom } : {}),
        };
      };

      // leaving the app is deterministic: the step fails without a retry, and a retry would request the other origin again
      const leftApp = (origin: string, resolvedBy?: StepResult['resolvedBy']): StepResult => {
        offOrigin = true;
        return done('failed', resolvedBy, new OffOriginError(origin).message);
      };

      // the signed-in guard stopped the step's navigation: deterministic, so no rules, no model, no retry
      const stoppedBy = (e: SafetyStopError, resolvedBy: StepResult['resolvedBy']): StepResult => {
        safetyStopped = true;
        return done('failed', resolvedBy, e.message);
      };

      // a page that drifted off the app (a timer, a late redirect) is never snapshotted or sent to the model
      const drifted = guard.foreignOrigin(page);
      if (drifted !== null) return leftApp(drifted);

      // A navigation that the guard stopped after an earlier step returned, in another tab, or while the page loaded is on record:
      // a cached or rule action must not act on the half-navigating page, and no step goes on once the flow cannot (F5, D352).
      const resolvedBy = (): StepResult['resolvedBy'] => (healedFrom ? 'cache' : lastError ? 'rules' : undefined);
      const stopBefore = (): StepResult | null => {
        const halted = lateStop();
        return halted === null ? null : stoppedBy(halted, resolvedBy());
      };
      const stoppedAtStart = stopBefore();
      if (stoppedAtStart !== null) return stoppedAtStart;

      if (cached?.kind === 'step' && cached.actions && cached.actions.length > 0) {
        try {
          const fp = await runActions(page, cached.actions, base, guard, lateStop);
          if (cached.domFingerprint && fp && fp !== cached.domFingerprint) {
            warn(`${spec.id} flow ${flow.id} step ${index} ("${text}"): the target element differs from the one cached`);
          }
          return done('passed', 'cache');
        } catch (e) {
          if (e instanceof OffOriginError) return leftApp(e.origin, 'cache');
          if (e instanceof SafetyStopError) return stoppedBy(e, 'cache');
          healedFrom = cached.actions;
          lastError = msg(e);
        }
      }

      const alternatives = parseStepRule(text);
      if (alternatives) {
        const alt = await firstResolvable(page, alternatives);
        // the stop can land while the element is looked for; the action is what it would act on (F5)
        const stoppedWhileLooking = stopBefore();
        if (stoppedWhileLooking !== null) return stoppedWhileLooking;
        if (alt) {
          try {
            const fp = await runActions(page, [alt], base, guard, lateStop);
            remember([alt], fp, 'rules');
            return done(healedFrom ? 'healed' : 'passed', 'rules');
          } catch (e) {
            if (e instanceof OffOriginError) return leftApp(e.origin, 'rules');
            if (e instanceof SafetyStopError) return stoppedBy(e, 'rules');
            lastError = msg(e);
          }
        }
      }

      // a stopped navigation leaves the page half-navigating: with no model it is a failure, not a step left to a model that is not there (F6),
      // and with one it is not snapshotted and no paid call is made for a flow that cannot go on
      const stoppedBeforeModel = stopBefore();
      if (stoppedBeforeModel !== null) return stoppedBeforeModel;
      if (!client) {
        if (healedFrom) return done('failed', undefined, `the cached actions no longer work (${lastError}) and no model is configured to heal the step`);
        // a rule action that ran and threw is a real failure; only a step nothing could resolve needs a model
        return lastError ? done('failed', 'rules', lastError) : done('skipped-no-model');
      }
      // an earlier attempt (cached or rule actions) can have left the app without the guard seeing it: a redirect hop is not routed
      const strayed = guard.foreignOrigin(page);
      if (strayed !== null) return leftApp(strayed, resolvedBy());
      const prompt = buildResolverPrompt({
        mode: 'step',
        text,
        url: page.url(),
        ariaSnapshot: await captureAriaSnapshot(page),
        ...(lastError ? { previousError: lastError } : {}),
      });
      const res = await client.call('resolver', { model, system: prompt.system, user: prompt.user, schema: ResolverStepOutputSchema, maxTokens: RESOLVER_MAX_TOKENS });
      if (!res.ok) {
        if (res.reason === 'budget') return done('skipped-budget');
        return done('failed', undefined, `the model gave no usable actions (${res.reason}${res.error ? `: ${res.error}` : ''})`);
      }
      counters.calls += 1;
      try {
        // the stop can land while the model is asked (a second or more): runActions reads it before the first action (B3, D354)
        const fp = await runActions(page, res.value.actions, base, guard, lateStop);
        remember(res.value.actions, fp, 'model');
        return done(healedFrom ? 'healed' : 'passed', 'model');
      } catch (e) {
        if (e instanceof OffOriginError) return leftApp(e.origin, 'model');
        if (e instanceof SafetyStopError) return stoppedBy(e, 'model');
        return done('failed', 'model', msg(e));
      }
    }

    let skipped: Skip | null = null;
    for (const [index, text] of flow.steps.entries()) {
      if (skipped) {
        steps.push({ index, text, status: skipped });
        continue;
      }
      setPhase(`flow:${flow.id}:${index}`);
      pending.entry = undefined;
      const step = await resolveStep(index, text);
      steps.push(step);
      if (step.status === 'failed') return { status: 'failed', retryable: !offOrigin && !safetyStopped && stoppedPath() === null, steps, error: `step ${index} ("${text}") failed: ${step.error ?? ''}` };
      if (step.status === 'skipped-budget' || step.status === 'skipped-no-model') skipped = step.status;
      else {
        await settle(page);
        // the navigation that the step started after its action returned lands here, or in the next step
        const late = lateStop();
        if (late !== null) {
          steps[steps.length - 1] = { ...step, status: 'failed', error: late.message };
          return { status: 'failed', retryable: false, steps, error: `step ${index} ("${text}") failed: ${late.message}` };
        }
        // the step passed and nothing stopped it yet: held, and written when the flow ends with no stop on record (B2)
        if (pending.entry !== undefined) held.push(pending.entry);
      }
    }

    // a redirect or timer that lands during the last settle is seen here when no expectation checks the origin (D151)
    if (flow.expect === undefined && skipped === null) {
      const drifted = guard.foreignOrigin(page);
      if (drifted !== null) return { status: 'failed', retryable: false, steps, error: new OffOriginError(drifted).message };
    }

    const expectText = flow.expect;
    let expectResult: FlowResult['expect'];
    if (expectText !== undefined) {
      if (skipped) {
        expectResult = { text: expectText, status: skipped };
      } else {
        setPhase(`flow:${flow.id}:${steps.length}`);
        expectResult = await resolveExpect(spec, flow, steps.length, expectText, page, base, guard, cache, counters, lateStop);
        if (expectResult.status === 'skipped-budget' || expectResult.status === 'skipped-no-model') skipped = expectResult.status;
      }
    }
    if (expectResult?.status === 'failed') {
      return { status: 'failed', steps, expect: expectResult, error: `expectation (${expectText}) not met: ${expectResult.error ?? ''}` };
    }
    const status: FlowResult['status'] = skipped ?? (steps.some((s) => s.status === 'healed') ? 'healed' : 'passed');
    return { status, steps, ...(expectResult ? { expect: expectResult } : {}) };
  }

  async function resolveExpect(
    spec: Spec,
    flow: Flow,
    index: number,
    text: string,
    page: Page,
    base: URL,
    guard: OriginGuard,
    cache: ActionCache,
    counters: { calls: number },
    lateStop: () => SafetyStopError | null,
  ): Promise<NonNullable<FlowResult['expect']>> {
    const route = spec.frontmatter.route;
    const drifted = guard.foreignOrigin(page);
    if (drifted !== null) return { text, status: 'failed', error: new OffOriginError(drifted).message };
    // a stopped navigation leaves the page half-navigating: nothing is checked on it, and no model is asked about it (B6)
    const halted = lateStop();
    if (halted !== null) return { text, status: 'failed', error: halted.message };
    const key = cacheKey(route, flow.id, index, text);
    const remember = (assertions: Assertion[], by: 'rules' | 'model'): void =>
      cache.set({
        key,
        flowId: flow.id,
        stepIndex: index,
        stepText: text,
        kind: 'expect',
        assertions,
        resolvedBy: by,
        ...(by === 'model' ? { model } : {}),
        updatedAt: new Date().toISOString(),
      });
    const ask = async (previousError?: string) => {
      if (!client) return { skipped: 'skipped-no-model' as const };
      // the cached assertions poll, so a redirect can land after the check at the top: the page is looked at again before it is snapshotted
      const strayed = guard.foreignOrigin(page);
      if (strayed !== null) return { refused: new OffOriginError(strayed).message };
      const late = lateStop();
      if (late !== null) return { refused: late.message };
      const prompt = buildResolverPrompt({
        mode: 'expect',
        text,
        url: page.url(),
        ariaSnapshot: await captureAriaSnapshot(page),
        ...(previousError ? { previousError } : {}),
      });
      const res = await client.call('resolver', { model, system: prompt.system, user: prompt.user, schema: ResolverExpectOutputSchema, maxTokens: RESOLVER_MAX_TOKENS });
      if (!res.ok) return res.reason === 'budget' ? { skipped: 'skipped-budget' as const } : { error: `${res.reason}${res.error ? `: ${res.error}` : ''}` };
      counters.calls += 1;
      return { assertions: res.value.assertions };
    };

    // The checks poll, so a navigation that the guard stopped can land while one runs: what it read is of a half-navigating
    // page, and it is not remembered as a working expectation (F6).
    const stoppedWhileChecking = (): NonNullable<FlowResult['expect']> | null => {
      const late = lateStop();
      return late === null ? null : { text, status: 'failed', error: late.message };
    };
    const cached = cache.get(key);
    if (cached?.kind === 'expect' && cached.assertions && cached.assertions.length > 0) {
      try {
        await check(page, base, cached.assertions);
        return stoppedWhileChecking() ?? { text, status: 'passed' };
      } catch (e) {
        // D34: a cached assertion never heals; the model may only propose a replacement for a person to review.
        const error = msg(e);
        const proposal = await ask(error);
        if ('refused' in proposal) return { text, status: 'failed', error: proposal.refused };
        return { text, status: 'failed', error, ...('assertions' in proposal ? { proposed: proposal.assertions } : {}) };
      }
    }
    const byRule = parseExpectRule(text);
    if (byRule) {
      try {
        await check(page, base, byRule);
      } catch (e) {
        return { text, status: 'failed', error: msg(e) };
      }
      const stoppedByRule = stoppedWhileChecking();
      if (stoppedByRule !== null) return stoppedByRule;
      remember(byRule, 'rules');
      return { text, status: 'passed' };
    }
    const answer = await ask();
    if ('refused' in answer) return { text, status: 'failed', error: answer.refused };
    if ('skipped' in answer) return { text, status: answer.skipped as Skip };
    if ('error' in answer) return { text, status: 'failed', error: `the model gave no usable assertions (${answer.error})` };
    try {
      await check(page, base, answer.assertions);
    } catch (e) {
      return { text, status: 'failed', error: msg(e), proposed: answer.assertions };
    }
    const stoppedByModel = stoppedWhileChecking();
    if (stoppedByModel !== null) return stoppedByModel;
    remember(answer.assertions, 'model');
    return { text, status: 'passed' };
  }

  return {
    warnings: () => [...warnings, ...(client?.warnings ?? [])],
    async run(page, input): Promise<FlowResult> {
      const { spec, flow, baseURL, setPhase } = input;
      const started = Date.now();
      const base = new URL(baseURL);
      const startUrl = resolveSpecUrl(baseURL, spec.frontmatter.url ?? spec.frontmatter.route);
      const counters = { calls: 0 };
      // before the first goto, so not even the first page of a flow can be redirected off the app
      const guard = await guardOrigin(page.context(), base.origin);
      let attempts = 0;
      let outcome: Pick<FlowResult, 'status' | 'steps' | 'expect' | 'error'> & { retryable?: boolean } = { status: 'error', steps: [] };
      // For the whole run, any page of the context: a navigation that starts after an action returned (a timer, an `await`
      // in the page's handler, a `target=_blank` tab) is stopped by the guard later than the per-action watch of runAction (B6).
      const flowWatch = watchStoppedNavigation(page, { anyPage: true });
      try {
        for (let attempt = 1; attempt <= 2; attempt++) {
          attempts = attempt;
          try {
            setPhase(`flow:${flow.id}:0`);
            guard.takeBlocked();
            try {
              await page.goto(startUrl, { waitUntil: 'load', timeout: 30_000 });
            } catch (e) {
              const blocked = guard.takeBlocked();
              throw blocked !== null ? new OffOriginError(blocked) : e;
            }
            outcome = await runFlow(page, spec, flow, base, guard, setPhase, counters, () => flowWatch?.path ?? null);
          } catch (e) {
            if ((e as Error).name === 'CacheError') throw e;
            outcome = { status: 'error', steps: [], error: msg(e) };
            break;
          }
          // only a failed step is retried; an unmet expectation is a result, not flakiness
          if (outcome.status !== 'failed' || !outcome.retryable) break;
          log.debug(`flow ${flow.id} failed on attempt ${attempt}: ${outcome.error ?? ''}`);
        }
      } finally {
        flowWatch?.close();
      }
      await (await cacheFor(spec)).save();
      const viewport = page.viewportSize()?.width ?? 0;
      return {
        specId: spec.id,
        route: spec.frontmatter.route,
        flowId: flow.id,
        viewport,
        status: outcome.status,
        attempts,
        // passed only on a retry: still a pass, but a flow that is not stable
        ...(attempts > 1 && (outcome.status === 'passed' || outcome.status === 'healed') ? { flaky: true } : {}),
        steps: outcome.steps,
        ...(outcome.expect ? { expect: outcome.expect } : {}),
        modelCalls: counters.calls,
        durationMs: Date.now() - started,
        ...(outcome.error !== undefined ? { error: outcome.error } : {}),
      };
    },
  };
}
