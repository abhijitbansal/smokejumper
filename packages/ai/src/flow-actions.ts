import { createHash } from 'node:crypto';
import type { Locator as PwLocator, Page, Response as PwResponse } from 'playwright';
import { destructiveRoute, maskPath, redactAndCut, SAFETY_STOP_MARK, watchStoppedNavigation, type OriginGuard } from '@smokejumper/core';
import { DEFAULT_EXCLUDE_QUERY, resolveSpecUrl } from '@smokejumper/spec';
import { namesADeed, PLACES_NOTE, placesOf, type Places } from './flow-places';
import { watchArrival, type Arrival } from './flow-arrival';
import { coverNote } from './flow-cover';
import { pressOnce, type Press } from './flow-press';
import { nthAnswering, nthOf, visibleOf } from './flow-nth';
import type { TabEffect } from './flow-tabs';
import { clickByLabel, labelToClick, namesPartOfToggle, saidInAnyCase, saysExactly } from './flow-toggles';
import { urlAssertionHolds, urlMismatch } from './url-match';
import type { Action, Assertion, Locator } from './schemas';

/** milliseconds the executor waits to resolve a locator, to act, for network idle, and to settle after a step */
export interface Timeouts {
  resolveMs: number;
  actionMs: number;
  idleMs: number;
  settleMs: number;
  /** milliseconds a page is waited for, after a `goto` and after a click that asks for one; `LOAD_MS` when not given */
  loadMs?: number;
  /** how long after an action a tab still counts as its own; `TAB_CLAIM_MS` when not given */
  tabClaimMs?: number;
}

/** The limit of a page load. */
export const LOAD_MS = 30_000;

/** What a step sent, in the words of its error. A fill is not one: the same value typed again does no harm. */
export type Sent = 'clicked' | 'selected' | 'gone to an address';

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
  /**
   * Goes on in a tab that the last click or press opened late, and does nothing while there is none. Asked while an
   * element or an expectation is looked for, so `page` can change under a wait.
   */
  lateTab?: () => Promise<void>;
  /** What a failure says once a tab on another origin was closed, or undefined while none was. */
  elsewhere?: () => string | undefined;
  /**
   * Hears of the page that the last click, check or uncheck asked for. It is waited for before anything more is looked
   * for, however late it was asked for.
   */
  arrival?: Arrival;
  /** Told before an action is made, so that a tab heard while it runs is its own; what it returns ends the action. */
  acting?: () => () => void;
  /** Told of each action that was made, for the tabs it can open. */
  acted?: (effect: TabEffect) => void;
  /** `crawl.excludeQuery`; the default list when it is not given. */
  actingQuery?: readonly string[];
  /** What the current step's rule looks for: a text of the page that says one of them outweighs a partly named switch. */
  namedTexts?: Locator[];
  /** The sentence of the current step. */
  stepText?: string;
  /** Puts a line about the current step in the flow's warnings. */
  warnStep?: (message: string) => void;
  /** Set once the current step sent what must not be sent twice: the step then takes no other way. */
  sent?: Sent;
  /** The address the flow started at: the guard lets a signed-in pass load it, whatever it is called. */
  startUrl?: string;
  /**
   * Records the route of a `goto` refused for a signed-in flow among the paths the pass skipped: such a step sends no
   * request, so the request guard records nothing. It is given the route as written; the one who records it masks it.
   */
  noteSkipped?: ((route: string) => void) | undefined;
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
  if ('label' in t) return page.getByLabel(t.label, t.exact ? { exact: true } : {});
  if ('placeholder' in t) return page.getByPlaceholder(t.placeholder, t.exact ? { exact: true } : {});
  if ('testId' in t) return page.getByTestId(t.testId);
  if ('text' in t) return page.getByText(t.text, t.exact ? { exact: true } : {});
  return page.locator(t.css);
}

/**
 * What is looked for next is on the page that the last press asked for, or in the tab it opened: neither is waited for
 * when none is on its way.
 */
