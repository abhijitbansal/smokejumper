/**
 * A fault while the draft of a new route is made costs that draft and nothing else: it is a warning that names the route,
 * and the other routes are still drafted. The report of the run is written after the drafts, so a throw or a wait with no
 * end here would lose it.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { resolveConfig } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { ModelClient } from '@smokejumper/ai';
import { draftInOwnBrowser, draftNewRoutes } from '../src/commands/drafts';
import { page } from './helpers';

/** The read of the links asks the page for its anchors, so a page decides here what the first read of `visit` meets. */
const onRead = (body: string): string => page('<p>x</p>', `<script>document.querySelectorAll = () => { ${body} }</script>`);

let site: TestServer;
let browser: Browser;

beforeAll(async () => {
  site = await startServer({
    routes: {
      '/ok': respond.html(page('<p>fine</p>')),
      '/echo': respond.html(page('<p>Key hunter2-long-value</p><button>Show hunter2-long-value</button>', '<script>document.title = "Key hunter2-long-value"</script>')),
      // a script sends the visitor on once the page has loaded: no probe of a redirect sees it
      '/moves': respond.html(page('<p>moving</p>', '<script>addEventListener("load", () => location.replace("/admin/landing"))</script>')),
      '/admin/landing': respond.html(page('<h1>Admin</h1><p>not for a draft</p>')),
      '/swaps': respond.html(page('<p>x</p>', '<script>addEventListener("load", () => location.assign("/admin/swap"))</script>')),
      '/admin/swap': respond.html(page('<h1>Admin</h1>', '<script>history.replaceState(null, "", "/swaps")</script>')),
      '/frames': respond.html(page('<p>x</p><iframe src="/admin/landing"></iframe>')),
      // in the body: a client-side router shows the other page and puts the address back, with no request
      '/opens': respond.html(page('<p>x</p>', '<script>window.open("/admin/landing")</script>')),
      '/client': respond.html(page('<p>x</p><script>history.pushState(null, "", "/admin/client"); document.querySelector("main").innerHTML = "<h1>Admin</h1>"; history.replaceState(null, "", "/client")</script>')),
      '/hops': respond.html(page('<p>x</p>', '<script>addEventListener("load", () => location.assign("/hop"))</script>')),
      '/hop': respond.redirect('/admin/landing'),
      // `localhost` is another origin than the server's own address: sent there by a script, and by the server
      '/leaves': respond.html(page('<p>x</p>', '<script>addEventListener("load", () => location.replace("http://localhost:" + location.port + "/ok"))</script>')),
      '/away': (q, r) => respond.redirect(`http://localhost:${q.socket.localPort}/ok`)(q, r),
      '/linker': respond.html(page('<a href="/admin/landing">Admin</a>', '<script>fetch("/admin/data")</script>')),
      '/boom': respond.html(onRead("throw new Error('the page says no');")),
      '/loop': respond.html(onRead('for (;;) {}')),
      '/reloads': respond.html(page('<p>again</p>', '<script>addEventListener("load", () => setTimeout(() => location.reload(), 1))</script>')),
    },
  });
  browser = await connectBrowser();
});
afterAll(async () => {
  await browser.close();
  await site.close();
});

async function draftsOf(routes: string[], readMs: number, settings: Record<string, unknown> = {}) {
  const runDir = await makeTempDir('sj-drafts-');
  const config = resolveConfig({ baseURL: site.url, ...settings }, runDir, null);
  return draftNewRoutes({ routes, baseURL: site.url, config, browser, client: null, runDir, runRef: 'run', deadline: Date.now() + 60_000, readMs });
}

