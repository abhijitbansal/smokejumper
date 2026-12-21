import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { report, tab, textOf } from './helpers';

/** The default report with the load time of every page pass set to `loadMs` (the check can write 0 when the load had not ended). */
const withLoad = (loadMs: number | null): Report => {
  const base = report();
  return { ...base, pages: base.pages.map((p) => ({ ...p, metrics: { ...p.metrics, loadMs } })) };
};

describe('a page load of 0 ms is no measurement (F5 of the 0.3 review)', () => {
  it('the Overview says "not measured", not "the slowest page loaded in 0 ms"', () => {
    const text = textOf(tab(renderHtml(withLoad(0)), 'overview'));
    expect(text).toContain(COPY.overview.speedNone);
    expect(text).not.toContain('0 ms');
    // control: a real load is said as it was
    expect(textOf(tab(renderHtml(withLoad(800)), 'overview'))).toContain(COPY.overview.speedOk('800 ms'));
  });

  it('the Performance tab says "not measured" for the slow pages', () => {
    expect(textOf(tab(renderHtml(withLoad(0)), 'performance'))).toContain(COPY.performance.slowNotMeasured);
    expect(textOf(tab(renderHtml(withLoad(800)), 'performance'))).not.toContain(COPY.performance.slowNotMeasured);
  });

  it('the fold of a route says "375 px: not measured" for the page load, not "375 px: 0 ms"', () => {
    const routes = textOf(tab(renderHtml(withLoad(0)), 'routes'));
    expect(routes).toContain(`${COPY.routes.loadAt} 375 px: ${COPY.performance.notMeasured}`);
    expect(textOf(tab(renderHtml(withLoad(800)), 'routes'))).toContain(`${COPY.routes.loadAt} 375 px: 800 ms`);
  });
});
