// A password in the base address is supported access, so a pass of such a run is not anonymous (D455). Only the page pass is
// a fake: it records what the run hands it.
import type { Browser } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { executeRun, silentLogger, type RunPlan } from '../src/index';
import { runPagePass, type PagePassInput } from '../src/page-pass';
import { isAnonymous } from '../src/page-pass-state';
import { freshRunDir, mkSpecIn } from './run-harness';

vi.mock('../src/page-pass', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/page-pass')>()), runPagePass: vi.fn() }));

/** Whether the passes of a run of one spec against `baseURL` count as anonymous. */
async function anonymousPasses(baseURL: string): Promise<boolean[]> {
  const inputs: PagePassInput[] = [];
  vi.mocked(runPagePass).mockImplementation(async (input) => {
    inputs.push(input);
    const page = { route: input.route, url: input.url, viewport: input.width, kind: 'page' as const, status: 200, durationMs: 0, metrics: {} };
    return { page, findings: [], links: [], warnings: [] };
  });
  const runDir = await freshRunDir();
  const spec = mkSpecIn(runDir, 'shop', 'route: /shop\npurpose: Shop.');
  const plan: RunPlan = {
    mode: 'run', baseURL, targets: [{ spec, url: '/shop', viewports: [1440], flowViewport: 1440 }],
    specs: [spec], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
  };
  await executeRun(plan, { checks: [], log: silentLogger, browser: {} as Browser });
  return inputs.map(isAnonymous);
}

describe('a page pass of a run', () => {
  it('is anonymous when the base address holds no password', async () => {
    expect(await anonymousPasses('http://app.test')).toEqual([true]);
  });

  it('is not anonymous when the base address holds one', async () => {
    expect(await anonymousPasses('http://ann:pw@app.test')).toEqual([false]);
  });
});
