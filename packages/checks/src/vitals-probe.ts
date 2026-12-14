import type { Page } from 'playwright';

/**
 * Installed before the page's own scripts (`page.addInitScript`). It returns early when `window.__sjVitals` exists, so
 * two checks that both install it (`vitals` and `perf` with an `lcpMs` or `cls` budget) share one set of observers
 * and count each layout shift once.
 */
export const VITALS_INIT_SCRIPT = `(() => {
  if (window.__sjVitals) return;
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

export interface VitalsReading {
  lcp: number | null;
  cls: number;
  inp: number | null;
  ttfb: number | null;
}

/** The values the init script collected, and the navigation's `responseStart` as TTFB. Rejects when the page cannot be read. */
export function readVitals(page: Page): Promise<VitalsReading> {
  return page.evaluate(() => {
    const v = (window as unknown as { __sjVitals?: { lcp: number | null; cls: number; inp: number | null } }).__sjVitals;
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    return { lcp: v?.lcp ?? null, cls: v?.cls ?? 0, inp: v?.inp ?? null, ttfb: nav ? nav.responseStart : null };
  });
}
