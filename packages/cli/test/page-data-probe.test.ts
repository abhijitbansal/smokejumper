import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { visit } from '../src/commands/page-data';

/** The probe that `visit` makes before it loads a page when `exclude` is set (D412): it keeps to the time it is given. */
let site: TestServer;
const NO_BROWSER = 'stopped before the page was opened';
// a browser that is never reached by what these tests look at: the probe ends before it, or the page is not opened at all
const browser = { newContext: () => Promise.reject(new Error(NO_BROWSER)) } as unknown as Browser;

beforeAll(async () => {
  site = await startServer({
    routes: {
      '/old': respond.redirect('/admin/landing'),
      '/plain': respond.html('<p>x</p>'),
      '/': respond.html('<p>app</p>'),
      '/out': respond.redirect('/#/logout'),
      '/door': respond.redirect('/#!/admin/users'),
    },
  });
});
afterAll(() => site.close());
beforeEach(() => {
  site.requests.length = 0;
});

describe('visit with a page that exclude names', () => {
  it('does not load a page whose redirect leads to it (positive control: the probe runs when there is time)', async () => {
    const page = await visit(browser, `${site.url}/old`, false, undefined, [], ['/admin/**'], Date.now() + 60_000);
    expect(page).toMatchObject({ status: null, error: expect.stringContaining('/admin/landing') });
    expect(site.requests.map((q) => q.url)).toEqual(['/old']);
  });

  it('asks nothing when the time of the run is used up, and goes on to the page', async () => {
    await expect(visit(browser, `${site.url}/old`, false, undefined, [], ['/admin/**'], Date.now() - 1)).rejects.toThrow(NO_BROWSER);
    expect(site.requests).toEqual([]);
  });
});

// the server never sees the hash: only the probe that walks the redirects can stop before a browser runs the app's router
describe('visit with http access, for a redirect into a hash page', () => {
  it.each([
    ['/out', 'it redirects to a logout or delete path (/#/logout)'],
    ['/door', 'redirected to the excluded path /#!/admin/users'],
  ])('does not load %s', async (door, error) => {
    const page = await visit(browser, `${site.url}${door}`, false, { headers: { 'x-bypass': '1' } }, ['/admin/**']);
    expect(page).toMatchObject({ status: null, error: expect.stringContaining(error) });
    expect(site.requests.map((q) => q.url)).toEqual([door]);
  });
});
