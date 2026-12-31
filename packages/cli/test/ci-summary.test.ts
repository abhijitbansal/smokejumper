// What a CI run left out is printed with the verdict, in the plain summary and in the summary box (D611).
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { summary } from '../src/commands/shared';
import { styleFor } from '../src/ui/style';
import { renderSummaryBox } from '../src/ui/summary-box';
import { richReport } from './report-fixture';

const NOTE = 'CI did not run everything: only the specs the change affects ran; checks switched off: perf; AI off, so no model was called.';

function ciReport(): Report {
  const report = richReport();
  return { ...report, run: { ...report.run, ci: { ai: 'off' }, looked: { checks: ['overflow'], rulesOff: [], off: ['perf'] } } };
}

const styleOf = (columns: number) => styleFor({ layout: 'rich', color: false, unicode: true, links: false }, () => columns);
/** The box as one line of words: a long line wraps inside it. */
const boxText = (report: Report, columns = 100): string =>
  renderSummaryBox({ report, reportPath: '/r/report.html' }, styleOf(columns)).map((line) => line.replace(/^│ | *│$/g, '').trim()).join(' ');

describe('what CI left out, on the terminal', () => {
  it.each([[false], [true]])('is a line of the plain summary (quiet: %s)', (quiet) => {
    expect(summary(ciReport(), '/r/report.html', { quiet }).split('\n')).toContain(NOTE);
  });

  it.each([[100], [50]])('is whole in the summary box of a terminal with %i columns', (columns) => {
    expect(boxText(ciReport(), columns)).toContain(NOTE);
  });

  it('is in neither for a run that is no CI run', () => {
    expect(summary(richReport(), '/r/report.html', {})).not.toContain('CI did not run everything');
    expect(boxText(richReport())).not.toContain('CI did not run everything');
  });
});

describe('a result that does not count (ci.gate: false), on the terminal', () => {
  const ONLY = 'Report only: this run would have failed, but the config says ci.gate: false.';
  const reportOnly = (exitCode: 0 | 1): Report => {
    const report = ciReport();
    return { ...report, run: { ...report.run, ci: { ai: 'off', gate: false } }, summary: { ...report.summary, exitCode } };
  };

  it.each([[false], [true]])('stands ahead of the verdict of the plain summary (quiet: %s)', (quiet) => {
    const lines = summary(reportOnly(1), '/r/report.html', { quiet }).split('\n');
    expect(lines[0]).toBe(ONLY);
    expect(lines[1]).toMatch(/^smokejumper FAIL \(exit 1\)/);
  });

  it.each([[100], [50]])('is whole in the summary box of a terminal with %i columns, ahead of the counts', (columns) => {
    const text = boxText(reportOnly(1), columns);
    expect(text).toContain(ONLY);
    expect(text.indexOf(ONLY)).toBeLessThan(text.indexOf('Gate:'));
  });

  it('is in neither when the run passed', () => {
    expect(summary(reportOnly(0), '/r/report.html', {})).not.toContain('Report only');
    expect(boxText(reportOnly(0))).not.toContain('Report only');
  });
});
