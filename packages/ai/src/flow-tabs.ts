// The tabs a flow's clicks open (D436): a tab on the app's origin is where the flow goes on, one on another origin fails
// the step. Both guards are routes of the browser context, so they hold for a new tab before its first request.
import type { OriginGuard } from '@smokejumper/core';
import type { Page, Request } from 'playwright';
import { within } from './flow-actions';

/** How long a blank tab is given to be sent somewhere: a page can open one first and give it the address after. */
const BLANK_TAB_MS = 2000;
/** How long one page is given to close. */
const CLOSE_MS = 2000;
const WEB_ADDRESS = /^https?:/;

/** A click opened a tab on another origin: the step fails, is not retried and is never healed. */
export class NewTabError extends Error {
  constructor(readonly origin: string) {
    super(`the link opened a new tab on ${new URL(origin).host}`);
    this.name = 'NewTabError';
  }
}

export interface FlowTabs {
  /** Forgets what was seen so far: called before an action, so that only its own tabs are followed. */
  mark(): void;
  /**
   * The tab the flow goes on in after the actions since `mark`: the newest tab they opened, when it is on the app's
   * origin, else `current` (the first page again when `current` closed itself). Throws `NewTabError` when any tab opened
   * since `mark` is on another origin or was stopped on its way to one.
   */
  follow(current: Page): Promise<Page>;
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

export function watchTabs(first: Page, guard: OriginGuard, loadMs: number): FlowTabs {
  const context = first.context();
  const opened: Page[] = [];
  const followed = new Set<Page>();
  let requested = 0;
  let since = { opened: 0, requested: 0 };
  const onPage = (page: Page): void => void opened.push(page);
  const onRequest = (request: Request): void => {
    if (isNewTabRequest(request)) requested += 1;
  };
  context.on('page', onPage);
  context.on('request', onRequest);

  /** The tabs opened since `mark`; one whose first request is on its way is waited for. */
  async function newTabs(): Promise<Page[]> {
    // the request of a tab can be heard before the tab: it is waited for, but not for ever (an aborted one may give none)
    if (requested > since.requested && opened.length === since.opened) await context.waitForEvent('page', { timeout: loadMs }).catch(() => undefined);
    return opened.slice(since.opened);
  }

  /** Waits for a tab to have loaded what it was sent to; one that stays blank is waited for only a short time. */
  async function arrived(tab: Page): Promise<void> {
    // a navigation that the guard stops ends the wait too
    if (!WEB_ADDRESS.test(tab.url())) await tab.waitForURL(WEB_ADDRESS, { waitUntil: 'commit', timeout: BLANK_TAB_MS }).catch(() => undefined);
    await tab.waitForLoadState('load', { timeout: loadMs }).catch(() => undefined);
  }

  return {
    mark() {
      since = { opened: opened.length, requested };
      // a tab that the page opened on its own, before this action, is not this action's
      guard.takeBlockedNewTab();
    },
    async follow(current) {
      const tabs = await newTabs();
      await Promise.all(tabs.map(arrived));
      const blocked = guard.takeBlockedNewTab();
      if (blocked !== null) throw new NewTabError(blocked);
      // every tab, one that opened during the wait too: a redirect hop is not routed (D151), so a tab can have landed off
      // the app, and the stopped navigation of a blank tab is kept under its page
      for (const tab of opened.slice(since.opened)) {
        const foreign = guard.foreignOrigin(tab);
        if (foreign !== null) throw new NewTabError(foreign);
      }
      const tab = tabs.filter((page) => !page.isClosed()).at(-1);
      if (tab === undefined) return current.isClosed() ? first : current;
      // a blank tab (`about:blank`, a download) has no page to go on with
      if (!WEB_ADDRESS.test(tab.url())) return current;
      followed.add(tab);
      since = { opened: opened.length, requested };
      return tab;
    },
    hasUnfollowed: () => opened.some((page) => !followed.has(page)),
    async close() {
      context.off('page', onPage);
      context.off('request', onRequest);
      // every page of the context, not only the ones heard of: a tab that opened late must not live on with the session
      await Promise.all(context.pages().filter((page) => page !== first).map((page) => within(CLOSE_MS, page.close())));
    },
  };
}
