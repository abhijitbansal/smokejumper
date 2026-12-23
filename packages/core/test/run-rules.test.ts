// Rules that mean something only when some page of the run showed a fact are judged once the last page is done. Only the
// passes are fakes.
import type { Browser } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { executeRun, silentLogger, type CheckPlugin, type RunOutcome } from '../src/index';
import { runPagePass } from '../src/page-pass';
import { freshRunDir, mkSpecIn } from './run-harness';

vi.mock('../src/page-pass', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/page-pass')>()), runPagePass: vi.fn() }));

const WHY = 'security: no header was judged';
const FACT = 'something-to-protect';
const headers = (switchedOff: string[] = []): CheckPlugin => ({
  id: 'security',
  listener: false,
  rulesOff: () => switchedOff,
  runRules: [{ rule: 'missing-headers', needs: FACT, why: WHY }],
  create: () => ({ async setup() {}, async collect() {}, evaluate: async () => [] }),
});

interface Fake {
  facts?: string[];
  unreachable?: true;
  /** The rules of the findings the page pass gives; a page that did not load gives its `page` finding. */
  rules?: string[];
}

/** A run of one spec a route, in the order given, whose page passes are fakes. */
async function run(pages: Record<string, Fake>, check = headers()) {
  vi.mocked(runPagePass).mockReset().mockImplementation(async (input) => {
    const { facts, unreachable, rules = ['missing-headers', 'cookie-flags'] } = pages[input.route] as Fake;
    const where = { route: input.route, url: input.url, viewport: input.width, evidence: {} };
    const findings: RunOutcome['findings'] = unreachable
      ? [{ ...where, checkId: 'page', severity: 'high', gating: true, target: 'unreachable', message: 'Page did not load' }]
      : rules.map((ruleId) => ({ ...where, checkId: 'security' as const, severity: 'low' as const, gating: false, target: ruleId, message: ruleId, details: { ruleId } }));
    const page = { route: input.route, url: input.url, viewport: input.width, kind: 'page' as const, status: unreachable ? null : 200, durationMs: 0, metrics: {} };
    return { page, findings, links: [], warnings: [], ...(facts ? { runFacts: facts } : {}) };
  });
  const runDir = await freshRunDir();
  const specs = Object.keys(pages).map((route, i) => mkSpecIn(runDir, `s${i}`, `route: ${route}\npurpose: p`));
  return executeRun(
    { mode: 'run', baseURL: 'http://app.test', targets: specs.map((spec) => ({ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null })), specs, excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000 },
    { checks: [check], log: silentLogger, browser: {} as Browser },
  );
}

const found = (outcome: RunOutcome) => outcome.findings.map((f) => `${f.route} ${f.target}`).sort();
const said = (outcome: RunOutcome) => [outcome.looked?.rulesOff, outcome.warnings];

describe('a rule that needs a fact of the run', () => {
  it('is left out of a run whose pages show none: the run did not look, and says why once', async () => {
    const outcome = await run({ '/a': {}, '/b': {} });
    expect(found(outcome)).toEqual(['/a cookie-flags', '/b cookie-flags']);
    expect(said(outcome)).toEqual([['missing-headers'], [WHY]]);
  });

  it('keeps the findings of every page when the page that shows it comes last', async () => {
    const outcome = await run({ '/a': {}, '/b': {}, '/login': { facts: [FACT] } });
    expect(found(outcome).filter((f) => f.endsWith('missing-headers'))).toEqual(['/a missing-headers', '/b missing-headers', '/login missing-headers']);
    expect(said(outcome)).toEqual([[], []]);
  });

  it('is left out when the page that would have shown it could not be loaded', async () => {
    const outcome = await run({ '/a': {}, '/login': { unreachable: true } });
    expect(found(outcome)).toEqual(['/a cookie-flags', '/login unreachable']);
    expect(said(outcome)).toEqual([['missing-headers'], [WHY]]);
  });

  it('is said to have looked when there was nothing of it to leave out, so a fixed header reads as fixed', async () => {
    const outcome = await run({ '/a': { rules: ['cookie-flags'] } });
    expect(said(outcome)).toEqual([[], []]);
  });

  it('adds nothing for a rule that the config switched off', async () => {
    const outcome = await run({ '/a': { rules: [] } }, headers(['missing-headers']));
    expect(said(outcome)).toEqual([['missing-headers'], []]);
  });
});
