// A crawl finds its pages through the links of its start page. When they cannot be read it has not crawled the site.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { buildReport, executeRun, silentLogger } from '../src/index';
import { meta } from './report-builder-helpers';
import { basePlanOf, freshRunDir, mkSpecIn, page } from './run-harness';

// the page's own script makes the read of its links throw: no timing is involved
const NO_LINKS = "<script>const all = document.querySelectorAll.bind(document); document.querySelectorAll = (s) => { if (s === 'a[href]') throw new Error('no links'); return all(s); };</script>";
const WARNING = 'the links of the start page could not be read, so no other page was looked for and the crawl is incomplete';

describe('a crawl whose start page gives no links', () => {
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({
      routes: {
        '/no-links': page('No links', `<a href="/a">a</a>${NO_LINKS}`),
        '/home': page('Home', '<a href="/no-links">next</a>'),
        '/a': page('A'),
        // answers the probe that admits the start URL, and drops the connection of the browser that then loads it
        '/gone': (req, res) => (req.headers['sec-fetch-mode'] === 'navigate' ? void req.socket.destroy() : page('Gone')(req, res)),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  async function run(path: string, status: 'approved' | 'draft' | 'none' = 'none', mode: 'crawl' | 'run' = 'crawl') {
    const root = await freshRunDir();
    const specs = status === 'none' ? [] : [mkSpecIn(root, 'start', `route: ${path}\npurpose: p\nstatus: ${status}`)];
    const plan = basePlanOf(server, root, {
      mode,
      specs,
      ...(mode === 'run' ? { targets: [{ spec: specs[0]!, url: path, viewports: [1440], flowViewport: null }] } : { crawl: { startURL: `${server.url}${path}`, maxPages: 10, excludes: [], viewports: [1440] } }),
    });
    const outcome = await executeRun(plan, { checks: [], log: silentLogger, browser });
    const report = buildReport(outcome, meta, { baseline: null, specs });
    const start = report.pages[0]!;
    return { exit: report.summary.exitCode, incomplete: start.incomplete, pages: report.pages.length, warned: report.warnings.some((w) => w.includes(WARNING)) };
  }

  it('is incomplete', async () => {
    expect(await run('/no-links')).toEqual({ exit: 3, incomplete: ['links'], pages: 1, warned: true });
  });

  it('is incomplete also when a draft spec covers the start page', async () => {
    expect(await run('/no-links', 'draft')).toEqual({ exit: 3, incomplete: ['links'], pages: 1, warned: true });
  });

  it('is incomplete when the start page of a draft spec did not load, since its finding does not gate', async () => {
    expect(await run('/gone', 'draft')).toMatchObject({ exit: 3, incomplete: ['links'] });
  });

  it('adds nothing to a start page that did not load and gates for it (control)', async () => {
    const result = await run('/gone', 'approved');
    expect([result.exit, result.incomplete, result.warned]).toEqual([1, undefined, false]);
  });

  it('says nothing of a later page whose links could not be read (control)', async () => {
    expect(await run('/home')).toEqual({ exit: 0, incomplete: undefined, pages: 2, warned: false });
  });

  it('leaves `run` as it was', async () => {
    expect(await run('/no-links', 'approved', 'run')).toEqual({ exit: 0, incomplete: undefined, pages: 1, warned: false });
  });
});

// only the widest size reads the links: its pass dropped, no size of the start page read any
describe('a crawl whose start page moves to an excluded page at one screen size', () => {
  let browser: Browser;
  let server: TestServer;
  /** A page that a script sends to `/admin/home` when the window is `when` wide. */
  const moves = (title: string, when: string, body = '') => page(title, `${body}<script>addEventListener('load', () => { if (innerWidth ${when}) location.replace('/admin/home'); });</script>`);
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startServer({
      routes: {
        '/wide-moves': moves('Wide', '> 1000', '<a href="/a">a</a>'),
        '/narrow-moves': moves('Narrow', '< 1000', '<a href="/a">a</a>'),
        '/to-a-page-that-moves': page('Home', '<a href="/wide-moves">next</a>'),
        '/a': page('A'),
        '/admin/home': page('Admin'),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  async function crawl(path: string) {
    const root = await freshRunDir();
    const exclude = ['/admin/**'];
    const plan = basePlanOf(server, root, { mode: 'crawl', excludes: exclude, leftOut: exclude, crawl: { startURL: `${server.url}${path}`, maxPages: 10, excludes: [], viewports: [375, 1440] } });
    const report = buildReport(await executeRun(plan, { checks: [], log: silentLogger, browser }), meta, { baseline: null, specs: [] });
    const pages = report.pages.map((p) => `${p.route}@${p.viewport}${p.incomplete ? ` ${p.incomplete.join()}` : ''}`).sort();
    return { exit: report.summary.exitCode, pages, warnings: report.warnings.filter((w) => w.includes('no other page was looked for')) };
  }

  it('is incomplete when the size that reads the links was dropped', async () => {
    expect(await crawl('/wide-moves')).toEqual({
      exit: 3,
      pages: ['/wide-moves@375 links'],
      warnings: ['/wide-moves@1440: the start page moved to an excluded path at the size that reads its links, so no other page was looked for and the crawl is incomplete'],
    });
  });

  it('passes when a size that reads no links was dropped (control)', async () => {
    const result = await crawl('/narrow-moves');
    expect([result.exit, result.pages, result.warnings]).toEqual([0, ['/a@1440', '/a@375', '/narrow-moves@1440'], []]);
  });

  it('says nothing of a later page that moves at one size (control)', async () => {
    const result = await crawl('/to-a-page-that-moves');
    expect([result.exit, result.warnings]).toEqual([0, []]);
  });
});
