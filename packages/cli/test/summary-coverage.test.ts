/** What a run writes to `summary.md` about the comparison its page opens on (D419). */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ComparedRun, CoverageDiff, ReportExtras } from '@smokejumper/report';
import { makeTempDir } from '../../../test/helpers/tmp';
import { writeReportFiles } from '../src/commands/shared';
import { reportOn } from './compare-world';
import { DEFAULT_FOLDER } from './specs-folder-default';

const none = { rows: [], total: 0 };

/** A comparison that left `count` routes out; the data is the CLI's, so a fixture stands in. */
function compared(ref: string, count: number): ComparedRun {
  const coverage: CoverageDiff = {
    changes: [{ effect: 'less', kind: 'route', subject: '', count, names: [], cause: 'exclude' }],
    totals: { less: 1, softer: 0, narrowed: 0, more: 0, stricter: 0, neutral: 0 }, comparable: true, specsRecorded: { then: true, now: true },
    specs: [], specsTotal: 0, softened: none, ignoredNow: none,
  };
  return {
    ref, startedAt: '2026-12-01T10:00:00.000Z', command: 'run', baseURL: 'http://localhost:3000', toolVersion: '0.1.0', verdict: 'PASS', how: 'group',
    fresh: none, fixed: none, nowGating: none, still: 0, nowIgnored: 0, unseen: 0, notCompared: 0,
    notChecked: { problems: 0, pages: 0, widths: 0, checks: 0, flows: 0, rules: 0, cut: 0 }, slower: none, faster: none, transferCompared: true,
    config: null, coverage, notes: [],
  };
}

async function summaryOf(extras: ReportExtras | undefined): Promise<string> {
  const dir = await makeTempDir('sj-summary-coverage-');
  await writeReportFiles(dir, reportOn({ day: 9, over: { drafts: [], newRoutes: [] } }), {}, DEFAULT_FOLDER, extras);
  return readFile(join(dir, 'summary.md'), 'utf8');
}

const extrasOf = (selected: string | null): ReportExtras => ({ compare: { runs: [compared('newest', 2), compared('chosen', 7)], selected, history: [], historyCut: false, trends: [], trendsTotal: 0 } });

describe('writeReportFiles: what summary.md says the run checked less', () => {
  it('writes the headline of the comparison the page opens on', async () => {
    // the report holds gating findings, so the sentence says nothing of a pass
    expect(await summaryOf(extrasOf('chosen'))).toContain('**This run checked less than the earlier run.** 7 routes were left out by exclude.');
    expect(await summaryOf(extrasOf(null))).toContain('2 routes were left out by exclude.');
  });

  it('writes nothing of an earlier run when there is no comparison', async () => {
    expect(await summaryOf(undefined)).not.toContain('than the earlier run');
  });
});
