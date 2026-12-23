// A rule that is left out only when every page of the run reports itself clear of it, judged once the last page is done.
// What was not read keeps the findings. Only the passes, and the question whether a page redirects, are fakes.
import type { Browser } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { executeRun, RunInterruptedError, silentLogger, type CheckPlugin, type RunOutcome } from '../src/index';
import { redirectIntoLeftOut } from '../src/left-out';
import { runPagePass } from '../src/page-pass';
import { freshRunDir, mkSpecIn } from './run-harness';

vi.mock('../src/page-pass', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/page-pass')>()), runPagePass: vi.fn() }));
vi.mock('../src/left-out', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/left-out')>()), redirectIntoLeftOut: vi.fn() }));

const WHY = 'security: no header was judged';
const CLEAR = 'nothing-to-protect';
const headers = (switchedOff: string[] = []): CheckPlugin => ({
  id: 'security',
  listener: false,
  rulesOff: () => switchedOff,
  runRules: [{ rule: 'missing-headers', clear: CLEAR, why: WHY }],
  create: () => ({ async setup() {}, async collect() {}, evaluate: async () => [] }),
});

interface Fake {
  facts?: string[];
  unreachable?: true;
  /** The `pages[].capped` of the page. */
  capped?: string[];
  movedTo?: string;
  /** The pass of this page throws, which ends the run. */
  crashes?: true;
  /** The time of the run is over once this page is done. */
  runsOut?: true;
  /** The target redirects to a path the config leaves out, so it is never loaded. */
  leftOut?: true;
  /** The rules of the findings the page pass gives; a page that did not load gives its `page` finding. */
  rules?: string[];
}

/** A page that was read and showed nothing. */
const clear: Fake = { facts: [CLEAR] };

/** A run of one spec a route, in the order given, whose page passes are fakes. */
async function run(pages: Record<string, Fake>, check = headers()) {
  vi.mocked(redirectIntoLeftOut)
    .mockReset()
    .mockImplementation(async (url) => (pages[new URL(url).pathname]?.leftOut ? 'http://app.test/gone' : undefined));
  vi.mocked(runPagePass).mockReset().mockImplementation(async (input) => {
    const { facts, unreachable, capped, movedTo, crashes, runsOut, rules = ['missing-headers', 'cookie-flags'] } = pages[input.route] as Fake;
    if (crashes) throw new Error('the browser is gone');
    if (runsOut) vi.setSystemTime(Date.now() + 120_000);
    const where = { route: input.route, url: input.url, viewport: input.width, evidence: {} };
    const findings: RunOutcome['findings'] = unreachable
      ? [{ ...where, checkId: 'page', severity: 'high', gating: true, target: 'unreachable', message: 'Page did not load' }]
      : rules.map((ruleId) => ({ ...where, checkId: 'security' as const, severity: 'low' as const, gating: false, target: ruleId, message: ruleId, details: { ruleId } }));
    const page = { route: input.route, url: input.url, viewport: input.width, kind: 'page' as const, status: unreachable ? null : 200, durationMs: 0, metrics: {}, ...(capped ? { capped } : {}) };
    return { page, findings, links: [], warnings: [], ...(facts ? { runFacts: facts } : {}), ...(movedTo ? { movedTo } : {}) };
  });
  const runDir = await freshRunDir();
  const specs = Object.keys(pages).map((route, i) => mkSpecIn(runDir, `s${i}`, `route: ${route}\npurpose: p`));
  return executeRun(
    { mode: 'run', baseURL: 'http://app.test', targets: specs.map((spec) => ({ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null })), specs, excludes: [], leftOut: ['/gone'], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000 },
    { checks: [check], log: silentLogger, browser: {} as Browser },
  );
}

const headerFindings = (outcome: RunOutcome) => outcome.findings.filter((f) => f.target === 'missing-headers').map((f) => f.route).sort();
const found = (outcome: RunOutcome) => outcome.findings.map((f) => `${f.route} ${f.target}`).sort();
const said = (outcome: RunOutcome) => [outcome.looked?.rulesOff, outcome.warnings];

afterEach(() => void vi.useRealTimers());

describe('a rule that every page of the run has to clear', () => {
  it('is left out of a run whose pages all clear it: the run did not look, and says why once', async () => {
    const outcome = await run({ '/a': clear, '/b': clear });
    expect(found(outcome)).toEqual(['/a cookie-flags', '/b cookie-flags']);
    expect(said(outcome)).toEqual([['missing-headers'], [WHY]]);
  });

  it('keeps the findings of every page when the page that does not clear it comes last', async () => {
    const outcome = await run({ '/a': clear, '/b': clear, '/login': {} });
    expect(headerFindings(outcome)).toEqual(['/a', '/b', '/login']);
    expect(said(outcome)).toEqual([[], []]);
  });

  it.each<[string, Fake, string[]]>([
    ['did not load', { unreachable: true }, []],
    ['was cut off for the check', { facts: [CLEAR], capped: ['security'] }, []],
    ['moved to an excluded path', { movedTo: '/gone', facts: [CLEAR] }, ['/b@1440: the page moves to the excluded path /gone; not checked']],
    ['was never loaded, as it redirects to an excluded path', { leftOut: true }, ['route /b redirects to the excluded path http://app.test/gone; not checked']],
  ])('keeps them when a page %s', async (_name, page, warnings) => {
    const outcome = await run({ '/a': clear, '/b': page });
    expect(headerFindings(outcome)).toContain('/a');
    expect(said(outcome)).toEqual([[], warnings]);
  });

  it('keeps them when a page was not reached in time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const outcome = await run({ '/a': { ...clear, runsOut: true }, '/b': clear });
    expect(outcome.pages.map((p) => p.skipped)).toEqual([undefined, 'time']);
    expect(headerFindings(outcome)).toEqual(['/a']);
    expect(said(outcome)).toEqual([[], []]);
  });

  it('keeps them in the outcome of a run that broke off', async () => {
    const error: unknown = await run({ '/a': clear, '/b': { crashes: true } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RunInterruptedError);
    const { partial } = error as RunInterruptedError;
    expect(headerFindings(partial)).toEqual(['/a']);
    expect(said(partial)).toEqual([[], []]);
  });

  it('is not held back by a page that was cut off for another check', async () => {
    const outcome = await run({ '/a': { ...clear, capped: ['console'] } });
    expect(said(outcome)).toEqual([['missing-headers'], [WHY]]);
  });

  it('is said to have looked when there was nothing of it to leave out, so a fixed header reads as fixed', async () => {
    const outcome = await run({ '/a': { ...clear, rules: ['cookie-flags'] } });
    expect(said(outcome)).toEqual([[], []]);
  });

  it('adds nothing for a rule that the config switched off', async () => {
    const outcome = await run({ '/a': { ...clear, rules: [] } }, headers(['missing-headers']));
    expect(said(outcome)).toEqual([['missing-headers'], []]);
  });
});
