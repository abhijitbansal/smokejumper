// A run in which the site refused a page gets no Lighthouse: each Lighthouse run loads a page of that site again (D451).
import type { PageResult, RunOutcome } from '@smokejumper/core';
import { silentLogger } from '@smokejumper/core';
import { describe, expect, it, vi } from 'vitest';
import { addLighthouse } from '../src/commands/shared';

const entry = (path: string, over: Partial<PageResult> = {}): PageResult => ({
  route: path,
  url: `http://127.0.0.1:1${path}`,
  viewport: 375,
  kind: 'page',
  status: 200,
  durationMs: 1,
  metrics: {},
  requestLog: `requests/${path.slice(1)}@375.json`,
  ...over,
});
const { requestLog: _none, ...refused } = entry('/b', { status: 403, incomplete: ['refused'] });

/** `addLighthouse` after a run that gave these pages; the Lighthouse run itself is a spy that measures nothing. */
async function after(pages: PageResult[]) {
  const run = vi.fn(async () => Promise.reject(new Error('not measured')));
  const outcome = await addLighthouse({
    args: { config: { lighthouse: { formFactor: 'mobile' } }, specs: [] } as never,
    run,
    blockedByHttp: false,
    cdpPort: 9,
    runDir: '/nonexistent',
    deadline: Date.now() + 60_000,
    log: silentLogger,
    outcome: { pages, warnings: ['before'] } as unknown as RunOutcome,
  });
  return { run, warnings: outcome.warnings };
}

describe('Lighthouse after a run that the site refused', () => {
  it('loads no page again, and says why in one warning', async () => {
    const { run, warnings } = await after([entry('/a'), refused]);
    expect(run).not.toHaveBeenCalled();
    expect(warnings).toEqual(['before', 'lighthouse: skipped: the site refused pages of this run, and a Lighthouse run would load its pages again']);
  });

  it('measures the pages of a run that was not refused', async () => {
    const { run } = await after([entry('/a')]);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
