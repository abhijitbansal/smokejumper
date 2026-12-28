// The commands that read a finished report, with dark passes in it (D572): a scheme that a run did not check is not looked
// at, never fixed, and a dark pass beside a light one is not counted as a second measurement of its page.
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { readRunPages } from '../src/analyze/read-run';
import { lookedFor } from '../src/compare/looked';
import { notCheckedOf } from '../src/compare/notes';
import { recordOf } from '../src/compare/record';
import { compareRuns } from '../src/compare/rule';
import { summary } from '../src/commands/summary';
import { styleFor } from '../src/ui/style';
import { renderSummaryBox } from '../src/ui/summary-box';
import { NOW, THEN, type BuiltPage } from './compare-built';
import { reportOf } from './compare-coverage-run';
import { pg, reportOf as packReportOf } from './review-pack-shared';

const light: BuiltPage[] = [{ route: '/a', w: 375 }];
const dark: BuiltPage[] = [{ route: '/a', w: 375, colorScheme: 'dark' }];
const both: BuiltPage[] = [...light, ...dark];
/** The same passes, with a console error on the dark ones or on every one. */
const faulty = (pages: BuiltPage[], on: 'dark' | 'all'): BuiltPage[] =>
  pages.map((p) => (on === 'all' || p.colorScheme === 'dark' ? { ...p, raws: [{ target: 'boom' }] } : p));

const told = (then: BuiltPage[], now: BuiltPage[]) => {
  const [a, b] = [recordOf(reportOf(THEN, then)), recordOf(reportOf(NOW, now))];
  const compared = compareRuns(a, b);
  return { fixed: compared.fixed.length, fresh: compared.fresh.length, unchecked: notCheckedOf(a, b, compared).problems };
};

describe('compare and the colour scheme', () => {
  it('does not call a fault of dark fixed in a run that did not check dark', () => {
    expect(told(faulty(both, 'dark'), light)).toEqual({ fixed: 0, fresh: 0, unchecked: 1 });
  });

  it('calls it fixed once dark is checked again and the fault is gone', () => {
    expect(told(faulty(both, 'dark'), both)).toEqual({ fixed: 1, fresh: 0, unchecked: 0 });
  });

  it('does not call it new when the earlier run did not check dark', () => {
    expect(told(light, faulty(both, 'dark'))).toEqual({ fixed: 0, fresh: 0, unchecked: 0 });
  });

  it('does not call a fault of light fixed in a run of dark alone', () => {
    expect(told(faulty(light, 'all'), dark)).toEqual({ fixed: 0, fresh: 0, unchecked: 1 });
  });

  it('a fault of both schemes is one problem, fixed when a light run no longer shows it', () => {
    expect(told(faulty(both, 'all'), light)).toEqual({ fixed: 1, fresh: 0, unchecked: 0 });
  });

  // D620: the fault is in both runs, and one of them did not check one of the schemes
  it.each<[string, BuiltPage[], BuiltPage[]]>([
    ['dark alone, then light and dark', faulty(dark, 'all'), faulty(both, 'all')],
    ['light and dark, then dark alone', faulty(both, 'all'), faulty(dark, 'all')],
    ['dark alone, then light alone', faulty(dark, 'all'), faulty(light, 'all')],
    ['light alone, then dark alone', faulty(light, 'all'), faulty(dark, 'all')],
  ])('calls a fault that is in both runs still there: %s', (_name, then, now) => {
    const [a, b] = [recordOf(reportOf(THEN, then)), recordOf(reportOf(NOW, now))];
    expect(told(then, now)).toEqual({ fixed: 0, fresh: 0, unchecked: 0 });
    expect(compareRuns(a, b).still).toBe(1);
  });

  it('keeps a fault of light apart from one of dark alone that a run which checked light found', () => {
    expect(told(faulty(both, 'dark'), faulty(light, 'all'))).toEqual({ fixed: 0, fresh: 1, unchecked: 1 });
  });

  it('gives the colour scheme as the reason', () => {
    const [then, now] = [recordOf(reportOf(THEN, faulty(both, 'dark'))), recordOf(reportOf(NOW, light))];
    expect(then.findings.map((f) => lookedFor(now, then, f))).toEqual([{ looked: false, why: 'scheme' }]);
  });
});

describe('a report with a dark pass beside a light one', () => {
  it('is measured once by analyze', async () => {
    const report = packReportOf([pg('/a', 375), pg('/a', 375, { colorScheme: 'dark', requestLog: 'requests/a@375-dark.json' })]);
    const read = await readRunPages(tmpdir(), report);
    expect(read.notAnalyzed.map((n) => [n.route, n.viewport])).toEqual([['/a', 375]]);
  });

  it('names the dark checks and the dark findings in the terminal', () => {
    const report = reportOf(NOW, faulty(both, 'dark'));
    const plain = summary(report, 'report.html', {});
    expect(plain).toContain('2 checks (1 in dark)');
    expect(plain).toContain('console /a@375 (dark only): boom');
    const box = renderSummaryBox({ report, reportPath: '/r/report.html' }, styleFor({ layout: 'rich', color: false, unicode: true, links: false }, () => 120)).join('\n');
    expect(box).toContain('console /a@375 (dark only): boom');
    expect(box).toContain('/a@375 dark');
  });

  it('a run of light alone says nothing of dark', () => {
    const plain = summary(reportOf(NOW, faulty(light, 'all')), 'report.html', {});
    expect(plain).not.toContain('dark');
  });
});
