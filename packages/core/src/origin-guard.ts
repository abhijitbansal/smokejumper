import type { BrowserContext, Page } from 'playwright';

/**
 * Keeps a browser context on one origin. Flows, the judge and the planner send what they see to a
 * model, so a page that left the app (a link, a script, a redirect) must never be opened, let alone sent.
 */
export interface OriginGuard {
  readonly origin: string;
  /** The foreign origin a main-frame navigation was aborted for since the last call, or null. Clears it. */
  takeBlocked(): string | null;
  /** The foreign origin the page is on or was just sent to, or null while it is on the app origin. Clears the blocked mark. */
  foreignOrigin(page: Page): string | null;
}

const guards = new WeakMap<BrowserContext, Map<string, OriginGuard>>();

/**
 * Installs the guard once per context and origin: a catch-all route aborts every top-level http(s)
 * navigation, in any page of the context and after any redirect hop, whose origin differs. Other
 * requests fall back to the handlers registered before it.
 */
export async function guardOrigin(context: BrowserContext, origin: string): Promise<OriginGuard> {
  const byOrigin = guards.get(context) ?? new Map<string, OriginGuard>();
  guards.set(context, byOrigin);
  const existing = byOrigin.get(origin);
  if (existing) return existing;

  let blocked: string | null = null;
  const guard: OriginGuard = {
    origin,
    takeBlocked: () => {
      const seen = blocked;
      blocked = null;
      return seen;
    },
    foreignOrigin: (page) => {
      const seen = guard.takeBlocked();
      if (seen !== null) return seen;
      const landed = new URL(page.url());
      return landed.origin === origin ? null : landed.origin;
    },
  };
  byOrigin.set(origin, guard);
  await context.route('**/*', (route) => {
    const request = route.request();
    if (!request.isNavigationRequest() || request.frame().parentFrame() !== null) return route.fallback();
    const target = new URL(request.url());
    if ((target.protocol !== 'http:' && target.protocol !== 'https:') || target.origin === origin) return route.fallback();
    blocked = target.origin;
    return route.abort('blockedbyclient');
  });
  return guard;
}
