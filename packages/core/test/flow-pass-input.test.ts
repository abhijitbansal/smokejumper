// What a run hands the flow pass of a spec. Only the passes are fakes: they record their input.
import type { Browser } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { executeRun, silentLogger } from '../src/index';
import { runFlowPass } from '../src/flow-pass';
import { runPagePass } from '../src/page-pass';
import { freshRunDir, mkSpecIn } from './run-harness';

vi.mock('../src/page-pass', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/page-pass')>()), runPagePass: vi.fn() }));
vi.mock('../src/flow-pass', () => ({ runFlowPass: vi.fn() }));

describe('the flow pass of a run', () => {
  it('is given the parameters that act, for the page it asks by hand', async () => {
    vi.mocked(runPagePass).mockImplementation(async (input) => ({
      page: { route: input.route, url: input.url, viewport: input.width, kind: 'page', status: 200, durationMs: 0, metrics: {} },
      findings: [],
      links: [],
      warnings: [],
    }));
    vi.mocked(runFlowPass).mockImplementation(async (input) => ({
      page: { route: '/act', url: `${input.baseURL}/act`, viewport: input.width, kind: 'flows', status: 200, durationMs: 0, metrics: {} },
      findings: [],
      flows: [],
      judgments: [],
      judgeInputs: [],
      warnings: [],
    }));
    const runDir = await freshRunDir();
    const spec = mkSpecIn(runDir, 'act', 'route: /act\npurpose: Act.\nflows:\n  - id: buy\n    steps:\n      - click Buy');

    await executeRun(
      {
        mode: 'run', baseURL: 'http://app.test', targets: [{ spec, url: '/act', viewports: [1440], flowViewport: 1440 }], specs: [spec],
        excludes: [], excludeQuery: ['action=delete'], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
      },
      { checks: [], log: silentLogger, browser: {} as Browser, flows: { run: vi.fn() } },
    );

    expect(vi.mocked(runFlowPass).mock.calls.map(([input]) => input.excludeQuery)).toEqual([['action=delete']]);
  });
});
