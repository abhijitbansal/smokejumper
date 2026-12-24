// A redirect into a hash page is judged by every path of that page and by the query inside its hash. The server never sees
// the hash, so only the probe that walks the redirects by hand can stop before a browser runs the app's router on it.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { createSkippedPaths, recordSkippedProbes } from '../src/destructive-paths';
import { redirectIntoLeftOut } from '../src/left-out';
import { refuseGuardedLoad } from '../src/pre-load-probe';

let site: TestServer;

beforeAll(async () => {
  site = await startServer({
    routes: {
      '/': respond.html('<!doctype html><title>App</title>'),
      '/out': respond.redirect('/#/logout'),
      '/out-bang': respond.redirect('/#!/logout'),
      '/out-encoded': respond.redirect('/#/account%2Flogout'),
      '/act': respond.redirect('/#/cart?action=delete'),
      '/cart': respond.redirect('/#/cart'),
      '/admin-door': respond.redirect('/#/admin/users'),
    },
  });
});
beforeEach(() => {
  site.requests.length = 0;
});
afterAll(async () => {
  await site.close();
});

const at = (path: string): string => `${site.url}${path}`;
const askedFor = (): string[] => [...new Set(site.requests.map((request) => request.url))];

describe('the probe before a page that carries credentials, for a redirect into a hash page', () => {
  it.each([
    ['/out', '/#/logout'],
    ['/out-bang', '/#!/logout'],
    ['/out-encoded', '/#/account%2Flogout'],
  ])('refuses %s, which leads to %s, without asking for the document again', async (door, route) => {
    const refusal = await refuseGuardedLoad(at(door), { http: { headers: { 'x-bypass': '1' } } });
    expect(refusal).toMatchObject({ kind: 'unreachable', stoppedPath: route });
    expect((refusal as { message: string }).message).toContain(`it redirects to a logout or delete path (${route})`);
    expect(askedFor()).toEqual([door]);
  });

  it('refuses a redirect whose query behind the hash acts, and names no value of it', async () => {
    const refusal = await refuseGuardedLoad(at('/act'), { excludeQuery: ['action=delete'] });
    expect(refusal).toEqual({
      kind: 'unreachable',
      message:
        'it redirects to an address that acts by its query (/#/cart, crawl.excludeQuery), which a run that carries a saved sign-in, http.headers or http.credentials never requests',
    });
    expect(askedFor()).toEqual(['/act']);
  });

  it('loads the page when the hash it is sent to is an ordinary one', async () => {
    expect(await refuseGuardedLoad(at('/cart'), { excludeQuery: ['action=delete'] })).toBeUndefined();
  });

  it('asks for the address a spec names itself, whatever the query behind its hash does', async () => {
    const own = at('/#/cart?action=delete');
    expect(await refuseGuardedLoad(own, { ownUrl: own, excludeQuery: ['action=delete'] })).toBeUndefined();
  });
});

describe('a link probe that stopped before a hash page', () => {
  it('records a logout path behind a hash by its route', async () => {
    const skipped = createSkippedPaths();
    const links = recordSkippedProbes({ check: async () => ({ status: null, finalUrl: at('/#/logout'), method: 'HEAD', skipped: true }) }, skipped);
    await links.check(at('/out'));
    expect(skipped.list()).toEqual(['/#/logout']);
  });
});

describe('the probe for a page that exclude names, behind a hash', () => {
  it('stops before the excluded hash page and answers with its route', async () => {
    expect(await redirectIntoLeftOut(at('/admin-door'), { globs: ['/admin/**'] })).toBe('/#/admin/users');
    expect(askedFor()).toEqual(['/admin-door']);
  });

  it('asks nothing of a logout page behind a hash with credentials', async () => {
    expect(await redirectIntoLeftOut(at('/out'), { globs: ['/admin/**'], http: { headers: { 'x-bypass': '1' } } })).toBeUndefined();
    expect(askedFor()).toEqual(['/out']);
  });
});
