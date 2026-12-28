// The commands that read a finished report, with a page that redirected as its spec expects (D571) in it: it was loaded and not
// measured, so none of them may read it as checked or as having fixed what a check found. The page is the entry core writes.
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { coverageHeadline } from '@smokejumper/report';
import { readRunPages } from '../src/analyze/read-run';
import { lookedFor } from '../src/compare/looked';
import { notCheckedOf } from '../src/compare/notes';
import { recordOf } from '../src/compare/record';
import { compareRuns } from '../src/compare/rule';
import { summary } from '../src/commands/summary';
import { styleFor } from '../src/ui/style';
import { renderSummaryBox } from '../src/ui/summary-box';
import type { BuiltPage } from './compare-built';
import { NOW, THEN } from './compare-built';
import { coverage, lines, reportOf } from './compare-coverage-run';
import { finding, run } from './compare-fixture';
import { richReport } from './report-fixture';
import { pg, reportOf as packReportOf } from './review-pack-shared';

const sentOn = { redirect: { to: '/login', expected: true } };

/** The built report with the passes at `route@width` redirected, as a run whose spec expects that writes them. */
function redirecting(report: Report, expected: boolean, ...passes: string[]): Report {
  const pages = report.pages.map((p): PageResult => (passes.includes(`${p.route}@${p.viewport}`) ? { ...p, redirect: { to: '/login', expected }, metrics: {} } : p));
  return { ...report, pages };
}

const PAGES: BuiltPage[] = [{ route: '/a', w: 375 }, { route: '/b', w: 375, raws: [{ target: 'boom' }] }, { route: '/b', w: 1440 }];
const then = reportOf(THEN, PAGES);
const nowWithRedirect = (expected: boolean): Report => redirecting(reportOf(NOW, PAGES.map((p) => ({ route: p.route, w: p.w }))), expected, '/b@375', '/b@1440');

const told = (report: Report): { fixed: number; problems: number; pages: number } => {
  const [a, b] = [recordOf(then), recordOf(report)];
  const compared = compareRuns(a, b);
  const { problems, pages } = notCheckedOf(a, b, compared);
  return { fixed: compared.fixed.length, problems, pages };
};

describe('compare with a page that redirects as expected', () => {
  it('its problem of a check is not called fixed, and the page counts as not loaded', () => {
    expect(told(nowWithRedirect(true))).toEqual({ fixed: 0, problems: 1, pages: 1 });
  });

  it('a redirect no spec expects was checked where it landed, so the problem can be fixed there', () => {
    expect(told(nowWithRedirect(false))).toEqual({ fixed: 1, problems: 0, pages: 0 });
  });

  it('the route is checked less, and the words say that it redirects as its spec expects', () => {
    const now = nowWithRedirect(true);
    expect(lines(coverage(then, now))).toContain('less route 1 /b redirected');
    expect(coverageHeadline(coverage(then, now), 'PASS', 'PASS')?.text).toContain('1 route was left out because it redirects as its spec expects');
  });

  it('a problem of the landing itself is looked at by that pass, a problem of a check is not', () => {
    const landed = finding({ source: 'page' });
    const logged = finding({ source: 'console' });
    const origin = run({ findings: [landed, logged] });
    const observer = run({ pageOver: { redirected: true } });
    expect([lookedFor(observer, origin, landed), lookedFor(observer, origin, logged)]).toEqual([{ looked: true }, { looked: false, why: 'page' }]);
  });
});

const redirectedRun = (count: number): Report => {
  const base = richReport();
  const pages = Array.from({ length: count }, (_, i): PageResult => ({ route: `/old${i + 1}`, url: `http://localhost:3100/old${i + 1}`, viewport: 375, kind: 'page', status: 200, durationMs: 100, metrics: {}, ...sentOn }));
  return { ...base, pages: [...pages, { route: '/moved', url: 'http://localhost:3100/moved', viewport: 375, kind: 'page', status: 200, durationMs: 100, metrics: {}, redirect: { to: '/home', expected: false } }] };
};
const box = (report: Report): string => renderSummaryBox({ report, reportPath: '/r/report.html' }, styleFor({ layout: 'rich', color: false, unicode: true, links: false }, () => 90)).join('\n');
const plain = (report: Report): string => summary(report, '/r/report.html', { quiet: false, verbose: false });

describe.each([['the plain lines', plain], ['the closing box', box]])('the terminal, %s', (_name, render) => {
  it('names each redirect and where it landed', () => {
    const text = render(redirectedRun(1));
    expect(text).toContain('/old1 redirects as expected to /login');
    expect(text).toContain('/moved redirects to /home; the checks ran there');
  });

  it('lists five and counts the rest', () => {
    const text = render(redirectedRun(7));
    expect(text).toContain('/old5 redirects as expected to /login');
    expect(text).not.toContain('/old6 ');
    expect(text).toContain('... and 3 more redirects');
  });
});

describe('the analysis', () => {
  it('says the page redirected, not that it has no request log', async () => {
    const report = packReportOf([pg('/old', 375, { ...sentOn, requestLog: undefined, screenshot: undefined, snapshot: undefined })]);
    const read = await readRunPages(tmpdir(), report);
    expect(read.notAnalyzed).toEqual([{ route: '/old', viewport: 375, reason: 'not measured (the page redirected, as its spec expects)' }]);
  });
});
