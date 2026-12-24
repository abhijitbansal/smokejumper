// A router with no slash behind the hash acts on `#logout` and `#!logout`. Such a hash names no page of its own, so only a
// redirect that puts one on an address is judged by its words, and only for a run that carries a credential. An anchor a
// link already had is a place on a page, as before. Only the page pass of a crawl is a fake here.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { createSkippedPaths, destructiveRoute, recordSkippedProbes } from '../src/destructive-paths';
import { executeRun, silentLogger, type RunDeps, type RunPlan } from '../src/index';
import { redirectIntoLeftOut } from '../src/left-out';
import { runPagePass } from '../src/page-pass';
import { refuseGuardedLoad } from '../src/pre-load-probe';
import { freshRunDir, mkSpecIn } from './run-harness';

vi.mock('../src/page-pass', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/page-pass')>()), runPagePass: vi.fn() }));

const TOKEN = '9f8e7d6c5b4a39281706';

/** Each door, where its redirect leads, and the route a message names for it. */
const ACTING = [
  ['/bye', '/#logout', '/#logout'],
  ['/bang', '/#!logout', '/#!logout'],
  ['/once', '/#%2Flogout', '/#%2Flogout'],
  ['/twice', '/#account%252Fsign-out', '/#account%252Fsign-out'],
  ['/twice-page', '/#/account%252Flogout', '/#/account%252Flogout'],
  ['/with-query', '/#delete?id=7', '/#delete'],
  ['/with-token', `/#logout/${TOKEN}`, '/#logout/REDACTED'],
] as const;

const html = respond.html('<!doctype html><title>App</title>');

let site: TestServer;
let loaded: string[];
let links: string[];

beforeAll(async () => {
  site = await startServer({
    routes: {
      '/': html,
      '/a': html,
      '/help': html,
      '/to-section': respond.redirect('/help#section-2'),
      '/moved': respond.redirect('/help#delete'),
      '/prose': respond.redirect('/help#delete-your-account'),
      ...Object.fromEntries(ACTING.map(([door, to]) => [door, respond.redirect(to)])),
    },
  });
});
afterAll(async () => {
  await site.close();
});
beforeEach(() => {
  site.requests.length = 0;
  loaded = [];
  links = [];
  vi.mocked(runPagePass).mockImplementation(async (input) => {
    loaded.push(input.url.slice(site.url.length));
    const page = { route: input.route, url: input.url, viewport: input.width, kind: 'page' as const, status: 200, durationMs: 0, metrics: {} };
    return { page, findings: [], links: input.url === `${site.url}/` ? links.map(at) : [], warnings: [] };
  });
});

const at = (path: string): string => `${site.url}${path}`;
const askedFor = (): string[] => [...new Set(site.requests.map((request) => request.url))];
const HTTP = { headers: { 'x-bypass': '1' } };

describe('the probe before a page that carries credentials, for a redirect onto a bare hash', () => {
  it.each(ACTING)('refuses %s, which leads to %s', async (door, to, route) => {
    const refusal = await refuseGuardedLoad(at(door), { http: HTTP });
    // the path for the report's list is masked where it is added; the message is masked here
    expect(refusal).toMatchObject({ kind: 'unreachable', stoppedPath: to.split('?')[0] });
    expect((refusal as { message: string }).message).toContain(`it redirects to a logout or delete path (${route})`);
    expect(askedFor()).toEqual([door]);
  });

  it('loads a page it is sent to with an anchor that names no such action', async () => {
    expect(await refuseGuardedLoad(at('/to-section'), { http: HTTP })).toBeUndefined();
  });

  // an anchor is prose far more often than a path is: only the whole word of the list counts
  it('loads a page it is sent to with an anchor that only starts with such a word', async () => {
    expect(await refuseGuardedLoad(at('/prose'), { http: HTTP })).toBeUndefined();
  });

  // the browser keeps the anchor of the asked address: it is the link's own word, not the redirect's
  it('loads a page whose address was asked with that very anchor', async () => {
    const own = at('/moved#delete');
    expect(await refuseGuardedLoad(own, { http: HTTP, ownUrl: own })).toBeUndefined();
  });
});

describe('the word of a bare hash', () => {
  const route = (hash: string) => destructiveRoute(new URL(`http://app.test/faq${hash}`));

  it.each(['#logout', '#!logout', '#sign-out', '#Sign_Out', '#%6Cogout', '#delete?id=7'])('%s is a logout or delete address', (hash) => {
    expect(route(hash)).toBe(`/faq${hash.split('?')[0]}`);
  });

  it.each(['#delete-your-account', '#delete-a-file', '#logout-help', '#unsubscribed'])('%s is a place on the page', (hash) => {
    expect(route(hash)).toBeUndefined();
  });

  // with a slash it is read as a path, where a segment that starts with a word counts
  it.each(['#account/delete-all', '#account%252Flogout-now'])('%s is read as a path', (hash) => {
    expect(route(hash)).toBe(`/faq${hash}`);
  });
});

describe('the other probes of a run with credentials', () => {
  it('records the bare hash that a link probe stopped before', async () => {
    const skipped = createSkippedPaths();
    const cache = recordSkippedProbes({ check: async () => ({ status: null, finalUrl: at('/#logout'), method: 'HEAD', skipped: true }) }, skipped);
    await cache.check(at('/bye'));
    expect(skipped.list()).toEqual(['/#logout']);
  });

  it('asks nothing behind such a redirect while looking for an excluded page', async () => {
    expect(await redirectIntoLeftOut(at('/bye'), { globs: ['/admin/**'], http: HTTP })).toBeUndefined();
    expect(askedFor()).toEqual(['/bye']);
  });
});

const crawl = async (over: Partial<RunPlan> = {}, start = '/', auth?: RunDeps['auth']) =>
  executeRun(
    {
      mode: 'crawl',
      baseURL: site.url,
      targets: [],
      specs: [],
      excludes: [],
      concurrency: 1,
      devServer: false,
      runDir: await freshRunDir(),
      deadline: Date.now() + 60_000,
      crawl: { startURL: at(start), maxPages: 10, excludes: [], viewports: [1440] },
      ...over,
    },
    { checks: [], log: silentLogger, browser: {} as Browser, ...(auth ? { auth } : {}) },
  );

describe('a crawl with credentials', () => {
  it('visits no link that is redirected onto a bare logout hash, and names it', async () => {
    links = ['/bye', '/a'];
    const outcome = await crawl({ http: HTTP });
    expect([loaded.sort(), outcome.skippedPaths]).toEqual([['/', '/a'], ['/#logout']]);
  });

  it('cannot start there, and says why', async () => {
    await expect(crawl({ http: HTTP }, '/bye')).rejects.toThrow('it redirects to /#logout, which a signed-in run never requests');
  });

  it('follows a redirect onto an anchor that names no action, and a link with its own anchor', async () => {
    links = ['/to-section', '/help#delete-account'];
    const outcome = await crawl({ http: HTTP });
    expect([loaded.sort(), outcome.skippedPaths]).toEqual([['/', '/help'], undefined]);
  });

  it('keeps no page of a spec that signs in as requested when it is sent there', async () => {
    const state = join(await freshRunDir(), 'state.json');
    await writeFile(state, JSON.stringify({ cookies: [], origins: [] }));
    links = ['/bye', '/a'];
    const specs = [mkSpecIn(await freshRunDir(), 'bye', 'route: /bye\nauth: user\npurpose: p\nstatus: approved')];
    await crawl({ specs }, '/', { storageStatePath: async () => state });
    expect(loaded.sort()).toEqual(['/', '/a']);
  });
});

describe('a crawl with no credential', () => {
  it('follows the redirect, as before', async () => {
    const outcome = await crawl({}, '/bye');
    expect([outcome.skippedPaths, askedFor()]).toEqual([undefined, ['/bye', '/']]);
  });
});
