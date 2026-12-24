// A password in an address of the run is access (D455): a 403 is a fault and not a refusal, and the run keeps to the rules
// of one that carries credentials. `crawl` cuts its base address to the origin, so there only the start URL holds the
// password. Only the page pass is a fake: it records what the run hands it.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, silentLogger, type RunPlan } from '../src/index';
import { runPagePass, type PagePassInput } from '../src/page-pass';
import { isAnonymous } from '../src/page-pass-state';
import { isRefusal } from '../src/refusal';
import { freshRunDir, mkSpecIn } from './run-harness';

vi.mock('../src/page-pass', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/page-pass')>()), runPagePass: vi.fn() }));

let site: TestServer;
let inputs: PagePassInput[];

beforeAll(async () => {
  site = await startServer({
    routes: {
      '/': respond.html('<!doctype html><title>Home</title>'),
      '/a': respond.html('<!doctype html><title>A</title>'),
      '/go': respond.redirect('/account/delete'),
      '/account/delete': respond.html('<!doctype html><title>Gone</title>'),
    },
  });
});
afterAll(async () => {
  await site.close();
});
beforeEach(() => {
  site.requests.length = 0;
  inputs = [];
  vi.mocked(runPagePass).mockImplementation(async (input) => {
    inputs.push(input);
    const page = { route: input.route, url: input.url, viewport: input.width, kind: 'page' as const, status: 200, durationMs: 0, metrics: {} };
    // the links of a page hold no password, so of the pages of a crawl only its start has one in its own address
    const links = new URL(input.url).pathname === '/' ? [`${site.url}/a`, `${site.url}/go`] : [];
    return { page, findings: [], links, warnings: [] };
  });
});

const withPassword = (address: string): string => address.replace('//', '//ann:pw@');
const plan = async (over: Partial<RunPlan>): Promise<RunPlan> => ({
  mode: 'run', baseURL: site.url, targets: [], specs: [], excludes: [], concurrency: 1, devServer: false,
  runDir: await freshRunDir(), deadline: Date.now() + 60_000, ...over,
});
const run = async (over: Partial<RunPlan>) => executeRun(await plan(over), { checks: [], log: silentLogger, browser: {} as Browser });

/** A crawl as the CLI plans it: the base address is the origin, the start URL is what was typed. */
const crawlFrom = (startURL: string) => run({ mode: 'crawl', crawl: { startURL, maxPages: 10, excludes: [], viewports: [1440] } });

async function specRun(baseURL: string) {
  const spec = mkSpecIn(await freshRunDir(), 'shop', 'route: /shop\npurpose: Shop.');
  return run({ baseURL, targets: [{ spec, url: '/shop', viewports: [1440], flowViewport: null }], specs: [spec] });
}

describe('a crawl whose start URL holds a password', () => {
  const passes = () => inputs.map((input) => [new URL(input.url).pathname, isRefusal(input, 403), isAnonymous(input), input.guardDestructive]);

  it('takes a 403 on any of its pages as a fault, and keeps the sign-out guard on each', async () => {
    await crawlFrom(withPassword(`${site.url}/`));
    expect(passes()).toEqual([
      ['/', false, false, true],
      ['/a', false, false, true],
    ]);
  });

  it('never follows a redirect of a link into a delete path', async () => {
    const outcome = await crawlFrom(withPassword(`${site.url}/`));
    expect([site.requests.filter((r) => r.url === '/account/delete'), outcome.skippedPaths]).toEqual([[], ['/account/delete']]);
  });

  // no page has been loaded yet, so only the run's own word says that this crawl carries a credential
  it('never follows one from the start URL itself', async () => {
    await expect(crawlFrom(withPassword(`${site.url}/go`))).rejects.toThrow('cannot crawl');
    expect(site.requests.filter((r) => r.url === '/account/delete')).toEqual([]);
  });

  it('is what an open crawl is not: there the 403 is a refusal and the redirect is followed', async () => {
    await crawlFrom(`${site.url}/`);
    expect(passes().map((pass) => [pass[1], pass[3]])).toEqual([[true, undefined], [true, undefined], [true, undefined]]);
    expect(site.requests.some((r) => r.url === '/account/delete')).toBe(true);
  });
});

describe('a run of specs whose base address holds a password', () => {
  it('keeps the sign-out guard on', async () => {
    await specRun(withPassword(site.url));
    expect(inputs.map((input) => input.guardDestructive)).toEqual([true]);
  });

  it('has no guard without one', async () => {
    await specRun(site.url);
    expect(inputs.map((input) => input.guardDestructive)).toEqual([undefined]);
  });
});