describe('a new route whose page a script sends on to an excluded path', () => {
  const REFUSED = 'no draft for /moves: redirected to the excluded path /admin/landing';

  it.each([
    ['exclude names it', { exclude: ['/admin/**'] }],
    ['crawl.exclude names it and the run sends http.headers', { crawl: { exclude: ['/admin/**'] }, http: { headers: { 'x-preview': 'on' } } }],
  ])('is not drafted when %s', async (_why, settings) => {
    const result = await draftsOf(['/moves', '/ok'], 20_000, settings);

    expect(result.drafts.map((d) => d.route)).toEqual(['/ok']);
    expect(result.warnings).toEqual([REFUSED]);
  });

  it('is drafted where it lands when nothing excludes it (control)', async () => {
    const result = await draftsOf(['/moves'], 20_000);

    expect(result.drafts.map((d) => d.route)).toEqual(['/moves']);
    expect(Object.values(result.texts).join('')).toContain('route: /moves');
    expect(result.warnings).toEqual([]);
  });
});

describe('a new route whose page asks for or shows an excluded page, and then hides it (D424)', () => {
  const settings = { exclude: ['/admin/**'] };
  const hits = (path: string): number => site.requests.filter((request) => request.url === path).length;

  const MOVED = 'redirected to the excluded path';
  // the page did not move: the words say what it did (D427)
  const BESIDE = 'it has a frame or opens a window on the excluded path';

  it.each([
    ['sends itself there, where a script would put the first address back', '/swaps', '/admin/swap', MOVED],
    ['frames it', '/frames', '/admin/landing', BESIDE],
    ['opens a window on it', '/opens', '/admin/landing', BESIDE],
    ['moves its address there and back with no request', '/client', '/admin/client', MOVED],
  ])('is not drafted when a page %s, and the excluded page is never loaded', async (_how, route, excluded, words) => {
    const before = hits(excluded);

    const result = await draftsOf([route, '/ok'], 20_000, settings);

    expect(result.drafts.map((d) => d.route)).toEqual(['/ok']);
    expect(result.warnings).toEqual([`no draft for ${route}: ${words} ${excluded}`]);
    expect(hits(excluded)).toBe(before);
  });

  // the app answered and the page was loaded, then refused: the run did open something (D427)
  it.each(['/swaps', '/frames', '/opens', '/client', '/moves', '/leaves'])('counts %s as a page that opened, though it gets no draft', async (route) => {
    const result = await draftsOf([route], 20_000, settings);

    expect(result.drafts).toEqual([]);
    expect(result.noPageOpened).toBeUndefined();
  });

  it.each([
    ['is refused before its page is loaded', '/hop'],
    ['the server sends to another origin, so no page of the app is loaded', '/away'],
  ])('counts a route that %s as not opened (control)', async (_how, route) => {
    const result = await draftsOf([route], 20_000, settings);

    expect(result.drafts).toEqual([]);
    expect(result.noPageOpened).toBe(true);
  });

  it('is not drafted when a script goes there through a redirect of the server', async () => {
    const result = await draftsOf(['/hops', '/ok'], 20_000, settings);

    expect(result.drafts.map((d) => d.route)).toEqual(['/ok']);
    expect(result.warnings).toEqual(['no draft for /hops: redirected to the excluded path /admin/landing']);
  });

  it('is drafted when a page only links to it and fetches from it, and the link is not requested (control)', async () => {
    const before = hits('/admin/landing');

    const result = await draftsOf(['/linker'], 20_000, settings);

    expect(result.drafts.map((d) => d.route)).toEqual(['/linker']);
    expect(result.warnings).toEqual([]);
    expect(hits('/admin/landing')).toBe(before);
  });
});

