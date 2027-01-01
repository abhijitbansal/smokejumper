// What a crawl admits, loads and says, with the real link probes against a loopback server. Only the page pass is a fake: it
// answers as a pass would (status, links, a refused mark) without a browser. The pass itself is covered in the browser tests.
import { writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, silentLogger, type CheckPlugin, type RunDeps, type RunPlan } from '../src/index';
import { runPagePass, type PagePassInput, type PagePassResult } from '../src/page-pass';
import { mkSpecIn, freshRunDir } from './run-harness';

vi.mock('../src/page-pass', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/page-pass')>()), runPagePass: vi.fn() }));

/** What the fake page pass answers for one address, by its path, query and hash. */
interface Answer {
  longLinks?: true;
  /** links the pass probes itself, once every refused page of the test has been answered: a pass that is still open then */
  probes?: string[];
  /** checks that did not complete on the page */
  incomplete?: string[];
  links?: string[];
  refused?: number;
  findings?: PagePassResult['findings'];
  runFacts?: string[];
}

const html = (title: string, filler = '') => respond.html(`<!doctype html><title>${title}</title><h1>${title}</h1>${filler}`);

let server: TestServer;
let root: string;
let loaded: string[];
let answers: Record<string, Answer>;
/** how the server answers `/account`, as each test sets it */
let accountAnswer: (res: ServerResponse) => void;
/** what each pass that probes was told about the run, at the time it probed */
let toldStopped: Array<boolean | undefined>;

const addressOf = (url: string): string => url.slice(server.url.length);
const absolute = (path: string): string => `${server.url}${path}`;

/** Resolves once `count` refused pages have been answered and the run has counted them. */
let refusalsAnswered: (count: number) => Promise<void>;
let answered: () => void;

function refusalGate(): void {
  let returned = 0;
  const waiting: Array<{ count: number; open: () => void }> = [];
  refusalsAnswered = (count) => new Promise((open) => void waiting.push({ count, open }));
  answered = () => {
    returned++;
    // a macrotask later, so that the run has noted the pass that returned
    for (const gate of waiting) if (gate.count === returned) setImmediate(gate.open);
  };
}

async function fakePass(input: PagePassInput): Promise<PagePassResult> {
  const address = addressOf(input.url);
  loaded.push(address);
  const answer = answers[address] ?? {};
  const refused = answer.refused !== undefined;
  if (answer.probes) {
    await refusalsAnswered(Object.values(answers).filter((other) => other.refused !== undefined).length);
    toldStopped.push(input.perf?.stopped?.());
    for (const path of answer.probes) await input.links.check(absolute(path));
  }
  if (refused) queueMicrotask(answered);
  return {
    page: {
      route: input.route,
      url: input.url,
      viewport: input.width,
      kind: 'page',
      status: answer.refused ?? 200,
      durationMs: 0,
      metrics: {},
      ...(refused ? { incomplete: ['refused'] } : {}),
      ...(answer.incomplete?.length ? { incomplete: answer.incomplete } : {}),
    },
    findings: answer.findings ?? [],
    links: (answer.links ?? []).map((link) => (link.startsWith('http') ? link : absolute(link))),
    ...(refused ? { linksUnread: true as const } : {}),
    ...(answer.longLinks ? { longLinks: true as const } : {}),
    ...(answer.runFacts ? { runFacts: answer.runFacts } : {}),
    warnings: [],
  };
}

beforeEach(async () => {
  root = await freshRunDir();
  loaded = [];
  answers = {};
  toldStopped = [];
  refusalGate();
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
      '/about': html('About'),
      '/account': (_req, res) => accountAnswer(res),
      '/login': (_req, res) => accountAnswer(res),
      '/login/': (_req, res) => accountAnswer(res),
      '/signin': html('Sign in'),
      '/sso/terms': (_req, res) => void res.writeHead(200, { 'content-type': 'application/pdf' }).end('x'),
      '/signin/drop': (_req, res) => void res.destroy(),
      '/signin/loop': (_req, res) => void res.writeHead(302, { location: '/signin/loop' }).end(),
      '/help/drop': (_req, res) => void res.destroy(),
      '/docs/auth.pdf': (_req, res) => void res.writeHead(200, { 'content-type': 'application/pdf' }).end('x'),
      '/downloads/auth/sdk.zip': (_req, res) => void res.writeHead(200, { 'content-type': 'application/zip' }).end('x'),
      '/img/sso/diagram.svg': (_req, res) => void res.writeHead(200, { 'content-type': 'image/svg+xml' }).end('x'),
      '/robots.txt': (_req, res) => void res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nDisallow: /login\n'),
    },
  });
});
afterEach(async () => {
  await server.close();
});

