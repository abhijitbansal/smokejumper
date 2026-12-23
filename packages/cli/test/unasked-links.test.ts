// What the readers of a report say of a page whose links a stop left unasked (D451): the run lists `broken-links` in the
// page's `incomplete`, and nothing may then call those links clean or fixed.
import { exitCodeFor } from '@smokejumper/core';
import { renderHtml, renderJunit, renderMarkdown } from '@smokejumper/report';
import { describe, expect, it } from 'vitest';
import { compareBuilt, NOW, shape, THEN } from './compare-built';
import { reportOf } from './compare-coverage-run';

const DEAD = { checkId: 'broken-links' as const, target: 'link:/dead', severity: 'medium' as const };
const then = () => reportOf(THEN, [{ route: '/', w: 375, raws: [DEAD] }]);
const now = (incomplete?: string[]) => reportOf(NOW, [{ route: '/', w: 375, ...(incomplete ? { incomplete } : {}) }]);

describe('a page whose links were not asked', () => {
  it('has no link of the earlier run called fixed', () => {
    expect(shape(compareBuilt(then(), now(['broken-links']))).fixed).toEqual([]);
    // the control: the same page, fully checked
    expect(shape(compareBuilt(then(), now())).fixed).toHaveLength(1);
  });

  it('is named with the check in the markdown and HTML reports', () => {
    const report = now(['broken-links']);
    report.summary.exitCode = exitCodeFor(report);
    expect(renderMarkdown(report)).toMatch(/\| \/ \| 375 \| broken-links \|/);
    expect(renderHtml(report)).toContain('broken-links');
    // the control: nothing in the same page's reports names it when the page was fully checked
    expect(renderMarkdown(now())).not.toContain('broken-links');
  });

  it('makes the run incomplete, and the check an error in JUnit', () => {
    const report = now(['broken-links']);
    report.summary.exitCode = exitCodeFor(report);
    expect(report.summary.exitCode).toBe(3);
    expect(renderJunit(report)).toMatch(/<testcase name="broken-links[^>]*>\s*<error [^>]*type="incomplete"/);
  });
});
