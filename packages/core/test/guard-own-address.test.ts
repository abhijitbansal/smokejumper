// The guard lets a pass navigate to the address its spec names, although its path looks destructive. A password in that
// address is no part of which page it is, and the browser may report the request without it. The context is a fake.
import type { BrowserContext, Route } from 'playwright';
import { describe, expect, it } from 'vitest';
import { createSkippedPaths, guardDestructiveRequests } from '../src/destructive-paths';

/** What the guard does with a navigation to `requested`, when the pass itself navigates to `own`. */
async function answer(own: string, requested: string): Promise<'passed on' | 'stopped'> {
  let handler: ((route: Route) => Promise<void>) | undefined;
  const context = { route: async (_glob: string, set: (route: Route) => Promise<void>) => void (handler = set), cookies: async () => [] };
  await guardDestructiveRequests(context as unknown as BrowserContext, new URL(own).origin, createSkippedPaths(), { allowNavigationTo: own });
  const request = { url: () => requested, isNavigationRequest: () => true, resourceType: () => 'document', headers: () => ({}), frame: () => null };
  let did: 'passed on' | 'stopped' = 'stopped';
  await handler!({ request: () => request, fallback: async () => void (did = 'passed on'), fulfill: async () => undefined } as unknown as Route);
  return did;
}

describe('the sign-out guard and the address a spec names', () => {
  it.each([
    ['as it was written', 'http://ann:pw@app.test/account/delete'],
    ['without its password', 'http://app.test/account/delete'],
  ])('lets the navigation through when the browser reports it %s', async (_name, requested) => {
    expect(await answer('http://ann:pw@app.test/account/delete', requested)).toBe('passed on');
  });

  it('still stops a navigation to another page that deletes', async () => {
    expect(await answer('http://ann:pw@app.test/account/delete', 'http://app.test/account/delete?id=2')).toBe('stopped');
  });
});
