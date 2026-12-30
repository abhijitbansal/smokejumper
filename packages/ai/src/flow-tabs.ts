// The tabs a flow's clicks open (D436): a tab on the app's origin is where the flow goes on, one on another origin is
// closed and the flow goes on where it was (D645). Both guards are routes of the browser context, so they hold for a new
// tab before its first request: nothing is asked of the other origin by a link or a script.
import type { OriginGuard } from '@smokejumper/core';
import type { Page, Request, Response } from 'playwright';
import { within } from './flow-actions';

/** How long a blank tab is given to be sent somewhere: a page can open one first and give it the address after. */
const BLANK_TAB_MS = 2000;
/** How long a click on a link that opens a new tab is given to show the first sign of one: its script may open it. */
const TAB_START_MS = 2000;
/**
 * A tab counts as an action's when its request or its page is heard at most this long after the action ended. A later one
 * is the page's own: it is never gone on in, and one on another origin fails no step. The guards hold for it as for any.
 */
export const TAB_CLAIM_MS = 5000;
/** How long after its request a tab's page can come and still be that request's: the time a `goto` is given. */
const PAGE_AFTER_REQUEST_MS = 30_000;
/** How long after a tab's page its request can still be heard, should the page come first. */
const REQUEST_AFTER_PAGE_MS = 1000;
/** How long one page is given to close. */
const CLOSE_MS = 2000;
const WEB_ADDRESS = /^https?:/;

/**
 * A click opened a tab on another origin and it did not work there: the form it was to send was stopped, or the page
 * answered with an error. The step fails, is not retried and is never healed.
 */
export class NewTabError extends Error {
  constructor(
    readonly origin: string,
    why: string,
  ) {
    super(`the link opened a new tab on ${new URL(origin).host}${why}`);
    this.name = 'NewTabError';
  }
}

/**
 * What an action that was made can do about tabs: `opens` is a click on a link that opens a new one, `can-open` any other
 * click or press (a script may open one, at once or later), `none` an action no browser lets open one (fill, goto).
 */
export type TabEffect = 'opens' | 'can-open' | 'none';

export interface FlowTabs {
  /**
   * Forgets what was seen so far: called before a step, so that only its own tabs are followed. After a click or a press
   * nothing is forgotten: a tab that comes late is still that click's, until another action is made.
   */
  mark(): void;
  /**
   * Records that an action is about to be made and returns what ends it, whether it was made or failed. What is heard
   * while it runs is its own, however long that takes (a `goto` can take 30 seconds).
   */
  acting(): () => void;
  /** Records the last action that was made on the page. */
  acted(effect: TabEffect): void;
  /** Whether a tab was heard of too long after the last action to count as that action's. */
  openedLater(): boolean;
  /** Whether a tab of the last click or press is here, or asked for, and not yet followed. It never waits. */
  late(): boolean;
  /**
   * The tab the flow goes on in after the actions since `mark`: the newest tab they opened on the app's origin, else
   * `current` (the first page again when `current` closed itself). A tab on another origin, or one stopped on its way to
   * one, is closed. Throws `NewTabError` when a form was to be sent there, or the page there answered with an error.
   */
  follow(current: Page): Promise<Page>;
  /** The hosts of other origins that a tab was opened on and closed. */
  elsewhere(): string[];
  /** Whether a tab was opened that the flow never went on in. */
  hasUnfollowed(): boolean;
  /** Closes every page of the context but the first and stops listening. */
  close(): Promise<void>;
}

/** The first request of a new tab has no frame yet. */
function isNewTabRequest(request: Request): boolean {
  if (!request.isNavigationRequest()) return false;
  try {
    request.frame();
    return false;
  } catch {
    return true;
  }
}

/** Whether a navigation is of a tab and not of the first page or of a frame; the first request of a tab has no frame. */
function isOfTab(request: Request, first: Page): boolean {
  try {
    const frame = request.frame();
    return frame.parentFrame() === null && frame.page() !== first;
  } catch {
    return true;
  }
}