describe('a known secret that a new route gives back', () => {
  it('is in no draft, in no text of the report and in no file of the run folder (D424)', async () => {
    const runDir = await makeTempDir('sj-drafts-');
    const config = resolveConfig({ baseURL: site.url }, runDir, null);
    const scrub = (text: string): string => text.replaceAll('hunter2-long-value', 'REDACTED');

    const result = await draftNewRoutes({ routes: ['/echo'], baseURL: site.url, config, browser, client: null, runDir, runRef: 'run', deadline: Date.now() + 60_000, scrub });

    const written = await readFile(join(runDir, result.drafts[0]!.file), 'utf8');
    // control: the draft holds the words of the page
    expect(written).toContain('Key REDACTED');
    expect([written, ...Object.values(result.texts)].filter((text) => text.includes('hunter2'))).toEqual([]);
  });

  it('keeps the id of a proposed flow, which is a name, and masks its steps (D427)', async () => {
    const runDir = await makeTempDir('sj-drafts-');
    const config = resolveConfig({ baseURL: site.url }, runDir, null);
    const scrub = (text: string): string => text.replaceAll('hunter2-long-value', 'REDACTED');
    const value = { purpose: 'A page.', flows: [{ id: 'show-hunter2-long-value', steps: ['Click Show hunter2-long-value'] }], invariants: [] };
    const client = { call: async () => ({ ok: true, value }) } as unknown as ModelClient;

    await draftNewRoutes({ routes: ['/echo'], baseURL: site.url, config, browser, client, runDir, runRef: 'run', deadline: Date.now() + 60_000, scrub });

    const proposals = await readFile(join(runDir, 'spec-proposals.json'), 'utf8');
    expect(proposals).toContain('show-hunter2-long-value');
    expect(proposals).toContain('Click Show REDACTED');
  });
});

describe('the time and the faults of the drafting (D424)', () => {
  const opts = async (over: Record<string, unknown> = {}) => {
    const runDir = await makeTempDir('sj-drafts-');
    const config = resolveConfig({ baseURL: site.url }, runDir, null);
    return { routes: ['/ok'], baseURL: site.url, config, client: null, runDir, runRef: 'run', deadline: Date.now() + 60_000, ...over };
  };

  it('writes a skeleton and says why when the model has not answered at the end of the time budget', async () => {
    const silent = { call: () => new Promise(() => undefined) } as unknown as ModelClient;

    const result = await draftNewRoutes({ ...(await opts({ client: silent, deadline: Date.now() + 3_000 })), browser });

    expect(result.drafts).toEqual([{ route: '/ok', file: 'drafts/ok.md', drafted: 'skeleton' }]);
    expect(result.warnings).toEqual(['no model draft for /ok: the model did not answer within the time budget of the run; a skeleton was written']);
  });

  it('keeps a draft that was written when the drafting fails after it', async () => {
    const base = await opts();
    let reads = 0;
    // the planner's name is read for the draft and its marks, and once more by the last step, which then fails
    const model = {
      ...base.config.model,
      get planner(): string {
        if (++reads > 2) throw new Error('the last step failed\nits stack');
        return 'planner';
      },
    };

    const result = await draftInOwnBrowser(async () => ({ newContext: (o?: object) => browser.newContext(o), close: async () => undefined }) as unknown as Browser, { ...base, config: { ...base.config, model } });

    expect(result.drafts.map((d) => d.route)).toEqual(['/ok']);
    expect(Object.keys(result.texts)).toEqual(['drafts/ok.md']);
    expect(result.warnings).toEqual(['the drafting of new routes did not finish: the last step failed']);
  });
});

describe('a fault while a new route is drafted', () => {
  it('is a warning that names the route when a read of the page throws, and the other route is drafted', async () => {
    const result = await draftsOf(['/boom', '/ok'], 20_000);

    expect(result.drafts.map((d) => d.route)).toEqual(['/ok']);
    expect(result.warnings).toEqual(['no draft for /boom: the page could not be read: the browser reported an error']);
  });

  it('ends at the read limit on a page in an endless loop, and says so', async () => {
    const result = await draftsOf(['/loop', '/ok'], 2_000);

    expect(result.drafts.map((d) => d.route)).toEqual(['/ok']);
    expect(result.warnings).toEqual(['no draft for /loop: the page could not be read: it gave no answer in time']);
  });

  it('drafts or names every route when a page reloads itself without end', async () => {
    const result = await draftsOf(['/reloads', '/ok'], 3_000);

    // what a read of a reloading page meets depends on where the reload is, so either end is right; losing the run is not
    const named = result.warnings.filter((w) => w.startsWith('no draft for /reloads: the page could not be read'));
    const drafted = result.drafts.map((d) => d.route);
    expect(drafted).toContain('/ok');
    expect(drafted.filter((r) => r === '/reloads').length + named.length).toBe(1);
    expect(result.warnings).toHaveLength(named.length);
  });
});
