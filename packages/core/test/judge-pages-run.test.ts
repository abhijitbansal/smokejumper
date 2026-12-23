// Which specs of a run get a judge input made from their page passes (D474). Only the passes are fakes.
import type { Browser } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { executeRun, silentLogger, type JudgeInput, type RunDeps } from '../src/index';
import { runFlowPass, type FlowPassInput } from '../src/flow-pass';
import { runPagePass } from '../src/page-pass';
import { freshRunDir, mkSpecIn } from './run-harness';

vi.mock('../src/page-pass', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/page-pass')>()), runPagePass: vi.fn() }));
vi.mock('../src/flow-pass', () => ({ runFlowPass: vi.fn() }));

const INVARIANTS = 'invariants:\n  - Totals add up';
const FLOWS = 'flows:\n  - id: buy\n    steps:\n      - click Buy';
const judge = { judge: vi.fn() };

/** A run of one spec whose passes are fakes; `saved` false leaves the page passes without a saved page text. */
async function run(yaml: string, deps: Partial<RunDeps>, fake: { saved?: boolean; judgeReason?: JudgeInput['reason'] } = {}) {
  const { saved = true, judgeReason } = fake;
  vi.mocked(runPagePass).mockReset().mockImplementation(async (input) => ({
    page: {
      route: input.route, url: input.url, viewport: input.width, specId: 'act', kind: 'page', status: 200, durationMs: 0, metrics: {},
      screenshot: `screenshots/act@${input.width}.png`, ...(saved ? { snapshot: `snapshots/act@${input.width}.yml` } : {}),
    },
    findings: [], links: [], warnings: [],
  }));
  const given: FlowPassInput[] = [];
  vi.mocked(runFlowPass).mockReset().mockImplementation(async (input) => {
    given.push(input);
    return {
      page: { route: '/act', url: 'http://app.test/act', viewport: input.width, kind: 'flows', status: 200, durationMs: 0, metrics: {} },
      findings: [], flows: [], judgments: [], judgeInputs: [], warnings: [], ...(judgeReason === undefined ? {} : { judgeReason }),
    };
  });
  const runDir = await freshRunDir();
  const spec = mkSpecIn(runDir, 'act', `route: /act\npurpose: Act.\n${yaml}`);
  const outcome = await executeRun(
    { mode: 'run', baseURL: 'http://app.test', targets: [{ spec, url: '/act', viewports: [375, 1440], flowViewport: null }], specs: [spec], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000 },
    { checks: [], log: silentLogger, browser: {} as Browser, flows: { run: vi.fn() }, ...deps },
  );
  return { outcome, given };
}

const made = (inputs: JudgeInput[]) => inputs.map((i) => [i.specId, i.viewport, i.screenshot, i.narrow?.screenshot, i.reason, i.firstVisit]);
const FIRST_VISIT = (reason: string) => [['act', 1440, 'screenshots/act@1440.png', 'screenshots/act@375.png', reason, true]];

describe('the judge inputs of a run', () => {
  it('are the first visit of a spec with journeys when there is no judge, and the flow pass saves none', async () => {
    const { outcome, given } = await run(`${FLOWS}\n${INVARIANTS}`, { captureJudgeInputs: true });
    expect(made(outcome.judgeInputs)).toEqual(FIRST_VISIT('no model'));
    expect(given.map((input) => input.judgeFromPages)).toEqual([true]);
  });

  it('are the first visit too when the judge of the run made no verdict, with its reason', async () => {
    const { outcome } = await run(`${FLOWS}\n${INVARIANTS}`, { captureJudgeInputs: true, judge }, { judgeReason: 'call failed' });
    expect(made(outcome.judgeInputs)).toEqual(FIRST_VISIT('call failed'));
  });

  it('are none when the judge of the run judged', async () => {
    const { outcome } = await run(`${FLOWS}\n${INVARIANTS}`, { captureJudgeInputs: true, judge });
    expect(outcome.judgeInputs).toEqual([]);
  });

  it('are none, for a spec with no journeys too, when a judge exists and when capture is off', async () => {
    expect((await run(INVARIANTS, { captureJudgeInputs: true, judge })).outcome.judgeInputs).toEqual([]);
    expect((await run(`${FLOWS}\n${INVARIANTS}`, {})).outcome.judgeInputs).toEqual([]);
  });

  it('say so when the page of a spec with journeys was not saved', async () => {
    const { outcome } = await run(`${FLOWS}\n${INVARIANTS}`, { captureJudgeInputs: true }, { saved: false });
    expect(outcome.judgeInputs).toEqual([]);
    expect(outcome.warnings).toEqual(['judge input not saved for act: the page pass at 1440 px saved no picture or no text of its page']);
  });
});
