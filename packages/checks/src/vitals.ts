import type { Page } from 'playwright';
import type { CheckPlugin, CheckSession, RawFinding } from '@smokejumper/core';
import { readVitals, VITALS_INIT_SCRIPT, type VitalsReading } from './vitals-probe';

class VitalsSession implements CheckSession {
  private values: VitalsReading = {
    lcp: null,
    cls: 0,
    inp: null,
    ttfb: null,
  };

  async setup(page: Page): Promise<void> {
    await page.addInitScript({ content: VITALS_INIT_SCRIPT });
  }

  async collect(page: Page): Promise<void> {
    this.values = await readVitals(page);
  }

  async evaluate(): Promise<RawFinding[]> {
    return [];
  }

  metrics(): Record<string, number | null> {
    const round = (n: number | null): number | null => (n === null ? null : Math.round(n));
    return {
      lcpMs: round(this.values.lcp),
      cls: Math.round(this.values.cls * 10_000) / 10_000,
      inpMs: round(this.values.inp),
      ttfbMs: round(this.values.ttfb),
    };
  }
}

/**
 * Page metrics (LCP, CLS, INP, TTFB). This check raises no finding of its own: a spec's `budgets` turn `lcpMs` and
 * `cls` into `perf` findings (D262).
 */
export const vitals: CheckPlugin = {
  id: 'vitals',
  listener: false,
  create: () => new VitalsSession(),
};
