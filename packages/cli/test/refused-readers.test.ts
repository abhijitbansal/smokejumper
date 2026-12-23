// The commands that read a finished report, with a page the site refused (D451) in it: it was loaded and not checked, so none
// of them may read it as checked, fixed or clean. The page is the entry core writes: status 403, `incomplete: ['refused']`.
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { coverageHeadline } from '@smokejumper/report';
import { readRunPages } from '../src/analyze/read-run';
import { buildReviewPack } from '../src/commands/review-pack';
import { notCheckedOf } from '../src/compare/notes';
import { recordOf } from '../src/compare/record';
import { compareRuns } from '../src/compare/rule';
import { styleFor } from '../src/ui/style';
import { renderSummaryBox } from '../src/ui/summary-box';
import type { BuiltPage } from './compare-built';
import { coverage, lines, reportOf } from './compare-coverage-run';
import { NOW, THEN } from './compare-built';
import { richReport } from './report-fixture';
import { RUN_DIR, pg, reportOf as packReportOf } from './review-pack-shared';

/** The built report with the passes at `route@width` refused, as a run that the site refused writes it. */
function refusing(report: Report, ...passes: string[]): Report {
  const pages = report.pages.map((p): PageResult => (passes.includes(`${p.route}@${p.viewport}`) ? { ...p, status: 403, incomplete: ['refused'] } : p));
  return { ...report, pages };
}

const PAGES: BuiltPage[] = [{ route: '/a', w: 375 }, { route: '/b', w: 375, raws: [{ target: 'boom' }] }, { route: '/b', w: 1440 }];
const then = reportOf(THEN, PAGES);
const nowWithout = (...passes: string[]): Report => refusing(reportOf(NOW, PAGES.map((p) => ({ route: p.route, w: p.w })), { exitCode: 3 }), ...passes);

describe('compare with a refused page', () => {
  it('a route refused at every width is checked less, because the site refused it', () => {
    expect(lines(coverage(then, nowWithout('/b@375', '/b@1440')))).toContain('less route 1 /b refused');
    // an incomplete run has no headline, so the sentence is read from a run that also failed
    const failed = { ...nowWithout('/b@375', '/b@1440') };
    failed.summary = { ...failed.summary, exitCode: 1 };
    expect(coverageHeadline(coverage(then, failed), 'FAIL', 'FAIL')?.text).toContain('1 route was left out because the site refused it');
  });

  it('a width refused on a route checked at another is a screen size less, and no route less', () => {
    const told = lines(coverage(then, nowWithout('/b@1440')));
    expect(told).toContain('less size 1 1440 px');
    expect(told.filter((l) => l.includes(' route '))).toEqual([]);
  });

  it('a refused page counts as not loaded, which only the mark tells: the status alone keeps its problem from fixed', () => {
    const marked = nowWithout('/b@375', '/b@1440');
    const unmarked: Report = { ...marked, pages: marked.pages.map(({ incomplete: _mark, ...page }) => page) };
    const told = (report: Report): [fixed: number, problems: number, pages: number] => {
      const [a, b] = [recordOf(then), recordOf(report)];
      const compared = compareRuns(a, b);
      const { problems, pages } = notCheckedOf(a, b, compared);
      return [compared.fixed.length, problems, pages];
    };
    expect([told(marked), told(unmarked)]).toEqual([[0, 1, 1], [0, 1, 0]]);
  });
});

describe('the closing box', () => {
  it('lists no refused page among the slowest', () => {
    const pass = (route: string, durationMs: number, over: Partial<PageResult> = {}): PageResult => ({ route, url: `http://localhost:3100${route}`, viewport: 375, kind: 'page', status: 200, durationMs, metrics: {}, ...over });
    const base = richReport();
    const report = { ...base, pages: [pass('/refused', 9000, { status: 403, incomplete: ['refused'] }), pass('/ran', 500)] };
    const style = styleFor({ layout: 'rich', color: false, unicode: true, links: false }, () => 61);
    const box = renderSummaryBox({ report, reportPath: '/r/report.html' }, style).join('\n');
    expect(box).toContain('/ran@375');
    expect(box).not.toContain('/refused@375');
  });
});

const refusedPass = (route: string, width: number): PageResult => pg(route, width, { status: 403, incomplete: ['refused'], screenshot: undefined, snapshot: undefined });

describe('the review pack and the analysis', () => {
  it('the pack says a refused route was refused, not that its page did not load', () => {
    const pack = buildReviewPack(packReportOf([pg('/ok', 375), refusedPass('/no', 375), refusedPass('/no', 1440)]), RUN_DIR, { maxPages: 25 });
    expect(pack.notReviewable).toEqual([{ route: '/no', reason: 'not checked (the site refused the page)' }]);
  });

  it('the analysis says a refused page was refused, not that it has no request log', async () => {
    const read = await readRunPages(tmpdir(), packReportOf([refusedPass('/no', 375)]));
    expect(read.notAnalyzed).toEqual([{ route: '/no', viewport: 375, reason: 'not checked (the site refused the page)' }]);
  });
});
