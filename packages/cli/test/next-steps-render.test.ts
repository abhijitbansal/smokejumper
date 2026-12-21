// The closing output of a crawl with its next steps (design 2): plain on a pipe and boxed on a terminal, for a failing and a passing
// crawl of the project's own app. The hints come from the real rules; the text around them from `summary` and `renderSummaryBox`.
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { summary } from '../src/commands/shared';
import { nextSteps } from '../src/next-steps';
import { styleFor, visibleWidth } from '../src/ui/style';
import { renderSummaryBox } from '../src/ui/summary-box';
import { ctxOf, outcomeOf } from './next-steps-scenarios';
import { richReport } from './report-fixture';

const URL = 'http://localhost:3000';
const REPORT_PATH = '/app/.smokejumper/runs/20261221-100000-a1b2/report.html';
const STYLE_80 = styleFor({ layout: 'rich', color: false, unicode: true, links: false }, () => 81);

function failingReport(): Report {
  const base = richReport();
  return { ...base, warnings: [], run: { ...base.run, git: undefined }, summary: { ...base.summary, exitCode: 1, findings: 6, gating: 6, new: 6, baseline: 0, suppressed: 0 }, findings: base.findings.slice(0, 2) };
}

function passingReport(): Report {
  const base = richReport();
  return { ...base, warnings: [], findings: [], run: { ...base.run, git: undefined }, summary: { ...base.summary, exitCode: 0, findings: 0, gating: 0, new: 0, baseline: 0, suppressed: 0 } };
}

const failingCrawl = outcomeOf('crawl', { via: 'crawl', verdict: 'FAIL', findings: 6, gating: 6, url: URL, specs: 2, reportPath: REPORT_PATH }, { code: 1 });
const passingCrawl = outcomeOf('crawl', { via: 'crawl', verdict: 'PASS', url: URL, specs: 0, reportPath: REPORT_PATH }, { code: 0 });

const lines = (text: string): string[] => text.split('\n');

describe('a failing crawl of the project, plain (stderr is a pipe)', () => {
  const hints = nextSteps(failingCrawl, ctxOf({ terminal: false }));
  const out = lines(summary(failingReport(), REPORT_PATH, { next: hints }));

  it('names the baseline for a first run with many findings, then points to the report named last, and ends with report:', () => {
    expect(hints.map((h) => h.command)).toEqual([`npx smokejumper baseline --crawl ${URL}`, null]);
    const next = out.filter((l) => l.startsWith('next:'));
    expect(next).toEqual([
      `next: 6 findings fail a first run; baseline them, so only new ones fail: npx smokejumper baseline --crawl ${URL}`,
      'next: 6 findings fail the run; the report named last has the fix for each',
    ]);
    expect(out.at(-2)).toBe(`report: ${REPORT_PATH}`);
    expect(out.at(-1)).toBe('');
  });

  it('puts the next: lines after the verdict and the findings and before report:, and nothing else moves', () => {
    const without = lines(summary(failingReport(), REPORT_PATH, {}));

    expect(out.filter((l) => !l.startsWith('next:'))).toEqual(without);
    expect(out.indexOf(next0(out))).toBe(without.indexOf(`report: ${REPORT_PATH}`));
  });
});

const next0 = (out: string[]): string => out.find((l) => l.startsWith('next:')) as string;

describe('a failing crawl of the project, boxed (stderr is a terminal)', () => {
  const hints = nextSteps(failingCrawl, ctxOf({ terminal: true }));
  const box = (rows?: number): string[] => renderSummaryBox({ report: failingReport(), reportPath: REPORT_PATH, next: hints, ...(rows === undefined ? {} : { rows }) }, STYLE_80);

  it('holds the hints in a Next section inside the box, before the open line, and report: after it', () => {
    const out = box();
    const inner = out.map((l) => l.replace(/^│ | *│$/g, ''));
    const at = inner.indexOf('Next');

    expect(inner.slice(at, at + 5)).toEqual([
      'Next',
      '  6 findings fail a first run; baseline them, so only new ones fail',
      `    npx smokejumper baseline --crawl ${URL}`,
      '  6 findings fail the run; the report has the fix for each',
      '    npx smokejumper report',
    ]);
    // the Next section is the last of the body: the open line follows it, inside the box
    expect(inner[at + 5]).toBe(`open ${REPORT_PATH}`);
    expect(out.at(-1)).toBe(`report: ${REPORT_PATH}`);
    expect(out.every((l) => visibleWidth(l) <= 80)).toBe(true);
  });

  it('on a window with no room for them keeps the verdict and the report path, and adds no hint (the box without hints is the control)', () => {
    const bare = renderSummaryBox({ report: failingReport(), reportPath: REPORT_PATH }, STYLE_80);
    const tight = box(bare.length);

    expect(tight).toEqual(bare);
    expect(tight[1]).toContain('FAIL');
    expect(tight.at(-1)).toBe(`report: ${REPORT_PATH}`);
  });
});

describe('a passing crawl of the project, plain and boxed', () => {
  it('offers specs after a pass with none (plain)', () => {
    const hints = nextSteps(passingCrawl, ctxOf({ terminal: false }));
    const out = lines(summary(passingReport(), REPORT_PATH, { next: hints }));

    expect(out.filter((l) => l.startsWith('next:'))).toEqual(['next: no specs yet; draft some for the pages found: npx smokejumper plan --all']);
    expect(out.at(-2)).toBe(`report: ${REPORT_PATH}`);
  });

  it('offers specs after a pass with none (box)', () => {
    const hints = nextSteps(passingCrawl, ctxOf({ terminal: true }));
    const out = renderSummaryBox({ report: passingReport(), reportPath: REPORT_PATH, next: hints }, STYLE_80);

    expect(out.map((l) => l.replace(/^│ | *│$/g, '')).filter((l) => l.includes('plan --all') || l === 'Next')).toEqual(['Next', '  no specs yet; draft some for the pages found: npx smokejumper plan --all']);
    expect(out.at(-1)).toBe(`report: ${REPORT_PATH}`);
  });
});
