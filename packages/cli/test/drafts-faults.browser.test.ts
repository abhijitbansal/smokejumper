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
import { draftNewRoutes } from '../src/commands/drafts';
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
