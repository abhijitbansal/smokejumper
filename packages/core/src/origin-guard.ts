import type { BrowserContext, Frame, Page } from 'playwright';

/**
 * Keeps a browser context on one origin. Flows, the judge and the planner send what they see to a
 * model, so a page that left the app (a link, a script, a redirect) must never be opened, let alone sent.
 */
export interface OriginGuard {
  readonly origin: string;
  /**
   * The foreign origin a top-level navigation was aborted for since the last call, or null; it clears the mark. With
   * a page, only the navigations that page made count (a popup's blocked navigation is not the main page's); without
   * one, any page's, the latest first. A popup's first request has no page yet, so only the no-argument call sees it.
   */
  takeBlocked(page?: Page): string | null;
  /**
   * The foreign origins that first navigations of new tabs were aborted for since the last call, each once, the first
   * stopped first; it clears those marks only. Such a request has no page yet, so no page's own mark holds it.
   */
  takeBlockedNewTabs(): string[];
  /**
   * The foreign origin the page was just sent to (an aborted navigation of this page) or is on, or null while it is on
   * the app origin or on a page that has no origin (`about:blank`, `data:`). Clears the page's blocked mark.
   */
  foreignOrigin(page: Page): string | null;
}

const guards = new WeakMap<BrowserContext, Map<string, OriginGuard>>();

/** The frame of a navigation request, or null for the first request of a popup, whose frame does not exist yet. */
function frameOf(request: { frame(): Frame }): Frame | null {
  try {
    return request.frame();
  } catch {
    return null;
  }
}

/**
 * Installs the guard once per context and origin: a catch-all route aborts every top-level http(s)
 * navigation request, in any page of the context, whose origin differs. It sees a navigation request, not a hop that
 * follows a redirect (D151). Other requests fall back to the handlers registered before it.
 */
export async function guardOrigin(context: BrowserContext, origin: string): Promise<OriginGuard> {
  const byOrigin = guards.get(context) ?? new Map<string, OriginGuard>();
  guards.set(context, byOrigin);
  const existing = byOrigin.get(origin);
  if (existing) return existing;

  // by the page that made the request (null: a popup's first request, which has no page yet), latest last
  const blocked = new Map<Page | null, string>();
  /** Every new tab's origin, not only the latest: a later tab's must not hide the one of a click. */
  const newTabs = new Set<string>();
  const guard: OriginGuard = {
    origin,
    takeBlocked: (page) => {
      if (page !== undefined) {
        const seen = blocked.get(page) ?? null;
        blocked.delete(page);
        return seen;
      }
      let latest: string | null = null;
      for (const seen of blocked.values()) latest = seen;
      blocked.clear();
      newTabs.clear();
      return latest;
    },
    takeBlockedNewTabs: () => {
      const seen = [...newTabs];
      newTabs.clear();
      blocked.delete(null);
      return seen;
    },
    foreignOrigin: (page) => {
      const seen = guard.takeBlocked(page);
      if (seen !== null) return seen;
      // the new tab of a download has a page and no address at all
      if (!URL.canParse(page.url())) return null;
      const landed = new URL(page.url());
      if (landed.protocol !== 'http:' && landed.protocol !== 'https:') return null;
      return landed.origin === origin ? null : landed.origin;
    },
  };
  byOrigin.set(origin, guard);
  await context.route('**/*', (route) => {
    const request = route.request();
    if (!request.isNavigationRequest()) return route.fallback();
    const frame = frameOf(request);
    if (frame !== null && frame.parentFrame() !== null) return route.fallback();
    const target = new URL(request.url());
    if ((target.protocol !== 'http:' && target.protocol !== 'https:') || target.origin === origin) return route.fallback();
    const page = frame?.page() ?? null;
    blocked.delete(page);
    blocked.set(page, target.origin);
    if (page === null) newTabs.add(target.origin);
    return route.abort('blockedbyclient');
  });
  return guard;
}
