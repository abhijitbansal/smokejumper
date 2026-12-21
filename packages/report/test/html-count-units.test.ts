import type { Finding } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { finding, report, tab, textOf } from './helpers';

/** One defect on 20 routes: 20 findings that the page groups into one fix (F7 of the 0.3 review). */
const twenty = (): Finding[] =>
  Array.from({ length: 20 }, (_, i): Finding => finding({ id: `id${String(i).padStart(10, '0')}`, fingerprint: `${i}`.padEnd(64, 'f'), groupKey: 'g'.repeat(64), route: `/r${i}`, gating: true }));

describe('a slow time reads the same on the Overview and on the Performance tab (F11)', () => {
  const slowLoad = (actual: number): Finding =>
    finding({
      source: 'perf', gating: true, severity: 'high', route: '/slow', url: 'http://localhost:3100/slow', message: 'Page took slow to load',
      details: { ruleId: 'slow-load', band: 'fail', actual, threshold: 10_000, unit: 'ms' },
    });

  it.each([[12_000, '12 s'], [12_400, '12.4 s']] as const)('%i ms is %s on both tabs, never 12.0 s on one and 12 s on the other', (actual, words) => {
    const html = renderHtml(report([slowLoad(actual)]));
    expect(textOf(tab(html, 'overview'))).toContain(`(worst ${words})`);
    expect(textOf(tab(html, 'performance'))).toContain(`Page took ${words} to load`);
  });

  it('under a second the Overview keeps milliseconds', () => {
    const run = report([{ ...slowLoad(900), details: { ruleId: 'slow-load', band: 'warn', actual: 900, threshold: 800, unit: 'ms' }, gating: false }]);
    expect(textOf(tab(renderHtml(run), 'overview'))).toContain('(worst 900 ms)');
  });
});

describe('the comparison with the previous run counts what the header counts (R4)', () => {
  it('says checks (a page at a screen size), as the run line does, not pages', () => {
    const extras = { previous: { ref: '20261203-100000-abcd', startedAt: '2026-12-03T10:00:00.000Z', how: 'group' as const, compared: 117, worseTotal: 0, worse: [], newPages: 1, gonePages: 0 } };
    const text = textOf(tab(renderHtml(report([]), extras), 'performance'));
    expect(text).toContain('Of 117 checks in both runs, no check got slower or heavier than the limits. 1 check is not in the earlier run.');
    expect(text).not.toMatch(/pages? in both runs/);
  });
});

describe('every count on the page says its unit', () => {
  it('the Findings intro counts the findings and says how many fixes they group into', () => {
    const text = textOf(tab(renderHtml(report(twenty())), 'findings'));
    expect(text).toContain(COPY.findings.intro(20, 1));
    expect(COPY.findings.intro(20, 1)).toMatch(/^20 findings, 1 fix\./);
  });

  it('the Findings intro says nothing about fixes when each finding is a fix of its own', () => {
    expect(COPY.findings.intro(3, 3)).toMatch(/^3 findings\./);
    expect(COPY.findings.intro(1, 1)).toMatch(/^1 finding\./);
  });

  it('the Overview table counts a finding for each route, says so, and the header counts the fix once', () => {
    const html = renderHtml(report(twenty()));
    const overview = tab(html, 'overview');
    expect(textOf(overview)).toContain(COPY.hint.kind);
    expect(COPY.hint.kind).toContain('counts on each route it is found');
    expect(/<tr data-category="[a-z0-9]+"><th[^>]*>[\s\S]*?<\/th><td>20<\/td>/.test(overview)).toBe(true); // control: the table counts findings
    expect(textOf(html)).toContain(COPY.shell.stat.must(1)); // the header counts fixes
  });
});