export function watchTabs(first: Page, guard: OriginGuard, loadMs: number, now: () => number = () => performance.now(), claimMs: number = TAB_CLAIM_MS): FlowTabs {
  const context = first.context();
  /** The tabs that count as an action's; a later one is in none of these lists. */
  const opened: Page[] = [];
  /** The origin each of their first requests asked for. */
  const requests: string[] = [];
  /** The origins that a tab was to send something to since the last action, and the error status that one was answered with. */
  const sends = new Set<string>();
  const errors = new Map<string, number>();
  /** The tabs that were closed for being on another origin, and their hosts. */
  const closed = new Set<Page>();
  const hosts = new Set<string>();
  const followed = new Set<Page>();
  /** The tabs that were given their time to be sent somewhere. */
  const blank = new Set<Page>();
  let since = { opened: 0, requested: 0 };
  /** How many requests were on record when what was seen was last forgotten. */
  let forgotten = 0;
  /** When each request that counted and has shown no page yet was heard: a page that comes soon is its own. */
  let coming: number[] = [];
  /** When each page that counted before any request of its was heard came. */
  let unasked: number[] = [];
  /** The last page that took the place of an older request after the claim had ended: its own may still be heard. */
  let borrowed: { page: Page; at: number } | null = null;
  let later = false;
  let running = false;
  /** When the last action ended, and null before the first. */
  let actedAt: number | null = null;
  let effect: TabEffect = 'none';
  /** A link that opens a new tab was clicked, and the first sign of the tab has not been waited for. */
  let expected = false;
  const tooLate = (): boolean => !running && actedAt !== null && now() - actedAt > claimMs;
  const onPage = (page: Page): void => {
    coming = coming.filter((at) => now() - at <= PAGE_AFTER_REQUEST_MS);
    if (coming.length > 0) {
      coming.shift();
      if (tooLate()) borrowed = { page, at: now() };
    } else if (tooLate()) return void (later = true);
    else unasked.push(now());
    opened.push(page);
  };
  const onResponse = (response: Response): void => {
    const request = response.request();
    if (response.status() >= 400 && request.isNavigationRequest() && isOfTab(request, first)) errors.set(new URL(request.url()).origin, response.status());
  };
  const onRequest = (request: Request): void => {
    // a form that a frame or the first page sends is not what a new tab is to send
    if (request.isNavigationRequest() && request.method() !== 'GET' && isOfTab(request, first)) sends.add(new URL(request.url()).origin);
    if (!isNewTabRequest(request)) return;
    unasked = unasked.filter((at) => now() - at <= REQUEST_AFTER_PAGE_MS);
    if (unasked.length > 0) unasked.shift();
    else if (tooLate()) {
      // an older request that never gave a page must not lend this one its place: not to the page on its way, and not
      // to the one that came just before this request
      coming = [];
      if (borrowed !== null && now() - borrowed.at <= REQUEST_AFTER_PAGE_MS) opened.splice(opened.indexOf(borrowed.page), 1);
      borrowed = null;
      return void (later = true);
    } else coming.push(now());
    requests.push(new URL(request.url()).origin);
  };
  context.on('page', onPage);
  context.on('request', onRequest);
  context.on('response', onResponse);

  /** A tab was asked for and is not there yet. */
  const onItsWay = (): boolean => requests.length > since.requested && opened.length === since.opened;

  /** Waits a short time for the request of a tab, or the tab itself (a blank one asks for nothing). */
  async function started(): Promise<void> {
    const options = { timeout: TAB_START_MS };
    await Promise.race([context.waitForEvent('request', { ...options, predicate: isNewTabRequest }), context.waitForEvent('page', options)]).catch(() => undefined);
  }

  /** The tabs opened since `mark`; one whose first request is on its way is waited for. */
  async function newTabs(): Promise<Page[]> {
    if (expected && requests.length === since.requested && opened.length === since.opened) await started();
    expected = false;
    // the request of a tab can be heard before the tab: it is waited for, but not for ever (an aborted one may give none)
    if (onItsWay()) await context.waitForEvent('page', { timeout: loadMs }).catch(() => undefined);
    // what was asked for has been looked at: one that did not come is not waited for again, and is still heard of if it comes
    since = { ...since, requested: requests.length };
    return opened.slice(since.opened);
  }

  /** Waits for a tab to have loaded what it was sent to; one that stays blank is waited for only once, a short time. */
  async function arrived(tab: Page): Promise<void> {
    // a navigation that the guard stops ends the wait too
    if (!WEB_ADDRESS.test(tab.url()) && !blank.has(tab)) {
      blank.add(tab);
      await tab.waitForURL(WEB_ADDRESS, { waitUntil: 'commit', timeout: BLANK_TAB_MS }).catch(() => undefined);
    }
    await tab.waitForLoadState('load', { timeout: loadMs }).catch(() => undefined);
  }

  /** Why a tab on `origin` fails the step, or null when it only has to be closed. */
  const failureOn = (origin: string): NewTabError | null => {
    if (sends.has(origin)) return new NewTabError(origin, ', and the form it sends there was stopped');
    const status = errors.get(origin);
    return status === undefined ? null : new NewTabError(origin, `, which answered ${status}`);
  };

  /** Closes the tabs of this step that left the app or were stopped on the way; throws for one that failed there. */
  async function closeElsewhere(): Promise<void> {
    // the guard's marks do not say which tabs it stopped: an origin no counted tab asked for is a later one's
    const asked = requests.slice(forgotten);
    const stopped = guard.takeBlockedNewTabs().filter((origin) => asked.includes(origin));
    const origins = [...stopped];
    const away: Page[] = [];
    // every tab, one that opened during the wait too: a redirect hop is not routed (D151), so a tab can have landed off
    // the app, and the stopped navigation of a blank tab is kept under its page
    for (const tab of opened.slice(since.opened).filter((page) => !closed.has(page))) {
      const foreign = guard.foreignOrigin(tab);
      if (foreign !== null) origins.push(foreign);
      // a stopped tab has no web address
      if (foreign !== null || (stopped.length > 0 && !WEB_ADDRESS.test(tab.url()))) away.push(tab);
    }
    const failure = origins.map(failureOn).find((found) => found !== null);
    if (failure) throw failure;
    for (const origin of origins) hosts.add(new URL(origin).host);
    for (const tab of away) closed.add(tab);
    await Promise.all(away.map((tab) => within(CLOSE_MS, tab.close())));
  }

  return {
    mark() {
      if (effect !== 'none') return;
      since = { opened: opened.length, requested: requests.length };
      forgotten = requests.length;
      // a tab that the page opened on its own, before this action, is not this action's
      guard.takeBlockedNewTabs();
    },
    acting() {
      // what was sent or answered before this action is not its own; what a late tab of the last click sends before it
      // still is
      sends.clear();
      errors.clear();
      running = true;
      return () => {
        running = false;
        actedAt = now();
      };
    },
    acted(made) {
      effect = made;
      expected = made === 'opens';
    },
    openedLater: () => later,
    // a tab that was stopped has a page with no web address: its request is what tells of it
    late: () => effect !== 'none' && (requests.length > since.requested || opened.slice(since.opened).some((tab) => !tab.isClosed() && WEB_ADDRESS.test(tab.url()))),
    async follow(current) {
      const tabs = await newTabs();
      await Promise.all(tabs.map(arrived));
      await closeElsewhere();
      const tab = tabs.filter((page) => !page.isClosed() && !closed.has(page)).at(-1);
      if (tab === undefined) return current.isClosed() ? first : current;
      // a blank tab (`about:blank`, a download) has no page to go on with
      if (!WEB_ADDRESS.test(tab.url())) return current;
      followed.add(tab);
      since = { opened: opened.length, requested: requests.length };
      return tab;
    },
    elsewhere: () => [...hosts],
    hasUnfollowed: () => opened.some((page) => !followed.has(page) && !closed.has(page)),
    async close() {
      context.off('page', onPage);
      context.off('request', onRequest);
      context.off('response', onResponse);
      // every page of the context, not only the ones heard of: a tab that opened late must not live on with the session
      await Promise.all(context.pages().filter((page) => page !== first).map((page) => within(CLOSE_MS, page.close())));
    },
  };
}
