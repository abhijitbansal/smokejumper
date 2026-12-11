import type { Page } from 'playwright';
import type { CheckPlugin, CheckSession, RawFinding } from '@smokejumper/core';

const INIT_SCRIPT = `(() => {
  const m = (window.__sjVitals = { lcp: null, cls: 0, inp: null });
  const observe = (type, init, cb) => {
    try { new PerformanceObserver((list) => cb(list.getEntries())).observe(Object.assign({ type, buffered: true }, init)); } catch (e) {}
  };
  observe('largest-contentful-paint', {}, (entries) => { for (const e of entries) m.lcp = e.startTime; });
  let session = 0, first = 0, last = 0, max = 0;
  observe('layout-shift', {}, (entries) => {
    for (const e of entries) {
      if (e.hadRecentInput) continue;
      if (session && e.startTime - last < 1000 && e.startTime - first < 5000) session += e.value;
      else { session = e.value; first = e.startTime; }
      last = e.startTime;
      if (session > max) max = session;
      m.cls = max;
    }
  });
  const durations = new Map();
  observe('event', { durationThreshold: 16 }, (entries) => {
    for (const e of entries) {
      if (!e.interactionId) continue;
      durations.set(e.interactionId, Math.max(durations.get(e.interactionId) || 0, e.duration));
      m.inp = Math.max(...durations.values());
    }
  });
})();`;

class VitalsSession implements CheckSession {
  private values: { lcp: number | null; cls: number; inp: number | null; ttfb: number | null } = {
    lcp: null,
    cls: 0,
    inp: null,
    ttfb: null,
  };

  async setup(page: Page): Promise<void> {
    await page.addInitScript({ content: INIT_SCRIPT });
  }

  async collect(page: Page): Promise<void> {
    this.values = await page.evaluate(() => {
      const v = (window as unknown as { __sjVitals?: { lcp: number | null; cls: number; inp: number | null } }).__sjVitals;
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      return { lcp: v?.lcp ?? null, cls: v?.cls ?? 0, inp: v?.inp ?? null, ttfb: nav ? nav.responseStart : null };
    });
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

export const vitals: CheckPlugin = {
  id: 'vitals',
  listener: false,
  create: () => new VitalsSession(),
};
