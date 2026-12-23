// What the origin guard keeps of the new tabs it stopped. The route itself is run against a browser in
// origin-guard.browser.test.ts; here its handler is called with made-up requests.
import type { BrowserContext, Route } from 'playwright';
import { describe, expect, it } from 'vitest';
import { guardOrigin } from '../src/origin-guard';

async function guardAlone() {
  let handle: (route: Route) => unknown = () => undefined;
  const context = { route: async (_url: string, handler: (route: Route) => unknown) => void (handle = handler) } as unknown as BrowserContext;
  const guard = await guardOrigin(context, 'http://app.test');
  /** The first request of a new tab: a navigation with no frame yet. */
  const stopNewTab = (url: string): unknown =>
    handle({
      request: () => ({
        isNavigationRequest: () => true,
        url: () => url,
        frame: () => {
          throw new Error('no frame yet');
        },
      }),
      abort: async () => undefined,
      fallback: async () => undefined,
    } as unknown as Route);
  return { guard, stopNewTab };
}

describe('the new tabs the guard stopped', () => {
  it('are all told of, each origin once, and only once', async () => {
    const { guard, stopNewTab } = await guardAlone();
    stopNewTab('http://partner.test/a');
    stopNewTab('http://ads.test/b');
    stopNewTab('http://partner.test/c');
    expect(guard.takeBlockedNewTabs()).toEqual(['http://partner.test', 'http://ads.test']);
    expect(guard.takeBlockedNewTabs()).toEqual([]);
  });

  it('are forgotten when every mark is taken, which gives the latest', async () => {
    const { guard, stopNewTab } = await guardAlone();
    stopNewTab('http://partner.test/a');
    stopNewTab('http://ads.test/b');
    expect(guard.takeBlocked()).toBe('http://ads.test');
    expect(guard.takeBlockedNewTabs()).toEqual([]);
  });
});