const crawl = (over: Partial<RunPlan> = {}, limits: { maxPages?: number; excludes?: string[] } = {}, auth?: RunDeps['auth'], checks: CheckPlugin[] = []) =>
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
    { checks, log: silentLogger, browser: {} as Browser, ...(auth ? { auth } : {}) },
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

  it('visits one page for a route behind a hash with and without a trailing slash', async () => {
    answers['/'] = { links: ['/#/a', '/#/a/', '/#!/c/', '/#!/c'] };
    await crawl();
    expect(loaded.sort()).toEqual(['/', '/#!/c', '/#/a']);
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

describe('a crawl of a link that is redirected into a page behind a hash', () => {
  const doors = async (): Promise<void> => {
    await server.close();
    server = await startServer({
      routes: {
        '/': html('Home'),
        '/a': html('A'),
        '/out': respond.redirect('/#/logout'),
        '/out-bang': respond.redirect('/#!/logout'),
        '/act': respond.redirect('/#/cart?action=delete'),
        '/admin-door': respond.redirect('/#/admin/users'),
      },
    });
    answers['/'] = { links: ['/out', '/out-bang', '/act', '/admin-door', '/a'] };
  };

  it('opens none of them with credentials, and names each by its route behind the hash', async () => {
    await doors();
    const outcome = await crawl({ http: { headers: { 'x-bypass': '1' } }, excludeQuery: ['action=delete'] }, { excludes: ['/admin/**'] });
    expect(loaded.sort()).toEqual(['/', '/a']);
    expect([outcome.skippedPaths, outcome.excludedPaths, outcome.queryLinks]).toEqual([['/#!/logout', '/#/logout'], ['/#/admin/users'], 1]);
  });

  it('applies the exclude globs and the query rule to them without credentials too', async () => {
    await doors();
    answers['/'] = { links: ['/act', '/admin-door', '/a'] };
    const outcome = await crawl({ excludeQuery: ['action=delete'] }, { excludes: ['/admin/**'] });
    expect(loaded.sort()).toEqual(['/', '/a']);
    expect([outcome.excludedPaths, outcome.queryLinks]).toEqual([['/#/admin/users'], 1]);
  });

  it('keeps no page of a spec that signs in as requested when it is sent to a logout page or an acting query', async () => {
    await doors();
    answers['/'] = { links: ['/out', '/act', '/a'] };
    const state = join(root, 'state.json');
    await writeFile(state, JSON.stringify({ cookies: [], origins: [] }));
    const specs = [
      mkSpecIn(root, 'out', 'route: /out\nauth: user\npurpose: p\nstatus: approved'),
      mkSpecIn(root, 'act', 'route: /act\nauth: user\npurpose: p\nstatus: approved'),
    ];
    await crawl({ specs, excludeQuery: ['action=delete'] }, {}, { storageStatePath: async () => state });
    expect(loaded.sort()).toEqual(['/', '/a']);
  });

  // D438: the plain query of the start address and of where it redirects is never judged, and a query inside a hash only
  // in a run that carries credentials
  const signedIn = (over: Partial<RunPlan> & { crawlAuth?: string }, startURL: string) => {
    const state = join(root, 'state.json');
    const auth = over.specs === undefined && over.crawlAuth === undefined ? undefined : { storageStatePath: async () => state };
    const { crawlAuth, ...plan } = over;
    const from = { startURL, maxPages: 30, excludes: [], viewports: [1440], ...(crawlAuth === undefined ? {} : { auth: crawlAuth }) };
    return writeFile(state, JSON.stringify({ cookies: [], origins: [] })).then(() =>
      crawl({ ...plan, excludeQuery: ['action=delete', 'action=remove'], crawl: from }, {}, auth),
    );
  };
  const headers = { http: { headers: { 'x-bypass': '1' } } };

  it.each([
    ['to an address that acts by its query', {}, '/go', '/cart?action=delete', '/cart?action=delete'],
    ['to another parameter that acts, with credentials', headers, '/go?action=delete', '/cart?action=remove', '/cart?action=remove'],
    ['to a hash whose query acts, in a run without credentials', {}, '/go', '/#/cart?action=delete', '/#/cart?action=delete'],
  ])('follows the start address %s', async (_name, over, start, to, visited) => {
    await server.close();
    server = await startServer({ routes: { '/': html('Home'), '/go': respond.redirect(to), '/cart': html('Cart') } });
    await signedIn(over, `${server.url}${start}`);
    expect(loaded).toEqual([visited]);
  });

  it.each([
    ['http.headers', () => headers],
    ['the sign-in of the crawl', () => ({ crawlAuth: 'user' })],
    ['the sign-in of the start page', () => ({ specs: [mkSpecIn(root, 'go', 'route: /go\nauth: user\npurpose: p\nstatus: approved')] })],
    // the page pass signs in with the spec of where the redirect leads, and would load it with that session
    ['the sign-in of the page it leads to', () => ({ specs: [mkSpecIn(root, 'home', 'route: /#/cart\nauth: user\npurpose: p\nstatus: approved')] })],
  ])('does not follow the start address to a hash whose query acts, with %s', async (_name, over) => {
    await server.close();
    server = await startServer({ routes: { '/': html('Home'), '/go': respond.redirect('/#/cart?action=delete') } });
    await expect(signedIn(over(), `${server.url}/go`)).rejects.toThrow('which crawl.excludeQuery names, so no page would be visited');
    expect(loaded).toEqual([]);
  });

  it.each(['/?action=delete', '/?action=delete#/a'])('visits the start address the user typed, whatever its query: %s', async (start) => {
    await crawl({ excludeQuery: ['action=delete'], crawl: { startURL: `${server.url}${start}`, maxPages: 30, excludes: [], viewports: [1440] } });
    expect(loaded).toEqual([start]);
  });

  // http to https, `www.` and a trailing slash keep the query: the hop asks for nothing the user did not type
  it('follows the start address moved with the query the user typed inside the hash, with credentials', async () => {
    await server.close();
    server = await startServer({ routes: { '/go': respond.redirect('/cart#/cart?action=delete'), '/cart': html('Cart') } });
    await signedIn(headers, `${server.url}/go#/cart?action=delete`);
    expect(loaded).toEqual(['/cart#/cart?action=delete']);
  });

  it('does not follow a start address moved to another query inside the hash, with credentials', async () => {
    await server.close();
    server = await startServer({ routes: { '/go': respond.redirect('/cart#/x?action=remove'), '/cart': html('Cart') } });
    await expect(signedIn(headers, `${server.url}/go#/cart?action=delete`)).rejects.toThrow('which crawl.excludeQuery names');
    expect([loaded, asked()]).toEqual([[], ['/go']]);
  });

  // R5: a link and a start address are judged as a redirect is; a router may decode the hash twice
  it.each([
    ['with credentials, leaves it on the safety list', headers, ['/'], ['/#/account%252Flogout']],
    ['without credentials, visits it', {}, ['/', '/#/account%252Flogout'], []],
  ])('a link to a doubly encoded logout path behind a hash: %s', async (_name, over, visited, skipped) => {
    answers['/'] = { links: ['/#/account%252Flogout'] };
    const outcome = await crawl(over);
    expect(loaded.sort()).toEqual(visited);
    expect(outcome.skippedPaths ?? []).toEqual(skipped);
  });

  it('refuses a start address that is a doubly encoded logout path behind a hash, with credentials', async () => {
    await expect(signedIn(headers, `${server.url}/#/account%252Flogout`)).rejects.toThrow('is a logout or delete path, which a signed-in run never requests');
    expect(loaded).toEqual([]);
  });

  // the sign-in of the landing is not the probe's, so the landing is judged once more
  it('keeps a link off a doubly encoded logout path that a redirect leads to, for a page whose spec signs in', async () => {
    await server.close();
    server = await startServer({ routes: { '/': html('Home'), '/go': respond.redirect('/#/account%252Flogout') } });
    answers['/'] = { links: ['/go'] };
    await signedIn({ specs: [mkSpecIn(root, 'home', 'route: /#/account%252Flogout\nauth: user\npurpose: p\nstatus: approved')] }, `${server.url}/`);
    expect(loaded).toEqual(['/']);
  });

  it('gives the page pass the parameters that act, for the pages it asks by hand', async () => {
    await crawl({ excludeQuery: ['action=delete'] });
    expect(vi.mocked(runPagePass).mock.lastCall?.[0].excludeQuery).toEqual(['action=delete']);
  });
});

describe('a warning of a crawl that names a route behind a hash', () => {
  const token = '9f8e7d6c5b4a39281706';

  it('masks it in the sign-in warning', async () => {
    await server.close();
    server = await startServer({ routes: { '/': html('Home'), '/go': respond.redirect(`/login#/reset/${token}`), '/login': html('Sign in') } });
    answers['/'] = { links: ['/go'] };
    const outcome = await crawl();
    expect(outcome.warnings).toEqual(['/go was redirected to the login page (/login#/reset/REDACTED); the crawl checked the login page, not the page behind it']);
  });

  it('masks it, and names no hash of the other origin, in the warning of a link that leaves the origin', async () => {
    await server.close();
    server = await startServer({ routes: { '/': html('Home'), '/go': respond.redirect(`http://id.localhost:1/authorize/${token}#/step/${token}`) } });
    answers['/'] = { links: [`/go#/invite/${token}`] };
    const outcome = await crawl();
    expect(outcome.warnings).toEqual([`cross-origin redirect from ${server.url}/go#/invite/REDACTED to http://id.localhost:1/authorize/REDACTED; not visited`]);
  });
});

describe('the warning of a signed-in crawl whose links are all sent to another origin', () => {
  it('names no hash of that origin', async () => {
    await server.close();
    const away = respond.redirect('http://id.localhost:1/authorize#/step/two');
    server = await startServer({ routes: { '/': html('Home'), '/one': away, '/two': away } });
    answers['/'] = { links: ['/one', '/two'] };
    const state = join(root, 'state.json');
    await writeFile(state, JSON.stringify({ cookies: [], origins: [] }));
    const outcome = await crawl({ crawl: { startURL: `${server.url}/`, maxPages: 30, excludes: [], viewports: [1440], auth: 'user' } }, {}, { storageStatePath: async () => state });
    expect(outcome.warnings.at(-1)).toBe(
      'signed-in crawl: all 2 links it followed were sent to another origin, such as http://id.localhost:1/authorize, so no linked page was checked and the crawl is incomplete; the sign-in may be lost',
    );
  });
});

describe('a crawl of pages with links too long to follow', () => {
  it('says so once for the run', async () => {
    answers['/'] = { links: ['/a'], longLinks: true };
    answers['/a'] = { longLinks: true };
    const outcome = await crawl();
    expect(outcome.warnings).toEqual(['links of more than 8,000 characters were not followed']);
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
      'the site refused 3 of 4 page checks (403), which looks like protection against automated visits; those pages were not checked; after 3 refusals the crawl loaded no further page and probed no further link, so at least 2 more links were not checked',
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
    expect(outcome.warnings[0]).toContain('at least 1 more link was not checked');
  });

  it.each([
    [['/a', '/b', '/c'], false],
    [['/a', '/b'], true],
  ])('a pass still open when %j were refused probes on: %s', async (refused, probed) => {
    answers['/'] = { links: [...refused, '/p'] };
    for (const path of refused) answers[path] = { refused: 403 };
    answers['/p'] = { probes: ['/z'] };
    await crawl({ concurrency: 4 });
    expect(asked().includes('/z')).toBe(probed);
  });

  // a page that reads as fully checked would let a comparison call the broken links of an earlier run fixed (D451)
  it.each([
    ['a link the stop left unasked', ['/a', '/b', '/c'], ['/z'], [], ['broken-links']],
    ['and a check that already did not complete', ['/a', '/b', '/c'], ['/z'], ['console'], ['console', 'broken-links']],
    ['the link check named once when it had not completed', ['/a', '/b', '/c'], ['/z'], ['broken-links'], ['broken-links']],
    ['no link to ask after the stop', ['/a', '/b', '/c'], [], [], undefined],
    ['a link asked because the run had not stopped', ['/a', '/b'], ['/z'], [], undefined],
  ])('marks a pass that was still open: %s', async (_name, refused, probes, already, incomplete) => {
    answers['/'] = { links: [...refused, '/p'] };
    for (const path of refused) answers[path] = { refused: 403 };
    answers['/p'] = { probes, incomplete: already };
    const outcome = await crawl({ concurrency: 4 });
    expect(outcome.pages.find((page) => page.route === '/p')?.incomplete).toEqual(incomplete);
  });

  // the perf check asks this before it loads a slow page a second time
  it.each([
    [['/a', '/b', '/c'], true],
    [['/a', '/b'], false],
  ])('a pass still open when %j were refused is told that the run has stopped: %s', async (refused, stopped) => {
    answers['/'] = { links: [...refused, '/p'] };
    for (const path of refused) answers[path] = { refused: 403 };
    answers['/p'] = { probes: [] };
    await crawl({ concurrency: 4 });
    expect(toldStopped).toEqual([stopped]);
  });

  it('does not count a link it had asked before it stopped', async () => {
    answers['/'] = { links: ['/a', '/b', '/c', '/d', '/dead'] };
    answers['/a'] = { links: ['/dead', '/z'] };
    for (const path of ['/b', '/c', '/d']) answers[path] = { refused: 403 };
    const outcome = await crawl();
    expect(outcome.warnings[0]).toContain('at least 1 more link was not checked');
  });

  it('does not count another spelling or language of a loaded page as a page it left unchecked', async () => {
    answers['/'] = { links: ['/a', '/b', '/c', '/d', '/e#/f'] };
    answers['/a'] = { links: ['/a.html', '/a?hl=de', '/z', '/z.html', '/e#/f/'] };
    for (const path of ['/b', '/c', '/d']) answers[path] = { refused: 403 };
    const outcome = await crawl();
    expect(loaded).toEqual(['/', '/a', '/b', '/c', '/d']);
    // `/e#/f`, admitted and not loaded, and `/z`
    expect(outcome.warnings[0]).toContain('at least 2 more links were not checked');
  });

  it('counts each size of a page at two widths, and goes on to no further size once three loads were refused', async () => {
    answers['/'] = { links: ['/a', '/b', '/c'] };
    for (const path of ['/a', '/b', '/c']) answers[path] = { refused: 403 };
    const outcome = await crawl({ crawl: { startURL: `${server.url}/`, maxPages: 30, excludes: [], viewports: [375, 1440] } });
    expect(loaded).toEqual(['/', '/', '/a', '/a', '/b']);
    expect(outcome.warnings).toEqual([
      'the site refused 3 of 5 page checks (403), which looks like protection against automated visits; those pages were not checked; after 3 refusals the crawl loaded no further page and probed no further link, so at least 1 more link was not checked',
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

  const brokenLink = (path: string): PagePassResult['findings'] => [
    {
      checkId: 'broken-links',
      target: `link:${path}`,
      severity: 'medium',
      gating: true,
      message: `Link to ${path} returns 403`,
      details: { url: `${server.url}${path}`, status: 403 },
      route: '/',
      url: `${server.url}/`,
      viewport: 1440,
      evidence: {},
    },
  ];
  const gates = async () => (await crawl()).findings.map((finding) => finding.gating);

  it('does not gate a link that answered 403 when its own page was refused, whichever page was loaded first', async () => {
    answers['/'] = { links: ['/a'], findings: brokenLink('/a') };
    answers['/a'] = { refused: 403 };
    expect(await gates()).toEqual([false]);
  });

  it('gates a link that answered 403 when another page was refused and the crawl did not stop', async () => {
    answers['/'] = { links: ['/a'], findings: brokenLink('/gone') };
    answers['/a'] = { refused: 403 };
    expect(await gates()).toEqual([true]);
  });

  it('gates no link that answered 403 once three page loads were refused', async () => {
    answers['/'] = { links: ['/a', '/b', '/c'], findings: brokenLink('/gone') };
    for (const path of ['/a', '/b', '/c']) answers[path] = { refused: 403 };
    expect(await gates()).toEqual([false]);
  });

  it('gates the same link in a run that was not refused', async () => {
    answers['/'] = { findings: brokenLink('/gone') };
    expect(await gates()).toEqual([true]);
  });
});

describe('a rule that every page of a crawl has to clear', () => {
  const rule: CheckPlugin = {
    id: 'security',
    listener: false,
    runRules: [{ rule: 'missing-headers', clear: 'clear', why: 'nothing to protect' }],
    create: () => ({ async setup() {}, async collect() {}, evaluate: async () => [] }),
  };
  const finding = { checkId: 'security', severity: 'low', gating: false, target: 'missing-headers', message: 'no header', details: { ruleId: 'missing-headers' }, route: '/', url: '/', viewport: 1440, evidence: {} } as const;
  const answersWith =
    (status: number, type = 'text/html') =>
    (res: ServerResponse) =>
      void res.writeHead(status, { 'content-type': type }).end('x');
  const sendsTo =
    (location: string) =>
    (res: ServerResponse) =>
      void res.writeHead(302, { location }).end();
  /** Another origin of this machine; the probe stops before it, so nothing listens there. */
  const ELSEWHERE = 'http://127.0.0.1:1';

  interface Crawled {
    maxPages?: number;
    excludes?: string[];
    plan?: Partial<RunPlan>;
  }

  /** A crawl of `/`, which links to `/about` and to each of `links`; every page that is loaded is clear. */
  async function crawledTo(links: string[], answer: (res: ServerResponse) => void, { plan = {}, ...limits }: Crawled = {}) {
    accountAnswer = answer;
    answers['/'] = { links: ['/about', ...links], findings: [finding], runFacts: ['clear'] };
    for (const path of ['/about', ...links]) answers[path] = { runFacts: ['clear'] };
    const outcome = await crawl(plan, limits, undefined, [rule]);
    return [outcome.findings.filter((f) => f.target === 'missing-headers').length, outcome.looked?.rulesOff];
  }

  const crawled = (account: (res: ServerResponse) => void, limits: Crawled = {}) => crawledTo(['/account'], account, limits);

  it.each<[string, (res: ServerResponse) => void]>([
    ['refuses with 401', answersWith(401)],
    ['refuses with 403', answersWith(403)],
    ['fails with 500', answersWith(500)],
    ['fails with 503', answersWith(503)],
    ['leaves for the authorisation page of another origin', sendsTo(`${ELSEWHERE}/authorize`)],
    ['leaves for a login path of another origin', sendsTo(`${ELSEWHERE}/login`)],
    ['leaves with an OAuth request', sendsTo(`${ELSEWHERE}/start?client_id=abc&state=1`)],
    ['leaves with a SAML request', sendsTo(`${ELSEWHERE}/idp?SAMLRequest=abc`)],
    // the address of a sign-in as the site's own origin would read it
    ['leaves for a single sign-on of another origin', sendsTo(`${ELSEWHERE}/sso/start`)],
    ['leaves for an OAuth path of another origin', sendsTo(`${ELSEWHERE}/oauth2/start`)],
    ['leaves for a registration of another origin', sendsTo(`${ELSEWHERE}/register`)],
    ['leaves for a sign-in of another origin further down', sendsTo(`${ELSEWHERE}/signin/v2/identifier`)],
    ['leaves for a sign-in behind a hash of another origin', sendsTo(`${ELSEWHERE}/#/login`)],
  ])('keeps its findings when a link %s: what is behind it is not known', async (_name, account) => {
    expect(await crawled(account)).toEqual([1, []]);
  });

  // the run knows the address of a sign-in and has not read what stands there
  it.each<[string, (res: ServerResponse) => void, Crawled]>([
    ['is past the page limit', answersWith(200), { maxPages: 2 }],
    ['is excluded', answersWith(200), { excludes: ['/login'] }],
    ['is answered with no type', (res) => void res.writeHead(200).end('x'), {}],
    ['answers 400', answersWith(400), {}],
    ['answers 429', answersWith(429), {}],
    // only an answer that succeeded is a file
    ['answers 400 with JSON', answersWith(400, 'application/json'), {}],
    ['answers 429 with JSON', answersWith(429, 'application/json'), {}],
    ['cannot be reached', (res) => void res.destroy(), {}],
    ['leaves for another origin, whatever the path there', sendsTo(`${ELSEWHERE}/u/identifier`), {}],
    ['is redirected to an excluded path', sendsTo('/d'), { excludes: ['/d'] }],
  ])('keeps its findings when a link to /login %s', async (_name, answer, limits) => {
    expect(await crawledTo(['/login'], answer, limits)).toEqual([1, []]);
  });

  // the address a link is redirected to is one the run knows of too
  it.each<[string, (res: ServerResponse) => void, Crawled]>([
    ['past the page limit', sendsTo('/signin'), { maxPages: 2 }],
    ['that is excluded', sendsTo('/signin'), { excludes: ['/signin'] }],
    ['that gives no answer', sendsTo('/signin/drop'), {}],
    ['that redirects for ever', sendsTo('/signin/loop'), {}],
  ])('keeps its findings when a link is redirected to a sign-in %s', async (_name, account, limits) => {
    expect(await crawled(account, limits)).toEqual([1, []]);
  });

  // a file is no page where a visitor signs in, whatever its path says
  it.each<[string, string[], (res: ServerResponse) => void]>([
    ['a link to /login leads to a file', ['/login'], answersWith(200, 'application/pdf')],
    ['a link is redirected to a file under a sign-in word', ['/account'], sendsTo('/sso/terms')],
    ['a page links to files under such words', ['/docs/auth.pdf', '/downloads/auth/sdk.zip', '/img/sso/diagram.svg'], answersWith(200)],
    ['a link is redirected to a page that is no sign-in and gives no answer', ['/account'], sendsTo('/help/drop')],
  ])('leaves them out when %s', async (_name, links, account) => {
    expect(await crawledTo(links, account)).toEqual([0, ['missing-headers']]);
  });

  it('keeps its findings when the page of a spec, kept as requested, is redirected to a sign-in past the page limit', async () => {
    const specs = [mkSpecIn(root, 'account', 'route: /account\npurpose: p\nstatus: approved')];
    expect(await crawled(sendsTo('/signin'), { maxPages: 2, plan: { specs } })).toEqual([1, []]);
  });

  it.each<[string, (res: ServerResponse) => void, Crawled]>([
    ['to a sign-in that is read', sendsTo('/signin'), {}],
    ['to a sign-in that is not there', sendsTo('/auth/gone'), {}],
    ['past the page limit to another page', sendsTo('/d'), { maxPages: 2 }],
  ])('leaves them out when a link is redirected %s', async (_name, account, limits) => {
    answers['/signin'] = { runFacts: ['clear'] };
    expect(await crawled(account, limits)).toEqual([0, ['missing-headers']]);
  });

  it('keeps its findings when a link to a sign-in is left out for a query that acts', async () => {
    expect(await crawledTo(['/login?action=delete'], answersWith(200), { plan: { excludeQuery: ['action=delete'] } })).toEqual([1, []]);
  });

  it('keeps its findings when robots.txt leaves out a link to a sign-in', async () => {
    const obeying = { startURL: `${server.url}/`, maxPages: 30, excludes: [], viewports: [1440], obeyRobots: true };
    expect(await crawledTo(['/login'], answersWith(200), { plan: { crawl: obeying } })).toEqual([1, []]);
    expect(loaded.sort()).toEqual(['/', '/about']);
  });

  it.each<[string, string[], (res: ServerResponse) => void, Crawled]>([
    ['a link to /login is not there', ['/login'], answersWith(404), {}],
    ['a link to /login is gone', ['/login'], answersWith(410), {}],
    ['a link to /login is read', ['/login'], answersWith(200), {}],
    // one page spelled twice is read once, at the limit too
    ['the second spelling of a sign-in that was read meets the page limit', ['/login', '/login/'], answersWith(200), { maxPages: 3 }],
    // a link to another site is no link of the crawl
    ['a page links to the sign-in of another site', ['http://127.0.0.1:1/login'], answersWith(200), {}],
  ])('leaves them out when %s', async (_name, links, answer, limits) => {
    expect(await crawledTo(links, answer, limits)).toEqual([0, ['missing-headers']]);
  });

  it.each<[string, (res: ServerResponse) => void]>([
    ['is not there', answersWith(404)],
    ['is gone', answersWith(410)],
    ['is a file', answersWith(200, 'application/pdf')],
    ['leaves for a page of another site', sendsTo(`${ELSEWHERE}/blog`)],
    ['is a page that is read', answersWith(200)],
  ])('leaves them out when a link %s', async (_name, account) => {
    expect(await crawled(account)).toEqual([0, ['missing-headers']]);
  });

  it('leaves them out when the page limit ends the crawl before a link', async () => {
    expect(await crawled(answersWith(200), { maxPages: 2 })).toEqual([0, ['missing-headers']]);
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

  it('does not visit the address without the parameter when it is found after a variant of it was taken', async () => {
    answers['/'] = { links: ['/p?hl=de', '/q'] };
    answers['/q'] = { links: ['/p'] };
    const outcome = await crawl();
    expect(loaded.sort()).toEqual(['/', '/p?hl=de', '/q']);
    expect(outcome.warnings).toEqual(['1 link that differs only in its language parameter (hl, lang, locale or language) was not visited']);
  });

  // a spec was written for its address, in that language: another language of the page does not stand in for it
  const claiming = (frontmatter: string): Partial<RunPlan> => ({ specs: [mkSpecIn(root, 'p', `${frontmatter}\npurpose: p\nstatus: approved`)] });

  it.each([
    ['its plain address, found after a variant of it', 'route: /p', ['/p?hl=de', '/q'], '/p', ['/', '/p', '/p?hl=de', '/q']],
    ['its plain address, reached by a later redirect', 'route: /p', ['/p?hl=de', '/q'], '/go', ['/', '/p', '/p?hl=de', '/q']],
    ['a plain address that its pattern claims', 'route: /[page]\nurl: /q', ['/p?hl=de', '/q'], '/p', ['/', '/p', '/p?hl=de', '/q']],
    ['its address with a language, found after the plain one', 'route: /p\nurl: /p?hl=fr', ['/p', '/p?hl=fr'], undefined, ['/', '/p', '/p?hl=fr']],
    ['its address with a language, found after another language', 'route: /p\nurl: /p?hl=fr', ['/p?hl=de', '/p?hl=fr'], undefined, ['/', '/p?hl=de', '/p?hl=fr']],
  ])('visits the address a spec claims: %s', async (_name, frontmatter, links, later, visited) => {
    await server.close();
    server = await startServer({ routes: { '/': html('Home'), '/p': html('P'), '/q': html('Q'), '/go': respond.redirect('/p') } });
    answers['/'] = { links };
    if (later !== undefined) answers['/q'] = { links: [later] };
    const outcome = await crawl(claiming(frontmatter));
    expect(loaded.sort()).toEqual(visited);
    expect(outcome.warnings).toEqual([]);
  });

  // a crawl can move to another scheme or `www.`, while the base address stays where it was
  it('visits the address of a spec with a language on the origin the crawl moved to', async () => {
    answers['/'] = { links: ['/p?hl=de', '/p?hl=fr'] };
    await crawl({ ...claiming('route: /p\nurl: /p?hl=fr'), baseURL: 'http://127.0.0.1:1' });
    expect(loaded.sort()).toEqual(['/', '/p?hl=de', '/p?hl=fr']);
  });

  it('still takes one language of a page a spec claims, when the address is not the one of the spec', async () => {
    answers['/'] = { links: ['/p?hl=de', '/p?hl=fr'] };
    const outcome = await crawl(claiming('route: /p'));
    expect(loaded.sort()).toEqual(['/', '/p?hl=de']);
    expect(outcome.warnings).toEqual(['1 link that differs only in its language parameter (hl, lang, locale or language) was not visited']);
  });

  it('takes the next language variant when the first one is a broken link', async () => {
    await server.close();
    server = await startServer({ routes: { '/': html('Home'), '/p': (req, res) => (req.url === '/p?hl=aa' ? respond.status(404) : html('P'))(req, res) } });
    answers['/'] = { links: ['/p?hl=aa', '/p?hl=de'] };
    await crawl();
    expect(loaded.sort()).toEqual(['/', '/p?hl=de']);
  });
});

describe('a crawl whose sign-in GitHub withheld (0.10.0)', () => {
  const account = (rest = '') => mkSpecIn(root, 'account', `route: /account\npurpose: p\nstatus: approved${rest}`);
  const withheld = (start: string, crawl: boolean, specs: ReturnType<typeof account>[] = [], all = specs): RunPlan['crawl'] => ({ startURL: absolute(start), maxPages: 30, excludes: [], viewports: [1440], withheld: { crawl, specs, all } });
  const toSignIn = (res: ServerResponse) => void res.writeHead(302, { location: '/signin' }).end();

  it('loads the login page that its start is sent to, not the start, which would gate', async () => {
    accountAnswer = toSignIn;
    await crawl({ crawl: withheld('/account', true) });
    expect(loaded).toEqual(['/signin']);
  });

  it('does the same for a start that only its spec signs in for', async () => {
    accountAnswer = toSignIn;
    await crawl({ crawl: withheld('/account', false, [account('\nauth: user')]) });
    expect(loaded).toEqual(['/signin']);
  });

  it('does not keep the page of a spec that relied on the sign-in of the crawl', async () => {
    accountAnswer = toSignIn;
    answers['/'] = { links: ['/account'] };
    await crawl({ crawl: withheld('/', true), specs: [account()] });
    expect(loaded.sort()).toEqual(['/', '/signin']);
  });

  it('keeps a page that needs no withheld sign-in, so that it gates when it is sent to the login page (control)', async () => {
    accountAnswer = toSignIn;
    answers['/'] = { links: ['/account', '/about'] };
    const about = mkSpecIn(root, 'about', 'route: /about\npurpose: p\nauth: user\nstatus: approved');
    await crawl({ crawl: withheld('/', false, [about]), specs: [account()] });
    expect(loaded.sort()).toEqual(['/', '/account']);
  });

  it.each([
    ['visits a page that an earlier pattern of a public spec covers', true],
    ['leaves it when the pattern of the withheld spec comes first', false],
  ])('%s', async (_what, isPublicFirst) => {
    answers['/'] = { links: ['/about'] };
    const open = mkSpecIn(root, 'open', 'route: /[page]\nurl: /about\npurpose: p\nstatus: approved');
    const rest = mkSpecIn(root, 'rest', 'route: /[...rest]\nurl: /x/y\npurpose: p\nauth: user\nstatus: approved');
    await crawl({ crawl: withheld('/', false, [rest], isPublicFirst ? [open, rest] : [rest, open]), specs: [open] });
    expect(loaded.sort()).toEqual(isPublicFirst ? ['/', '/about'] : ['/']);
  });

  it('asks the server for no page of a withheld spec, also when another link leads to it', async () => {
    answers['/'] = { links: ['/a', '/about', '/account'] };
    accountAnswer = (res) => void res.writeHead(302, { location: '/about' }).end();
    const about = mkSpecIn(root, 'about', 'route: /about\npurpose: p\nauth: user\nstatus: approved');
    await crawl({ crawl: withheld('/', false, [about]) });
    expect(loaded.sort()).toEqual(['/', '/a']);
  });
});
