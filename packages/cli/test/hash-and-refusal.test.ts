// What the CLI does with a page behind a hash (D452) and with a run that the site refused (D451). No browser: the visit of
// `plan` is a fake that answers with the links of a page.
import { REFUSED, type Report } from '@smokejumper/core';
import { parseSpec, type ResolvedConfig, type Spec } from '@smokejumper/spec';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { pathOf, withoutQueries } from '../src/compare/record';
import { visit, type Crawled } from '../src/commands/page-data';
import { requestCovered, routeCovered, visitPages, visitRoutes, type PlanSetup } from '../src/commands/plan-pages';
import { exclusionOf, leaveOutSpecs, leftOutRoute } from '../src/exclude';
import { incompleteReasons } from '../src/incomplete';
import { passId } from '../src/analyze/stats';

const specOf = (id: string, route: string): Spec => parseSpec(`---\nroute: ${route}\npurpose: p\nstatus: approved\n---\n`, `/specs/${id}.md`, '/specs').spec;

/** The part of a config that `plan` and `exclude` read. */
const configWith = (exclude: string[] = []): ResolvedConfig => ({ baseURL: BASE, exclude, crawl: { exclude: [], excludeQuery: [], maxPages: 25 } }) as unknown as ResolvedConfig;

vi.mock('../src/commands/page-data', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/commands/page-data')>()), visit: vi.fn() }));

const BASE = 'http://127.0.0.1:4000';

const reportWith = (incomplete: string[], warnings: string[]): Report =>
  ({ pages: [{ route: '/a', url: `${BASE}/a`, incomplete }], findings: [], warnings, summary: { budgetExhausted: false } }) as unknown as Report;

describe('why a run that the site refused is incomplete', () => {
  const sentence = 'the site refused 1 of 1 page checks (403), which looks like protection against automated visits; those pages were not checked';

  it('gives the reason in the words of the run', () => {
    expect(incompleteReasons(reportWith([REFUSED], ['another warning', sentence]))).toEqual([sentence]);
  });

  it('gives a reason even when the warning is not in the report', () => {
    expect(incompleteReasons(reportWith([REFUSED], []))).toEqual(['the site refused page checks; those pages were not checked']);
  });
});

describe('the identity of a hash page across runs', () => {
  it('keeps the hash of a hash page and drops any other', () => {
    expect([pathOf(`${BASE}/x?a=1#/b?c=2`, '/x'), pathOf(`${BASE}/x?a=1#top`, '/x')]).toEqual(['/x?a=1#/b?c=2', '/x?a=1']);
  });

  it('tells two hash pages of one spec apart', () => {
    const id = (url: string): string => passId({ route: '/#/b', url, viewport: 375 });
    expect(id(`${BASE}/#/b?x=1`)).not.toBe(id(`${BASE}/#/b?x=2`));
  });

  it('drops the queries of a path, before and behind the hash', () => {
    expect([withoutQueries('/p?a=1'), withoutQueries('/p?a=1#/b?c=2'), withoutQueries('/#/b')]).toEqual(['/p', '/p#/b', '/#/b']);
  });
});

describe('exclude and a spec of a hash page', () => {
  const admin = specOf('admin', '/#/admin/users');
  const home = specOf('home', '/');
  const exclusion = () => exclusionOf(configWith(['/admin/**']), undefined)!;

  it('leaves out the spec whose path behind the hash a glob names', () => {
    const { specs, exclusion: told } = leaveOutSpecs([admin, home], exclusion(), BASE);
    expect([specs.map((s) => s.id), told.paths]).toEqual([['home'], ['/#/admin/users']]);
  });

  it('keeps the entries of a hash page that a redirect led out of the run', () => {
    const left = leftOutRoute(exclusion(), [{ spec: specOf('b', '/checkout'), url: `${BASE}/#/b` }], ['/#/b'], BASE);
    expect([left('/checkout'), left('/')]).toEqual([true, false]);
  });
});

describe('plan and the pages behind a hash', () => {
  const crawled = (path: string, links: string[]): Crawled => ({ url: `${BASE}${path}`, pathname: path, title: path, snapshot: '', links: links.map((l) => `${BASE}${l}`) }) as unknown as Crawled;
  const setup = (specs = [specOf('home', '/')]): PlanSetup => ({ config: configWith(), baseURL: BASE, specsDir: '/nowhere', specs });
  const errors: string[] = [];
  const io = { err: (text: string) => void errors.push(text), out: () => undefined } as unknown as Parameters<typeof visitPages>[0];
  const browser = {} as Parameters<typeof visitPages>[1];

  beforeEach(() => {
    errors.length = 0;
    vi.mocked(visit).mockReset();
  });

  it('crawls no hash page and says how many it left out, each once', async () => {
    vi.mocked(visit).mockImplementation((_browser, url) => Promise.resolve(crawled(new URL(url).pathname, new URL(url).pathname === '/' ? ['/a', '/#/b', '/#/b', '/#/c?x=1', '/#top'] : ['/#/b', '/a#/d'])));
    const pages = await visitPages(io, browser, setup(), undefined, { all: true }, false);
    expect('error' in pages ? pages : pages.map((p) => p.pathname)).toEqual(['/', '/a']);
    expect(errors).toEqual(['warning: 3 pages behind "#/" or "#!/" were left out: plan does not draft pages behind a hash yet\n']);
  });

  it('refuses a hash page that is asked for by name, and visits nothing', async () => {
    const result = await visitRoutes(io, browser, setup(), [{ target: '/#/b' }], false, 1);
    expect([result, vi.mocked(visit).mock.calls.length]).toEqual([{ error: 'cannot plan /#/b: plan does not draft pages behind "#/" or "#!/" yet' }, 0]);
  });

  it('does not count the spec of the document as the spec of a hash page', () => {
    expect([requestCovered(setup(), { target: '/#/b' }), requestCovered(setup([specOf('b', '/#/b')]), { target: '/#/b' }), routeCovered([specOf('b', '/#/b')], BASE, '/')]).toEqual([false, true, false]);
  });
});
