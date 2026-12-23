// What a visit of `plan`, `routes` or a draft refuses when it sends http access, before any browser opens a page. The
// probes are the real ones against a loopback server; the browser is one that must not be reached.
import type { ResolvedConfig } from '@smokejumper/spec';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { draftNewRoutes } from '../src/commands/drafts';
import { DESTRUCTIVE_WITH_ACCESS, visit } from '../src/commands/page-data';
import { crawlAll, visitEach } from '../src/commands/plan-pages';
import { freshRunDir } from '../../core/test/run-harness';

const HTTP = { headers: { 'x-bypass': '1' } };
const browser = { newContext: () => Promise.reject(new Error('a page was opened')) } as unknown as Browser;

let site: TestServer;
beforeAll(async () => {
  site = await startServer({ routes: { '/': respond.html('<p>app</p>'), '/act': respond.redirect('/#/cart?action=delete') } });
});
afterAll(() => site.close());
beforeEach(() => {
  site.requests.length = 0;
});

const config = (excludeQuery: string[] = []): ResolvedConfig =>
  ({ http: HTTP, root: '.', specsDir: 'specs', exclude: [], model: { planner: 'm' }, crawl: { exclude: [], excludeQuery, maxPages: 5 } }) as unknown as ResolvedConfig;

const ACTS = 'it redirects to an address that acts by its query (/#/cart, crawl.excludeQuery), which a run that sends http.headers or http.credentials never requests';
const asked = (): string[] => site.requests.map((request) => request.url);

describe('a redirect to an address behind a hash whose query acts', () => {
  const act = () => config(['action=delete']);

  it('stops a visit', async () => {
    expect(await visit(browser, `${site.url}/act`, false, HTTP, [], [], undefined, undefined, ['action=delete'])).toEqual({ status: null, error: ACTS });
    expect(asked()).toEqual(['/act']);
  });

  it('stops the crawl that `plan` would start there', async () => {
    await expect(crawlAll(browser, new URL(`${site.url}/act`), act(), false)).rejects.toThrow(ACTS);
    expect(asked()).toEqual(['/act']);
  });

  it('stops a route that `plan` was given', async () => {
    const read = await visitEach(browser, { config: act(), baseURL: site.url } as Parameters<typeof visitEach>[1], [{ target: '/act' }], false);
    expect(read).toEqual([{ request: { target: '/act' }, why: ACTS }]);
    expect(asked()).toEqual(['/act']);
  });

  it('gets no draft for a new route', async () => {
    const made = await draftNewRoutes({ routes: ['/act'], baseURL: site.url, config: act(), browser, client: null, runDir: await freshRunDir(), runRef: 'r', deadline: Date.now() + 60_000 });
    expect([made.drafts, made.warnings]).toEqual([[], [`no draft for /act: ${ACTS}`]]);
    expect(asked()).toEqual(['/act']);
  });
});

describe('an asked address whose path behind the hash signs out', () => {
  it.each(['/#/logout', '/#!/account%2Flogout'])('is refused by a visit as a logout page, and nothing is asked: %s', async (path) => {
    expect(await visit(browser, `${site.url}${path}`, false, HTTP)).toEqual({ status: null, error: DESTRUCTIVE_WITH_ACCESS });
    expect(site.requests).toEqual([]);
  });

  it('ends a crawl of `plan` that would start there, named by its route', async () => {
    await expect(crawlAll(browser, new URL(`${site.url}/#/logout`), config(), false)).rejects.toThrow(`cannot plan /#/logout: ${DESTRUCTIVE_WITH_ACCESS}`);
    expect(site.requests).toEqual([]);
  });
});
