import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';

/** `crawl.excludeQuery` (D438): a link that does something by its query is neither visited nor requested by the link check. */
let site: TestServer;

beforeAll(async () => {
  site = await startServer({
    routes: {
      '/': respond.html(
        page(
          '<a href="/product">product</a> <a href="/product?add-to-cart=5">add</a> <a href="/?Remove_Item=7">remove</a> <a href="/product?color=red">red</a> <a href="/old">old</a>' +
            // `action` counts by its value only, also written as a list
            ' <a href="/product?action=history">history</a> <a href="/product?action[]=delete">drop</a>',
        ),
      ),
      '/product': respond.html(page('<p>product</p>')),
      // a link that looks harmless and leads to one that is not
      '/old': respond.redirect('/basket?action=empty'),
      '/basket': respond.html(page('<p>basket</p>')),
      '/start': respond.redirect('/home?action=clear'),
      '/home': respond.html(page('<a href="/product">product</a>')),
    },
  });
});
afterAll(() => site.close());
beforeEach(() => {
  site.requests.length = 0;
});

const requested = (): string[] => site.requests.map((q) => q.url);
const acting = (): string[] => requested().filter((url) => /add-to-cart|remove_item|action(=empty|=clear|%5B|\[)/i.test(url));
const project = (more: Record<string, unknown> = {}, specs: Record<string, string> = {}) =>
  tempProject({ 'smokejumper.config.yaml': configYaml({ baseURL: site.url, viewports: [1440], ...more }), ...specs });
const rootSpec = { 'smokejumper/specs/home.md': '---\nroute: /\npurpose: p\nstatus: approved\n---\n' };

describe('crawl', () => {
  it('requests no link with a listed parameter, in any case, nor the hop of a redirect to one, and says how many', async () => {
    const cwd = await project();
    const result = await runCli(['crawl', site.url], { cwd });
    expect(result.code).toBe(0);
    expect(acting()).toEqual([]);
    // positive control: the plain link, a harmless query and a harmless action are visited
    expect(requested()).toEqual(expect.arrayContaining(['/product', '/product?color=red', '/product?action=history', '/old']));
    expect((await latestRun(cwd)).report.run.excluded).toEqual({ patterns: [], paths: [], more: 0, byQuery: 4 });
    expect(result.stderr).toContain('excluded: 4 links left out by their query (crawl.excludeQuery)\n');
  });

  it('takes the list of the config in place of the default one', async () => {
    const cwd = await project({ crawl: { excludeQuery: ['color'] } });
    await runCli(['crawl', site.url], { cwd });
    expect(requested()).toContain('/product?add-to-cart=5');
    expect(requested()).not.toContain('/product?color=red');
    expect((await latestRun(cwd)).report.run.excluded).toMatchObject({ byQuery: 1 });
  });

  it.each([
    ['the start URL has a listed parameter', '/home?action=clear'],
    ['the start URL redirects to one', '/start'],
  ])('still visits the page when %s', async (_what, path) => {
    const cwd = await project();
    const result = await runCli(['crawl', `${site.url}${path}`], { cwd });
    expect(result.code).toBe(0);
    expect(requested()).toContain('/home?action=clear');
    expect((await latestRun(cwd)).report.pages.length).toBeGreaterThan(0);
  });
});

describe('plan', () => {
  it('follows no such link while it looks for pages', async () => {
    const cwd = await project();
    const result = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(result.code).toBe(0);
    // `/old` redirects in the browser, which `plan` does not probe hop by hop: only the links themselves are asserted
    expect(acting().filter((url) => url !== '/basket?action=empty')).toEqual([]);
    expect(requested()).toContain('/product');
  });
});

describe('run', () => {
  it('leaves those links out of the link check', async () => {
    const cwd = await project({}, rootSpec);
    const result = await runCli(['run', '--no-model'], { cwd });
    expect(result.code).toBe(0);
    expect(acting()).toEqual([]);
    expect(requested()).toContain('/product');
    expect((await latestRun(cwd)).report.run.excluded).toEqual({ patterns: [], paths: [], more: 0, byQuery: 4 });
  });

  it('requests them with an empty list (control) and then has no left-out block', async () => {
    const cwd = await project({ crawl: { excludeQuery: [] } }, rootSpec);
    await runCli(['run', '--no-model'], { cwd });
    expect(acting()).toEqual(expect.arrayContaining(['/product?add-to-cart=5', '/?Remove_Item=7', '/basket?action=empty']));
    expect((await latestRun(cwd)).report.run.excluded).toBeUndefined();
  });
});
