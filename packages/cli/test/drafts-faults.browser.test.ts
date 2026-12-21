/**
 * A fault while the draft of a new route is made costs that draft and nothing else: it is a warning that names the route,
 * and the other routes are still drafted. The report of the run is written after the drafts, so a throw or a wait with no
 * end here would lose it.
 */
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

async function draftsOf(routes: string[], readMs: number) {
  const runDir = await makeTempDir('sj-drafts-');
  const config = resolveConfig({ baseURL: site.url }, runDir, null);
  return draftNewRoutes({ routes, baseURL: site.url, config, browser, client: null, runDir, runRef: 'run', deadline: Date.now() + 60_000, readMs });
}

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
