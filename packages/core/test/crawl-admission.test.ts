// What a crawl admits, loads and says, with the real link probes against a loopback server. Only the page pass is a fake: it
// answers as a pass would (status, links, a refused mark) without a browser. The pass itself is covered in the browser tests.
import type { Browser } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, silentLogger, type RunPlan } from '../src/index';
import { runPagePass, type PagePassInput, type PagePassResult } from '../src/page-pass';
import { mkSpecIn, freshRunDir } from './run-harness';

vi.mock('../src/page-pass', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/page-pass')>()), runPagePass: vi.fn() }));

/** What the fake page pass answers for one address, by its path, query and hash. */
interface Answer {
  links?: string[];
  refused?: number;
  findings?: PagePassResult['findings'];
}

const html = (title: string, filler = '') => respond.html(`<!doctype html><title>${title}</title><h1>${title}</h1>${filler}`);

let server: TestServer;
let root: string;
let loaded: string[];
let answers: Record<string, Answer>;

const addressOf = (url: string): string => url.slice(server.url.length);
const absolute = (path: string): string => `${server.url}${path}`;

function fakePass(input: PagePassInput): Promise<PagePassResult> {
  const address = addressOf(input.url);
  loaded.push(address);
  const answer = answers[address] ?? {};
  const refused = answer.refused !== undefined;
  return Promise.resolve({
    page: {
      route: input.route,
      url: input.url,
      viewport: input.width,
      kind: 'page',
      status: answer.refused ?? 200,
      durationMs: 0,
      metrics: {},
      ...(refused ? { incomplete: ['refused'] } : {}),
    },
    findings: answer.findings ?? [],
    links: (answer.links ?? []).map(absolute),
    ...(refused ? { linksUnread: true as const } : {}),
    warnings: [],
  });
}

beforeEach(async () => {
  root = await freshRunDir();
  loaded = [];
  answers = {};
  vi.mocked(runPagePass).mockImplementation(fakePass);
  server = await startServer({
    routes: {
      '/': html('Home'),
      '/a': html('A'),
      '/b': html('B'),
      '/c': html('C'),
      '/d': html('D'),
      '/e': html('E'),
      '/z': html('Z'),
      '/p': html('P'),
      '/q': html('Q'),
      '/x': html('X'),
      '/x/': html('X'),
      '/x.html': html('X'),
      '/x/index.html': html('X'),
      '/y': html('Y'),
      '/y.html': html('Another page'),
    },
  });
});
afterEach(async () => {
  await server.close();
});

const crawl = (over: Partial<RunPlan> = {}, limits: { maxPages?: number; excludes?: string[] } = {}) =>
  executeRun(
    {
      mode: 'crawl',
      baseURL: server.url,
      targets: [],
      specs: [],
      excludes: [],
      concurrency: 1,
      devServer: false,
      runDir: root,
      deadline: Date.now() + 120_000,
      crawl: { startURL: `${server.url}/`, maxPages: limits.maxPages ?? 30, excludes: limits.excludes ?? [], viewports: [1440] },
      ...over,
    },
    { checks: [], log: silentLogger, browser: {} as Browser },
  );

const routes = (outcome: Awaited<ReturnType<typeof crawl>>): string[] => outcome.pages.map((page) => page.route).sort();
const asked = (): string[] => [...new Set(server.requests.map((request) => request.url))].sort();

describe('a crawl of pages behind a hash', () => {
  it('visits each one as a page of its own and asks the server only for the document', async () => {
    answers['/'] = { links: ['/#/a', '/#/b?x=1', '/#!/c'] };
    const outcome = await crawl();
    expect([loaded.sort(), routes(outcome), asked()]).toEqual([['/', '/#!/c', '/#/a', '/#/b?x=1'], ['/', '/#!/c', '/#/a', '/#/b'], ['/']]);
    expect(outcome.warnings).toEqual([]);
  });

  it('does not give them to the spec of the document', async () => {
    answers['/'] = { links: ['/#/a'] };
    const home = mkSpecIn(root, 'home', 'route: /\npurpose: p\nstatus: approved');
    const outcome = await crawl({ specs: [home] });
    expect(outcome.pages.map((page) => [page.route, page.specId ?? null])).toEqual([
      ['/', 'home'],
      ['/#/a', null],
    ]);
  });

  it('gives one to the spec whose route names its hash', async () => {
    answers['/'] = { links: ['/#/a?tab=1'] };
    const behind = mkSpecIn(root, 'behind', 'route: /#/a\npurpose: p\nstatus: approved');
    const outcome = await crawl({ specs: [behind] });
    expect(outcome.pages.map((page) => [page.route, page.specId ?? null])).toEqual([
      ['/', null],
      ['/#/a', 'behind'],
    ]);
  });

  it('never opens a logout path behind a hash with credentials, and names it', async () => {
    answers['/'] = { links: ['/#/logout', '/#/account/delete', '/#/a'] };
    const outcome = await crawl({ http: { headers: { 'x-bypass': '1' } } });
    expect(loaded.sort()).toEqual(['/', '/#/a']);
    expect(outcome.skippedPaths).toEqual(['/#/account/delete', '/#/logout']);
  });

  it('applies the exclude globs to the path behind the hash', async () => {
    answers['/'] = { links: ['/#/admin/users', '/#/a'] };
    const outcome = await crawl({}, { excludes: ['/admin/**'] });
    expect(loaded.sort()).toEqual(['/', '/#/a']);
    expect(outcome.excludedPaths).toEqual(['/#/admin/users']);
  });

  it('does not follow one whose query acts', async () => {
    answers['/'] = { links: ['/#/cart?action=delete', '/#/a'] };
    const outcome = await crawl({ excludeQuery: ['action=delete'] });
    expect([loaded.sort(), outcome.queryLinks]).toEqual([['/', '/#/a'], 1]);
  });

  it('keeps the hash page across a redirect of the document', async () => {
    await server.close();
    server = await startServer({ routes: { '/': html('Home'), '/old': respond.redirect('/a'), '/a': html('A') } });
    answers['/'] = { links: ['/old#/x'] };
    await crawl();
    expect(loaded.sort()).toEqual(['/', '/a#/x']);
  });
});

describe('a crawl that the site refuses', () => {
  const refusedAll = (): void => {
    answers['/'] = { links: ['/a', '/b', '/c', '/d', '/e'] };
    for (const path of ['/a', '/b', '/c', '/d', '/e']) answers[path] = { refused: 403 };
  };

  it('loads no further page after three refusals, and says so once', async () => {
    refusedAll();
    const outcome = await crawl();
    expect(loaded).toEqual(['/', '/a', '/b', '/c']);
    expect(outcome.warnings).toEqual([
      'the site refused 3 of 4 page checks (403), which looks like protection against automated visits; those pages were not checked; after 3 refusals the crawl loaded no further page and probed no further link, so at least 2 more pages were not checked',
    ]);
    expect(outcome.pages.map((page) => [page.route, page.incomplete ?? []])).toEqual([
      ['/', []],
      ['/a', ['refused']],
      ['/b', ['refused']],
      ['/c', ['refused']],
    ]);
  });

  it('probes no further link after three refusals', async () => {
    answers['/'] = { links: ['/a', '/b', '/c', '/d'] };
    answers['/a'] = { links: ['/z'] };
    for (const path of ['/b', '/c', '/d']) answers[path] = { refused: 429 };
    const outcome = await crawl();
    expect(asked()).not.toContain('/z');
    expect(outcome.warnings[0]).toContain('at least 1 more page was not checked');
  });

  it('does not count another spelling or language of a loaded page as a page it left unchecked', async () => {
    answers['/'] = { links: ['/a', '/b', '/c', '/d'] };
    answers['/a'] = { links: ['/a.html', '/a?hl=de', '/z', '/z.html'] };
    for (const path of ['/b', '/c', '/d']) answers[path] = { refused: 403 };
    const outcome = await crawl();
    expect(loaded).toEqual(['/', '/a', '/b', '/c', '/d']);
    expect(outcome.warnings[0]).toContain('at least 1 more page was not checked');
  });

  it('counts each size of a page at two widths, and goes on to no further size once three loads were refused', async () => {
    answers['/'] = { links: ['/a', '/b', '/c'] };
    for (const path of ['/a', '/b', '/c']) answers[path] = { refused: 403 };
    const outcome = await crawl({ crawl: { startURL: `${server.url}/`, maxPages: 30, excludes: [], viewports: [375, 1440] } });
    expect(loaded).toEqual(['/', '/', '/a', '/a', '/b']);
    expect(outcome.warnings).toEqual([
      'the site refused 3 of 5 page checks (403), which looks like protection against automated visits; those pages were not checked; after 3 refusals the crawl loaded no further page and probed no further link, so at least 1 more page was not checked',
    ]);
  });

  it('counts two refusals and goes on', async () => {
    answers['/'] = { links: ['/a', '/b', '/c'] };
    answers['/a'] = { refused: 403 };
    answers['/b'] = { refused: 403 };
    const outcome = await crawl();
    expect(loaded).toEqual(['/', '/a', '/b', '/c']);
    expect(outcome.warnings).toEqual(['the site refused 2 of 4 page checks (403), which looks like protection against automated visits; those pages were not checked']);
  });

  it('keeps only the refused mark on a refused start page', async () => {
    answers['/'] = { refused: 403 };
    const outcome = await crawl();
    expect(outcome.pages.map((page) => page.incomplete)).toEqual([['refused']]);
    expect(outcome.warnings).toEqual(['the site refused 1 of 1 page checks (403), which looks like protection against automated visits; those pages were not checked']);
  });

  const brokenLink = (status: number): PagePassResult['findings'] => [
    {
      checkId: 'broken-links',
      target: 'link:/gone',
      severity: 'medium',
      gating: true,
      message: `Link to /gone returns ${status}`,
      details: { url: 'http://127.0.0.1/gone', status },
      route: '/',
      url: 'http://127.0.0.1/',
      viewport: 1440,
      evidence: {},
    },
  ];

  it('does not gate a link that answered 403 in a run that was refused, whichever page was loaded first', async () => {
    answers['/'] = { links: ['/a'], findings: brokenLink(403) };
    answers['/a'] = { refused: 403 };
    const outcome = await crawl();
    expect(outcome.findings.map((finding) => finding.gating)).toEqual([false]);
  });

  it('gates the same link in a run that was not refused', async () => {
    answers['/'] = { findings: brokenLink(403) };
    const outcome = await crawl();
    expect(outcome.findings.map((finding) => finding.gating)).toEqual([true]);
  });
});

describe('a crawl of addresses that are one page', () => {
  it('visits /x, /x/, /x.html and /x/index.html once when they answer alike', async () => {
    answers['/'] = { links: ['/x', '/x/', '/x.html', '/x/index.html'] };
    await crawl();
    expect(loaded.sort()).toEqual(['/', '/x']);
  });

  it('visits both when /y and /y.html answer differently', async () => {
    answers['/'] = { links: ['/y', '/y.html'] };
    await crawl();
    expect(loaded.sort()).toEqual(['/', '/y', '/y.html']);
  });

  it('never asks for a spelling that nothing links to', async () => {
    answers['/'] = { links: ['/x'] };
    await crawl();
    expect(asked()).toEqual(['/', '/x']);
  });

  it('counts the spellings of one page once beyond the page limit', async () => {
    answers['/'] = { links: ['/a', '/x', '/x.html'] };
    const outcome = await crawl({}, { maxPages: 2 });
    expect(outcome.crawl?.moreFound).toBe(1);
  });

  it('visits the first of the language variants, and none when the address without the parameter is visited', async () => {
    answers['/'] = { links: ['/p?hl=de', '/p?hl=fr', '/q?lang=en', '/q'] };
    const outcome = await crawl();
    expect(loaded.sort()).toEqual(['/', '/p?hl=de', '/q']);
    expect(asked()).not.toContain('/p?hl=fr');
    expect(outcome.warnings).toEqual(['2 links that differ only in their language parameter (hl, lang, locale or language) were not visited']);
  });

  it('takes the next language variant when the first one is a broken link', async () => {
    await server.close();
    server = await startServer({ routes: { '/': html('Home'), '/p': (req, res) => (req.url === '/p?hl=aa' ? respond.status(404) : html('P'))(req, res) } });
    answers['/'] = { links: ['/p?hl=aa', '/p?hl=de'] };
    await crawl();
    expect(loaded.sort()).toEqual(['/', '/p?hl=de']);
  });
});
