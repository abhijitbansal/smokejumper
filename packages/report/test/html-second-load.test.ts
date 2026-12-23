/** The Performance tab says both times of a page that was loaded twice, and never that nothing was over the fail limit when a first load was. */
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { COPY } from '../src/html/copy';
import { renderHtml } from '../src/index';
import { report, tab, textOf } from './helpers';
import { loaded, perfFinding } from './html-overview-shared';

/** A page over the fail limit of 10 s on its first load, under it on the second: the check stores a warning. */
const onceSlow = (details: Record<string, unknown> = {}, over: Partial<Finding> = {}): Finding =>
  perfFinding({
    id: 'once', severity: 'medium', route: '/p0', url: 'http://localhost:3100/p0',
    message: 'Page took 10.7 s, then 2.0 s on a second load',
    details: { ruleId: 'slow-load', band: 'warn', actual: 10_700, secondMs: 2000, threshold: 5000, unit: 'ms', ...details },
    ...over,
  });

const perfTab = (findings: Finding[]): string => textOf(tab(renderHtml(report(findings, { pages: loaded([2000]) })), 'performance'));

describe('a page slow on its first load and not on its second', () => {
  const text = perfTab([onceSlow()]);

  it('shows both times in its row', () => {
    expect(text).toContain('Page took 10.7 s, then 2.0 s on a second load');
    expect(text).not.toContain('Page took 10.7 s to load');
  });

  it('says no page was over the fail limit twice, in place of the untrue sentence', () => {
    expect(text).toContain('No page was over the fail limit twice. Tips never fail the run.');
    expect(text).not.toContain('went over the fail limit');
  });

  it('keeps the sentence of a run with no second load', () => {
    const once = perfFinding({ severity: 'medium', details: { ruleId: 'slow-load', band: 'warn', actual: 6200, threshold: 5000, unit: 'ms' } });
    expect(perfTab([once])).toContain('No page or request went over the fail limit');
    expect(perfTab([once])).not.toContain('twice');
  });

  it('shows the second time where the stored time is the second one too', () => {
    expect(perfTab([onceSlow({ actual: 2100, secondMs: 2100 }, { message: 'Page took 10.7 s, then 2.1 s on a second load' })])).toContain('Page took 10.7 s, then 2.1 s on a second load');
  });
});

describe('a page over the fail limit on both loads', () => {
  const twice = perfFinding({
    gating: true, severity: 'high', route: '/p0', url: 'http://localhost:3100/p0', message: 'Page took 10.7 s, then 11.2 s on a second load (over 10 s)',
    details: { ruleId: 'slow-load', band: 'fail', actual: 10_700, secondMs: 11_200, threshold: 10_000, unit: 'ms' },
  });

  it('shows both times and the limit, and says the run fails', () => {
    const text = perfTab([twice]);
    expect(text).toContain('Page took 10.7 s, then 11.2 s on a second load (over 10 s)');
    expect(text).toContain(COPY.performance.verdictBad);
    expect(text).not.toContain('twice');
  });
});
