/** `CheckPlugin.afterRun`: the work of a check once the last page is done, and what `run.looked` says after it (D600). */
import { describe, expect, it } from 'vitest';
import { lookedAfter, runAfterChecks, type AfterRunResult, type CheckPlugin, type PlacedFinding } from '../src/index';

const input = { pages: [{ facts: ['a'] }], excludes: [], deadline: 0 };
const looked = { checks: ['console', 'outside-links'], rulesOff: [] };
const finding: PlacedFinding = { checkId: 'outside-links', severity: 'medium', gating: false, message: 'm', target: 't', route: '/', url: 'http://app.test/', viewport: 375, evidence: {} };
const plugin = (id: string, afterRun?: () => Promise<AfterRunResult>): CheckPlugin => ({ id, ...(afterRun ? { afterRun } : {}) }) as unknown as CheckPlugin;
const after = (result: Partial<AfterRunResult>) => runAfterChecks([plugin('console'), plugin('outside-links', async () => ({ findings: [], warnings: [], ...result }))], input);

describe('runAfterChecks', () => {
  it('collects the findings and warnings of every check that has something to do', async () => {
    const out = await after({ findings: [finding], warnings: ['w'] });

    expect(out.findings).toEqual([finding]);
    expect(out.warnings).toEqual(['w']);
    expect(lookedAfter(looked, out)).toEqual(looked);
  });

  it('takes a check that did not look out of the checks of the run', async () => {
    const out = await after({ off: true, warnings: ['outside-links was off'] });

    expect(lookedAfter(looked, out)).toEqual({ checks: ['console'], rulesOff: [] });
  });

  it('names what was not checked, at most 500 of it', async () => {
    const all = Array.from({ length: 502 }, (_, i) => `https://example.org/${String(i).padStart(3, '0')}`);

    const few = lookedAfter(looked, await after({ unchecked: ['https://example.org/a'] }));
    const many = lookedAfter(looked, await after({ unchecked: all }));

    expect(few).toEqual({ ...looked, unchecked: ['https://example.org/a'] });
    expect(many).toEqual({ ...looked, unchecked: all.slice(0, 500), uncheckedMore: 2 });
  });

  it('does nothing for a run that broke off, and does not count those checks as looked', async () => {
    let asked = 0;
    const checks = [plugin('console'), plugin('outside-links', async () => ((asked += 1), { findings: [finding], warnings: [] }))];

    const out = await runAfterChecks(checks, null);

    expect(asked).toBe(0);
    expect(lookedAfter(looked, out)).toEqual({ checks: ['console'], rulesOff: [] });
  });

  it('says that a check failed and does not count it as looked, without ending the run', async () => {
    const out = await runAfterChecks([plugin('outside-links', async () => Promise.reject(new Error('boom\nat somewhere')))], input);

    expect(out.findings).toEqual([]);
    expect(out.warnings).toEqual(['outside-links failed once the pages were done: boom']);
    expect(lookedAfter(looked, out).checks).toEqual(['console']);
  });
});
