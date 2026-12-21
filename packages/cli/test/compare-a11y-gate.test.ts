import type { Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { built, compareBuilt, NOW, shape, THEN, type BuiltPage } from './compare-built';

/** One unlabelled input on `/a`, as the `a11y` check writes it: it gates only where the gate is on (D408). */
const unlabelled = (gating: boolean): BuiltPage => ({
  route: '/a',
  w: 375,
  raws: [{ checkId: 'a11y', severity: 'critical', gating, target: 'label #email', message: 'Form elements must have labels', details: { ruleId: 'label' } }],
});

/** A report of 0.3 records neither what it looked at (`run.looked`) nor its settings. */
const as03 = (report: Report): Report => {
  const { looked: _looked, ...run } = report.run;
  return { ...report, tool: { ...report.tool, version: '0.3.0' }, run };
};

describe('an accessibility problem that stopped, or started, failing the run (D408)', () => {
  it.each([
    ['a report of 0.3', as03],
    ['a report of 0.4 with the gate on', (report: Report) => report],
  ])('is still there, and is not fixed, when it failed the run in %s and is only reported now', (_name, read) => {
    const then = read(built(THEN, [unlabelled(true)]));
    const now = built(NOW, [unlabelled(false)]);

    expect(then.summary.exitCode).toBe(1);
    expect(now.summary.exitCode).toBe(0);
    expect(shape(compareBuilt(then, now))).toEqual({ fresh: [], fixed: [], failsNow: [], still: 1, unseen: 0, notChecked: 0, notCompared: 0 });
  });

  it('is listed as failing the run now, and not as new, when the gate is turned on', () => {
    const comparison = compareBuilt(built(THEN, [unlabelled(false)]), built(NOW, [unlabelled(true)]));

    expect(shape(comparison)).toEqual({ fresh: [], fixed: [], failsNow: ['/a Form elements must have labels'], still: 1, unseen: 0, notChecked: 0, notCompared: 0 });
  });
});
