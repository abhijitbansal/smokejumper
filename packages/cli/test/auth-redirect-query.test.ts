// The two visits of `auth` that carry access ask `baseURL` by hand first: a redirect to a hash whose query holds a
// parameter of `crawl.excludeQuery` is not loaded, as in a run. The probes are real, against a loopback server.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { preflightSignIn } from '../src/auth/preflight';
import { verifyBeforeSave } from '../src/auth/verify';

let site: TestServer;
beforeAll(async () => {
  site = await startServer({ routes: { '/': respond.html('<p>app</p>'), '/act': respond.redirect('/#/cart?action=delete') } });
});
afterAll(() => site.close());
beforeEach(() => {
  site.requests.length = 0;
});

const asked = (): string[] => [...new Set(site.requests.map((request) => request.url))];
const excludeQuery = ['action=delete'];
const loginPaths = ['/login'];

describe('a baseURL that redirects to a hash whose query acts', () => {
  it('is not loaded by the check of a copied sign-in', async () => {
    const goto = vi.fn();
    const context = { route: async () => undefined, newPage: async () => ({ goto }), close: async () => undefined };
    const launch = async () => ({ newContext: async () => context, close: async () => undefined, isConnected: () => true }) as unknown as Browser;

    const outcome = await verifyBeforeSave({ launch, baseURL: `${site.url}/act`, state: { cookies: [], origins: [] }, loginPaths, excludeQuery });

    expect(outcome).toEqual({ kind: 'unconfirmed', why: 'unsafe-redirect' });
    expect([goto.mock.calls, asked()]).toEqual([[], ['/act']]);
  });

  it('is not loaded by the visit before the copy, which then says nothing of it', async () => {
    const launch = vi.fn<() => Promise<Browser>>();

    const found = await preflightSignIn({ baseURL: `${site.url}/act`, loginPaths, http: { headers: { 'x-bypass': '1' } }, launch, excludeQuery });

    expect(found).toEqual({ kind: 'unreachable' });
    expect([launch.mock.calls, asked()]).toEqual([[], ['/act']]);
  });
});
