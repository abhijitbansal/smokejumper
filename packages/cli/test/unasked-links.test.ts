// What the readers of a report say of a page whose links a stop left unasked (D451): the run lists `broken-links` in the
// page's `incomplete`, and nothing may then call those links clean or fixed. Each case has the fully checked page as its
// control.
import { exitCodeFor, type Report } from '@smokejumper/core';
import { COPY, renderHtml, renderJunit, renderMarkdown } from '@smokejumper/report';
import { describe, expect, it } from 'vitest';
import { compareBuilt, NOW, shape, THEN } from './compare-built';
import { reportOf } from './compare-coverage-run';

const DEAD = { checkId: 'broken-links' as const, target: 'link:/dead', severity: 'medium' as const };
const then = () => reportOf(THEN, [{ route: '/', w: 375, raws: [DEAD] }]);
const now = (incomplete?: string[]): Report => {
  const report = reportOf(NOW, [{ route: '/', w: 375, ...(incomplete ? { incomplete } : {}) }]);
  report.summary.exitCode = exitCodeFor(report);
  return report;
};
const INCOMPLETE_CASE = /<testcase name="broken-links[^>]*>\s*<error [^>]*type="incomplete"/;

describe('a page whose links were not asked', () => {
  it('has the link of the earlier run told as not checked, never as fixed', () => {
    const unasked = shape(compareBuilt(then(), now(['broken-links'])));
    const checked = shape(compareBuilt(then(), now()));
    expect([unasked.fixed, unasked.notChecked, unasked.unseen]).toEqual([[], 1, 0]);
    expect([checked.fixed.length, checked.notChecked, checked.unseen]).toEqual([1, 0, 0]);
  });

  it('is named with the check in the markdown and HTML reports', () => {
    const said = COPY.routes.incomplete(['broken-links']);
    expect(renderMarkdown(now(['broken-links']))).toContain('| / | 375 | broken-links |');
    expect(renderHtml(now(['broken-links']))).toContain(said);
    expect(renderMarkdown(now())).not.toContain('| / | 375 | broken-links |');
    expect(renderHtml(now())).not.toContain(said);
  });

  it('makes the run incomplete, and the check an error in JUnit', () => {
    expect([now(['broken-links']).summary.exitCode, now().summary.exitCode]).toEqual([3, 0]);
    expect(renderJunit(now(['broken-links']))).toMatch(INCOMPLETE_CASE);
    expect(renderJunit(now())).not.toMatch(INCOMPLETE_CASE);
  });
});