async function landed(scope: ActionScope): Promise<void> {
  await scope.arrival?.come(0);
  await scope.lateTab?.();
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

/** The actions that can turn a switch or a checkbox on. */
const PRESSES: ReadonlySet<Action['kind']> = new Set(['click', 'check', 'uncheck', 'press']);

/** A match that is a link, or inside one. */
const IN_A_LINK = ':is(a[href], a[href] *, area[href], [role="link"], [role="link"] *)';

/**
 * What the links among several matches say, or null when the page does not say in time. `name` is what the action names:
 * with it or the step's sentence signing out or deleting, links of one address are still not one choice.
 */
async function placesAmong(scope: ActionScope, matches: PwLocator, name?: string): Promise<Places | null> {
  // counted first, apart from the page's own scripts: only links are read, in the page
  const links = await within(REASON_MS, matches.and(scope.page.locator(IN_A_LINK)).count());
  if (links === null || links === 0) return links === null ? null : 'none';
  const places = await within(REASON_MS, placesOf(matches, CONTROLS, scope.actingQuery ?? DEFAULT_EXCLUDE_QUERY));
  return places === 'one' && [scope.stepText, name].some((words) => namesADeed(words ?? '')) ? 'deed' : places;
}

/**
 * The one visible element a locator names, or an error saying how many it matched. A click also takes the first of several
 * links that all lead to one address: they are one choice.
 */
async function resolveOne(scope: ActionScope, t: Locator, ms: number, kind: Action['kind']): Promise<PwLocator> {
  const isClick = kind === 'click';
  const visible = (): PwLocator => visibleOf(locate(scope.page, t), t);
  let seen = 0;
  const found = await pollUntil(ms, async () => {
    await landed(scope);
    seen = await visible().count();
    if (seen === 1) return visible();
    return isClick && seen > 1 && (await placesAmong(scope, visible(), nameOf(t))) === 'one' ? visible().first() : null;
  });
  if (found) {
    if (PRESSES.has(kind) && (await outweighedByText(scope, t))) throw new Error(`${JSON.stringify(t)} names it only in part, and the page says "${nameOf(t)}" itself`);
    return found;
  }
  if (seen === 0) throw new Error(`no visible element matches ${JSON.stringify(t)}`);
  const places = isClick ? await placesAmong(scope, visible(), nameOf(t)) : null;
  throw new Error(`${JSON.stringify(t)} matches ${seen} visible elements, expected exactly one${PLACES_NOTE[places ?? 'none']}`);
}

/** The element's fingerprint, and whether it is in a link that opens a web address in a new tab. */
async function readTarget(el: PwLocator, timeout: number): Promise<{ fp: string; opensTab: boolean }> {
  const [raw, opensTab] = await el.evaluate((node): [string, boolean] => {
    const e = node as HTMLElement & { labels?: NodeListOf<HTMLLabelElement>; value?: string };
    const name = e.getAttribute('aria-label') ?? e.labels?.[0]?.textContent ?? (e.textContent ?? '').trim().slice(0, 80) ?? e.value ?? '';
    const link = e.closest<HTMLAnchorElement>('a[href], area[href]');
    const target = link?.getAttribute('target') ?? document.querySelector('base[target]')?.getAttribute('target') ?? '';
    const opens = link !== null && target.toLowerCase() === '_blank' && /^https?:$/.test(link.protocol) && !link.hasAttribute('download');
    return [[e.tagName.toLowerCase(), e.getAttribute('role') ?? '', name.trim(), e.id, e.getAttribute('data-testid') ?? ''].join('|'), opens];
  }, undefined, { timeout });
  return { fp: createHash('sha256').update(raw).digest('hex'), opensTab };
}

/**
 * What to say of a click on a text beside a switch, checkbox or radio button that holds the step's words only in part, or
 * null: the text was taken, and nothing was turned on. A text inside a label or a control is that control's own.
 */
async function boxPassedBy(scope: ActionScope, clicked: PwLocator): Promise<string | null> {
  if (await clicked.evaluate((node, controls) => node.closest(controls) !== null, CONTROLS, { timeout: REASON_MS })) return null;
  for (const named of scope.namedTexts ?? []) {
    if (!('role' in named) || !(await namesPartOfToggle(scope.page, named))) continue;
    const boxes = locate(scope.page, named).filter({ visible: true });
    if ((await boxes.count()) === 0) continue;
    const described = await describe(boxes.first());
    const name = described.slice(described.indexOf(' ') + 1);
    return `clicked a text, not the ${named.role} ${name} that holds the same words; to tick it, name it whole in the step`;
  }
  return null;
}

/**
 * One action, then the origin check: a navigation the guard aborted, or a page that is not on the app origin, fails the
 * step. `followed` says that the list has another action after this one.
 */
async function runAction(scope: ActionScope, action: Action, followed: boolean): Promise<string | undefined> {
  const { guard } = scope;
  let { page } = scope;
  let fp: string | undefined;
  // a navigation the signed-in guard stops never commits, so the action would wait for it until its own timeout
  let watch = watchStoppedNavigation(page);
  const unlessStopped = <T>(work: Promise<T>): Promise<T> => {
    if (watch === undefined) return work;
    work.catch(() => undefined); // what lost the race may still fail later: that is no news
    return Promise.race([work, watch.stopped.then((path) => Promise.reject(new SafetyStopError(path)))]);
  };
  try {
    const target = 'target' in action ? action.target : undefined;
    const el = target === undefined ? undefined : await unlessStopped(resolveOne(scope, target, scope.timeouts.resolveMs, action.kind));
    // a tab that opened late, while the element was looked for, is the page the action is made and watched on
    if (scope.page !== page) {
      watch?.close();
      page = scope.page;
      watch = watchStoppedNavigation(page);
    }
    // read before the click, which can leave the page
    const passedBy = action.kind === 'click' && 'text' in action.target && el !== undefined ? await within(REASON_MS, boxPassedBy(scope, el)) : null;
    // a wait does nothing to the page, so it gives no tab a later time to open in
    const ended = action.kind === 'wait' ? undefined : scope.acting?.();
    try {
      fp = await unlessStopped(perform(scope, action, el, watch !== undefined, followed));
    } finally {
      ended?.();
    }
    if (passedBy !== null) scope.warnStep?.(passedBy);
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

const withoutHash = (url: URL): string => url.href.split('#')[0] as string;

/**
 * The logout or delete address that a signed-in `goto` would open, or undefined. The guard reads the path of each request;
 * a hash is sent to no server, so what is behind it is read here (D452). The guard loads the start page of the flow whatever
 * it is called, so a `goto` to that address with another hash is judged by what the hash adds only.
 */
function barredRoute(url: URL, startUrl: string | undefined): string | undefined {
  const start = startUrl === undefined ? undefined : new URL(startUrl);
  if (start === undefined || withoutHash(url) !== withoutHash(start)) return destructiveRoute(url);
  if (url.hash === start.hash) return undefined;
  // the same hash on the root: whatever is refused there is what the hash does, not what the page is called
  if (destructiveRoute(new URL(`/${url.hash}`, url)) === undefined) return undefined;
  return `${url.pathname}${url.hash.split('?')[0]}`;
}

/** The network errors of a `goto` that never connected, so no request of it reached a server. */
const NEVER_CONNECTED = /^page\.goto: net::ERR_(?:CONNECTION_REFUSED|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|CONNECTION_TIMED_OUT)\b/;

/**
 * A `goto`, on record as sent unless it surely reached no server: a connection that was never made, with no answer before
 * it (a redirect is an answer, and the address that gave it may have acted).
 */
async function load(scope: ActionScope, page: Page, url: string): Promise<void> {
  let answered = false;
  const hear = (response: PwResponse): void => {
    answered ||= response.request().isNavigationRequest();
  };
  page.on('response', hear);
  try {
    await page.goto(url, { waitUntil: 'load', timeout: scope.timeouts.loadMs ?? LOAD_MS });
    scope.sent = 'gone to an address';
  } catch (e) {
    if (answered || !NEVER_CONNECTED.test(msg(e))) scope.sent = 'gone to an address';
    throw e;
  } finally {
    page.off('response', hear);
  }
}

/** `el` is the element the action names, when it names one; `guarded` is a pass that carries a sign-in or http access. */
async function perform(scope: ActionScope, action: Action, el: PwLocator | undefined, guarded: boolean, followed: boolean): Promise<string | undefined> {
  const { page, base, halted } = scope;
  const { actionMs } = scope.timeouts;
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
      const barred = guarded ? barredRoute(url, scope.startUrl) : undefined;
      if (barred !== undefined) {
        scope.noteSkipped?.(barred);
        throw new SafetyStopError(maskPath(barred));
      }
      // a redirect hop is not routable, so where the goto ended is checked by runAction
      await load(scope, page, url.href);
      scope.acted?.('none');
      return undefined;
    }
    case 'wait':
      await page.waitForTimeout(action.ms);
      return undefined;
    default: {
      stopIfHalted();
      if (el === undefined) {
        // only a key press can name no element
        scope.sent = 'clicked';
        await page.keyboard.press((action as Extract<Action, { kind: 'press' }>).key);
        scope.acted?.('can-open');
        return undefined;
      }
      // one limit for all that is waited for before a press
      const deadline = Date.now() + actionMs;
      const left = (): number => Math.max(1, deadline - Date.now());
      const { fp, opensTab } = await readTarget(el, left());
      const label = action.kind === 'click' ? await labelToClick(el, left()) : null;
      // reading the element takes turns of the page: a stop that came meanwhile is heard before it is touched
      stopIfHalted();
      // asked again right before the input is sent: from there on the step has pressed something, whatever comes of it
      const sending = (): void => {
        stopIfHalted();
        if (PRESSES.has(action.kind)) scope.sent = 'clicked';
      };
      const before = scope.sent;
      const withheld = (): void => {
        if (before === undefined) delete scope.sent;
        else scope.sent = before;
      };
      const loadMs = scope.timeouts.loadMs ?? LOAD_MS;
      scope.arrival?.close();
      const arrival = watchArrival(page, loadMs, halted);
      scope.arrival = arrival;
      const way: Press = { page, el, ms: actionMs, deadline, loadMs, halted, sending, withheld, arrival };
      /** What to warn of a box that the click left as it was. */
      let unchanged: string | undefined;
      if (label !== null) {
        if (!(await clickByLabel(label, way))) unchanged = 'the click on the label of the box did not change it';
      } else if (action.kind === 'click') await pressOnce(way);
      else if (action.kind === 'check' || action.kind === 'uncheck') unchanged = await setBox(way, action.kind === 'check', stopIfHalted);
      else if (action.kind === 'press') {
        sending();
        await el.press(action.key, { timeout: actionMs });
      } else if (action.kind === 'fill') await el.fill(action.value, { timeout: actionMs });
      else await choose(scope, el, action.value, stopIfHalted);
      scope.acted?.(tabEffect(action, opensTab));
      if (unchanged !== undefined) leftUnchanged(scope, unchanged, followed);
      return fp;
    }
  }
}

/** `check` or `uncheck`; returns what to warn of a box that is not as wanted afterwards. */
async function setBox(way: Press, wanted: boolean, stopIfHalted: () => void): Promise<string | undefined> {
  const { el, deadline } = way;
  const left = (): number => Math.max(1, deadline - Date.now());
  const checked = await el.isChecked({ timeout: left() });
  // a box that is so already gets no press, so it is not asked whether it can take one, hidden or covered as it may be
  if (checked === wanted) {
    stopIfHalted();
    const mixed = !wanted && (await el.evaluate(boxKind, undefined, { timeout: left() })).mixed;
    return mixed ? 'the box is neither ticked nor clear, and an uncheck presses nothing on it' : undefined;
  }
  // no click clears a radio button: the call says so and presses nothing
  if (!wanted && (await el.evaluate(boxKind, undefined, { timeout: left() })).radio) {
    await el.uncheck({ timeout: left() });
    return undefined;
  }
  if (await pressOnce(way)) return undefined;
  // asked of the page, not of the box that was pressed: the change can have drawn it anew. A box that is gone says nothing
  // against the press
  const now = await within(REASON_MS, (async () => ((await el.count()) === 1 ? el.isChecked({ timeout: REASON_MS }) : null))());
  return now === null || now === wanted ? undefined : 'the click on the box did not change it';
}

/** What kind of box the element is, or the box of the label it is in. */
function boxKind(node: Node): { radio: boolean; mixed: boolean } {
  const element = node as Element;
  const control = element.matches('a, input, textarea, button, select, [role="checkbox"], [role="radio"], [role="switch"]') ? element : (element.closest('label')?.control ?? element);
  const input = control instanceof HTMLInputElement ? control : null;
  return { radio: input?.type === 'radio', mixed: input?.indeterminate === true || control.getAttribute('aria-checked') === 'mixed' };
}

/**
 * A box that a click left as it was warns, as a click does, and the expectation decides (D471). With more to do in the
 * list the step ends instead: what follows is not sent with the box as it was.
 */
function leftUnchanged(scope: ActionScope, warning: string, followed: boolean): void {
  if (followed) throw new Error('the box did not change');
  scope.warnStep?.(warning);
}

/**
 * The option that says `words`, else the one that has them as its value, or null when the list has neither now: the value
 * of one option can be the text of another. What is no list is left to Playwright to refuse.
 */
function optionSaying(node: Element, words: string): string | { value: string; label: string } | null {
  const list = node instanceof HTMLSelectElement ? node : ((node.closest('label') as HTMLLabelElement | null)?.control ?? node);
  if (!(list instanceof HTMLSelectElement)) return words;
  const said = (text: string): string => text.replace(/\s+/g, ' ').trim();
  const options = [...list.options];
  const option = options.find((o) => said(o.label) === said(words)) ?? options.find((o) => said(o.text) === said(words)) ?? options.find((o) => o.value === words);
  return option === undefined ? null : { value: option.value, label: option.label };
}

/**
 * Chooses an option. No wait says beforehand whether one would be sent (the option can be gone, the element no list),
 * so the list is listened to: still there and with nothing heard, nothing was sent. In doubt it was.
 */
async function choose(scope: ActionScope, el: PwLocator, value: string, stopIfHalted: () => void): Promise<void> {
  const { actionMs } = scope.timeouts;
  const listened = await el.evaluateHandle(
    (node) => {
      const list = node instanceof HTMLSelectElement ? node : ((node.closest('label') as HTMLLabelElement | null)?.control ?? node);
      const state = { list, heard: false };
      list.addEventListener('input', () => void (state.heard = true), { capture: true, once: true });
      return state;
    },
    undefined,
    { timeout: actionMs },
  );
  // asked of the list that is there each time: the page may draw it anew to fill it
  const option = await pollUntil(actionMs, () => el.evaluate(optionSaying, value, { timeout: actionMs }));
  // that takes turns of the page: a stop that came meanwhile is heard before an option is chosen
  stopIfHalted();
  if (option === null) throw new Error(`the list has no option "${value}"`);
  try {
    await el.selectOption(option, { timeout: actionMs });
  } catch (e) {
    if ((await within(REASON_MS, listened.evaluate((state) => state.list.isConnected && !state.heard))) !== true) scope.sent = 'selected';
    throw e;
  }
  scope.sent = 'selected';
}

/** What an action on an element can do about tabs: no browser lets a fill or a select open one. */
function tabEffect(action: Action, opensTab: boolean): TabEffect {
  if (action.kind === 'fill' || action.kind === 'select') return 'none';
  return opensTab && (action.kind === 'click' || (action.kind === 'press' && action.key === 'Enter')) ? 'opens' : 'can-open';
}

export async function runActions(scope: ActionScope, actions: Action[]): Promise<string | undefined> {
  let first: string | undefined;
  for (const [index, a] of actions.entries()) {
    // the next action of one step is for the tab the last one opened, and any action for one a click opened late
    if (index > 0) await scope.followTab?.();
    await landed(scope);
    // a stop that landed during an earlier action (a tab it opened, a handler that awaited) ends the step before the next one acts
    const stop = scope.halted();
    if (stop !== null) throw stop;
    const fp = await runAction(scope, a, index < actions.length - 1);
    first ??= fp;
  }
  return first;
}

/** The same target matching the whole name only, or null for a locator that has no name to be whole. */
function wholeName(t: Locator): Locator | null {
  return 'testId' in t || 'css' in t ? null : { ...t, exact: true };
}

const visibleCount = (page: Page, t: Locator): Promise<number> => visibleOf(locate(page, t), t).count();

const targetOf = (alt: Action): Locator | undefined => ('target' in alt ? alt.target : undefined);

/** Whether an alternative is a plain text of the page, not a control with a name. */
function isText(alt: Action): boolean {
  const target = targetOf(alt);
  return target !== undefined && 'text' in target;
}

/** What an alternative's target is asked for: by its whole name, or as written. */
function askedFor(alt: Action, named: Locator, whole: boolean): Locator | null {
  // a list found by the whole text of an option of it is named whole, though no name of its own is asked
  return whole ? (wholeName(named) ?? (alt.kind === 'select' && 'css' in named ? named : null)) : named;
}

/** `answering` for alternatives with `nth`: they are asked together, so that the number counts in page order. */
function answeringNth(scope: ActionScope, alternatives: Action[], whole: boolean, nth: number): Promise<{ found: Action | null; several: boolean }> {
  const asked = alternatives.flatMap((alt) => {
    const named = targetOf(alt);
    const target = named === undefined ? null : askedFor(alt, named, whole);
    return target === null ? [] : [{ alt, target, all: locate(scope.page, target).filter({ visible: true }) }];
  });
  return nthAnswering(asked, nth, REASON_MS);
}

/**
 * The first alternative that one element answers, by its whole name or by a part of it, or a click that several links to one
 * address answer; `several` when one answered on more. Links never settle what an earlier kind of control left open.
 */
async function answering(scope: ActionScope, alternatives: Action[], whole: boolean): Promise<{ found: Action | null; several: boolean }> {
  const nth = nthOf(alternatives[0] === undefined ? undefined : targetOf(alternatives[0]));
  if (nth !== undefined) return answeringNth(scope, alternatives, whole, nth);
  let several = false;
  for (const alt of alternatives) {
    const named = targetOf(alt);
    if (named === undefined) return { found: alt, several };
    const target = askedFor(alt, named, whole);
    if (target === null) continue;
    const found = (whole ? { ...alt, target } : alt) as Action;
    const count = await visibleCount(scope.page, target);
    if (count === 1) return { found, several };
    if (count === 0) continue;
    const oneChoice = !several && alt.kind === 'click' && (await placesAmong(scope, locate(scope.page, target).filter({ visible: true }), nameOf(target))) === 'one';
    if (oneChoice) return { found, several };
    several = true;
  }
  return { found: null, several };
}

/**
 * A switch, checkbox or radio button that `t` names only in part, on a page that says the step's name exactly (D471):
 * `Click "Archive"` must not turn on a switch named `Archive and delete all`. A rule never picks one; this holds a cached
 * or model action to the same.
 */
async function outweighedByText(scope: ActionScope, t: Locator): Promise<boolean> {
  if (scope.namedTexts === undefined) return false;
  return (await namesPartOfToggle(scope.page, t)) && (await saysExactly(scope.page, scope.namedTexts, locate(scope.page, t)));
}

/** The alternatives but the switches, checkboxes and radio buttons that a text of the page outweighs. */
async function withoutPartToggles(scope: ActionScope, alternatives: Action[]): Promise<Action[]> {
  const kept: Action[] = [];
  for (const alt of alternatives) {
    const target = targetOf(alt);
    if (target === undefined || !(await outweighedByText(scope, target))) kept.push(alt);
  }
  return kept;
}

/** The first text alternative that one visible text of the page says whole in another case, or null. */
async function anyCaseText(scope: ActionScope, texts: Action[]): Promise<Action | null> {
  for (const alt of texts) {
    const named = targetOf(alt);
    const target = named === undefined ? null : await saidInAnyCase(scope.page, named, scope.timeouts.actionMs);
    if (target !== null) return { ...alt, target } as Action;
  }
  return null;
}

/**
 * The first rule alternative that needs no element, or whose element is unique and visible, within the resolve time. The
 * controls are asked first, by their whole names and then by parts of them, and only then the plain texts of the page (a
 * heading that says the word is not the button). Several elements that answer are never settled by a looser match (D437).
 * A switch, checkbox or radio button is asked by a part of its name only when no text says the name exactly.
 */
export async function firstResolvable(scope: ActionScope, alternatives: Action[]): Promise<Action | null> {
  const controls = alternatives.filter((alt) => !isText(alt));
  const texts = alternatives.filter(isText);
  const textTargets = texts.flatMap((alt) => targetOf(alt) ?? []);
  return pollUntil(scope.timeouts.resolveMs, async () => {
    await landed(scope);
    const preferred = alternatives[0];
    if (preferred !== undefined && targetOf(preferred) === undefined) return preferred;
    /** whether a switch or checkbox was passed over for a text that says the name, which the text is then taken for */
    let passedOver = false;
    for (const group of [controls, texts]) {
      for (const whole of [true, false]) {
        const barToggles = group === controls && !whole && (await saysExactly(scope.page, textTargets));
        const asked = barToggles ? await withoutPartToggles(scope, group) : group;
        passedOver ||= asked.length < group.length;
        const said = group === texts && !whole && passedOver ? await anyCaseText(scope, texts) : null;
        if (said !== null) return said;
        const { found, several } = await answering(scope, asked, whole);
        if (found !== null || several) return found;
      }
    }
    return null;
  });
}

/** The most matching elements a reason names, and the most characters of one name. */
const NAMED_MATCHES = 3;
const MAX_NAME_CHARS = 40;
/** The most characters of a name that leave the page: far more than is shown, so that the mask reads a whole secret before the cut. */
const MAX_PAGE_CHARS = 10_000;
/** milliseconds to count, or to read, what a reason names: a reason is never worth a step */
const REASON_MS = 1000;

/** The kinds a reason may name: `role` is what the page wrote, and only one of these words of it is repeated. */
const ARIA_ROLES: ReadonlySet<string> = new Set(
  (
    'alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox complementary ' +
    'contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img ' +
    'insertion link list listbox listitem log main marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter ' +
    'navigation none note option paragraph presentation progressbar radio radiogroup region row rowgroup rowheader scrollbar search ' +
    'searchbox separator slider spinbutton status strong subscript superscript switch tab table tablist tabpanel term textbox time ' +
    'timer toolbar tooltip tree treegrid treeitem'
  ).split(' '),
);

/** What `work` gives, or null when it fails or takes longer than `ms`. */
export async function within<T>(ms: number, work: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, ms, null);
  });
  try {
    return await Promise.race([work, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How an element reads in a reason: its kind and its name on one line, masked and cut. The name is page text, so what is
 * inside a form control or an editable element (what somebody typed) is never part of it.
 */
async function describe(el: PwLocator): Promise<string> {
  const [role, tag, field, name] = await el.evaluate(
    (node, { max, control }): [string, string, boolean, string] => {
      // a text inside a control is that control
      const e = (node.closest(control) ?? node) as HTMLElement & { labels?: NodeListOf<HTMLLabelElement> | null };
      const controls = 'input, select, textarea, [contenteditable]';
      // text node by text node, and no further than the bound: a very large element is not copied whole
      const written = (root: Node | undefined): string | undefined => {
        if (root === undefined) return undefined;
        const skip = (n: Node): number => (n instanceof Element && n.matches(controls) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, { acceptNode: skip });
        let text = '';
        for (let n = walker.nextNode(); n !== null && text.length < max; n = walker.nextNode()) {
          if (n.nodeType === Node.TEXT_NODE) text += (n.nodeValue ?? '').slice(0, max).replace(/\s+/g, ' ');
        }
        return text;
      };
      const isField = e.matches(controls) || e.isContentEditable;
      const own = isField ? (written(e.labels?.[0]) ?? e.getAttribute('placeholder')) : written(e);
      return [e.getAttribute('role') ?? '', e.tagName.toLowerCase(), isField, (e.getAttribute('aria-label') ?? own ?? '').slice(0, max)];
    },
    { max: MAX_PAGE_CHARS, control: CONTROLS },
    { timeout: REASON_MS },
  );
  const byTag = tag === 'a' ? 'link' : tag === 'button' || tag === 'label' || tag === 'summary' ? tag : field ? 'field' : 'element';
  return `${ARIA_ROLES.has(role) ? role : byTag} "${redactAndCut(name.replace(/\s+/g, ' ').trim(), MAX_NAME_CHARS)}"`;
}

/** The matches at `indexes`, one after the other. */
async function describeAt(matches: PwLocator, indexes: number[]): Promise<string[]> {
  const named: string[] = [];
  for (const i of indexes) named.push(await describe(matches.nth(i)));
  return named;
}

/** The places of the matches that are controls, or null when the page does not say. */
async function controlsAmong(matches: PwLocator): Promise<number[] | null> {
  const flags = await within(REASON_MS, matches.evaluateAll((nodes, control) => nodes.map((n) => n.closest(control) !== null), CONTROLS));
  return flags === null ? null : flags.flatMap((is, i) => (is ? [i] : []));
}

/** The words a locator looks for, or undefined for one that names nothing a person reads. */
function nameOf(target: Locator): string | undefined {
  if ('role' in target) return target.name;
  if ('label' in target) return target.label;
  if ('placeholder' in target) return target.placeholder;
  return 'text' in target ? target.text : undefined;
}

/** What a person can act on: a match inside one of these is that control. */
const CONTROLS = [
  'a[href], area[href], button, input, select, textarea, summary, label',
  ...['button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'checkbox', 'radio', 'option', 'combobox'].map((role) => `[role="${role}"]`),
].join(', ');

/**
 * The reason for several matches. When not all of them are controls, the reason says how many are and `named` holds those
 * only (all matches when none is one). `controls` is null when that could not be read, `named` when the names could not.
 * When links are among the matches, the reason ends with why they are not one choice.
 */
export function severalMatches(name: string, count: number, controls: number | null, named: string[] | null, places: Places = 'none'): string {
  const some = controls !== null && controls > 0 && controls < count;
  const which = controls === 0 ? ', none of them a control' : some ? `, ${controls} of them ${controls === 1 ? 'a control' : 'controls'}` : '';
  const listed = some ? (controls as number) : count;
  const list = named === null ? '' : ` (${named.join(', ')}${listed > NAMED_MATCHES ? ', …' : ''})`;
  return `"${name}" matches ${count} visible elements${which}${list}${PLACES_NOTE[places]}`;
}

/** Why no rule could take a step. `ambiguous`: several elements have its name; `absent`: none has. */
export interface Unresolved {
  reason: string;
  cause?: 'ambiguous';
  absent?: true;
}

/**
 * How a step says which of several it means, as the line to write. Every step that looks for something by a name takes the
 * ending: a click, a fill, a select and a check (D646).
 */
const sayWhich = (stepText: string | undefined): string =>
  stepText === undefined ? '' : `; to say which one, end the step with (nth N), 1 being the first in page order, as in: ${stepText.trim().replace(/\.$/, '')} (nth 2)`;

/** Why no rule alternative could be taken: how many visible elements answer to the name, and which. */
export async function whyUnresolved(scope: ActionScope, alternatives: Action[]): Promise<Unresolved | undefined> {
  const sought = alternatives.flatMap((alt) => targetOf(alt) ?? []);
  const name = sought[0] === undefined ? undefined : nameOf(sought[0]);
  if (name === undefined) return undefined;
  const whole = sought.filter((t) => !('text' in t)).flatMap((t) => wholeName(t) ?? []);
  // as the step looked: beside a text that says the name exactly, a switch is not asked by a part of its name
  let targets = sought;
  if ((await within(REASON_MS, saysExactly(scope.page, sought))) === true) {
    const kept = await within(REASON_MS, withoutPartToggles(scope, alternatives));
    targets = kept?.flatMap((alt) => targetOf(alt) ?? []) ?? sought;
  }
  const controls = targets.filter((t) => !('text' in t));
  // what was ambiguous is what is named: whole names before parts of names, and controls before texts (a text match counts
  // every element that says the word)
  for (const group of [whole, controls, targets]) {
    const [head, ...rest] = group.map((t) => locate(scope.page, t));
    if (head === undefined) continue;
    const all = rest.reduce((joined, next) => joined.or(next), head).filter({ visible: true });
    const count = await within(REASON_MS, all.count());
    if (count === null) return undefined;
    if (count === 0) continue;
    const nth = nthOf(sought[0]);
    if (nth !== undefined && count < nth) return { reason: `"${name}" matches ${count} visible ${count === 1 ? 'element' : 'elements'}, so there is no (nth ${nth})` };
    // one now, none or several while the step looked: saying that there is none would be untrue
    if (count === 1 || nth !== undefined) return { reason: `"${name}" did not name one visible element while the step looked for it, and names one now` };
    const controlsAt = await controlsAmong(all);
    // before the names: reading one can leave the page too busy to answer
    const places = await placesAmong(scope, all, name);
    // the controls are the ones to name; with none, or with no answer, the first matches
    const picked = controlsAt?.length ? controlsAt : [...Array(count).keys()];
    const named = await within(REASON_MS, describeAt(all, picked.slice(0, NAMED_MATCHES)));
    return { reason: `${severalMatches(name, count, controlsAt?.length ?? null, named, places ?? 'none')}${sayWhich(scope.stepText)}`, cause: 'ambiguous' };
  }
  return { reason: `no visible element is named "${name}"${await cover(scope.page)}`, absent: true };
}

/** The box that lies over the page, for an error that says something is not there. */
const cover = async (page: Page): Promise<string> => (await within(REASON_MS, coverNote(page))) ?? '';

/** Polls what holds on the page the flow is on, which is another one when a tab opens late. */
function holds(scope: ActionScope, probe: (page: Page) => Promise<boolean>): Promise<true | null> {
  return pollUntil(scope.timeouts.resolveMs, async () => {
    await landed(scope);
    return (await probe(scope.page)) ? true : null;
  });
}

async function checkUrl(scope: ActionScope, a: Extract<Assertion, { kind: 'url' }>): Promise<void> {
  const { base } = scope;
  if (await holds(scope, async (page) => urlAssertionHolds(page.url(), base.href, a.pathIncludes, a.anchored === true))) return;
  throw new Error(urlMismatch(scope.page.url(), base.href, a.pathIncludes));
}

async function checkEach(scope: ActionScope, assertions: Assertion[]): Promise<void> {
  for (const a of assertions) {
    if (a.kind === 'url') {
      await checkUrl(scope, a);
      continue;
    }
    const visible = (page: Page): PwLocator => visibleOf(locate(page, a.target), a.target);
    if (a.kind === 'visible') {
      const ok = await holds(scope, async (page) => (await visible(page).count()) > 0);
      if (!ok) throw new Error(`no visible element matches ${JSON.stringify(a.target)}${await cover(scope.page)}`);
    } else {
      const ok = await holds(scope, async (page) => (await visible(page).count()) > 0 && (await visible(page).first().innerText()).includes(a.contains));
      if (!ok) throw new Error(`no visible element matching ${JSON.stringify(a.target)} contains ${JSON.stringify(a.contains)}${await cover(scope.page)}`);
    }
  }
}

export async function check(scope: ActionScope, assertions: Assertion[]): Promise<void> {
  const on = scope.page;
  try {
    await checkEach(scope, assertions);
  } catch (e) {
    if (scope.page === on) throw e;
  }
  // a tab that opened late moved the flow while the page was checked: every assertion is read again, there
  if (scope.page !== on) await check(scope, assertions);
}

export async function settle(scope: ActionScope): Promise<void> {
  const { idleMs, settleMs, loadMs = LOAD_MS } = scope.timeouts;
  const end = Date.now() + loadMs;
  const left = (): number => Math.max(1, end - Date.now());
  const quiet = async (): Promise<void> => {
    await scope.page.waitForLoadState('networkidle', { timeout: Math.min(idleMs, left()) }).catch(() => undefined);
    await scope.page.waitForTimeout(Math.min(settleMs, left()));
  };
  await quiet();
  // a page that the step asked for a moment after its press has its own time to settle, once: one that loads itself anew
  // for ever is never quiet
  if ((await scope.arrival?.come(0, left())) === true) await quiet();
}
