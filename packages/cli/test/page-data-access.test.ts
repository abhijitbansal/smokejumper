// What a visit of `plan`, `routes` or a draft refuses when it sends http access, before any browser opens a page. The
// probes are the real ones against a loopback server; the browser is one that must not be reached.
import type { ResolvedConfig } from '@smokejumper/spec';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { DESTRUCTIVE_WITH_ACCESS, visit } from '../src/commands/page-data';
import { crawlAll } from '../src/commands/plan-pages';

const HTTP = { headers: { 'x-bypass': '1' } };
const browser = { newContext: () => Promise.reject(new Error('a page was opened')) } as unknown as Browser;

let site: TestServer;
beforeAll(async () => {
  site = await startServer({ routes: { '/': respond.html('<p>app</p>') } });
});
afterAll(() => site.close());
beforeEach(() => {
  site.requests.length = 0;
});

const config = (): ResolvedConfig => ({ http: HTTP, exclude: [], crawl: { exclude: [], excludeQuery: [], maxPages: 5 } }) as unknown as ResolvedConfig;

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
