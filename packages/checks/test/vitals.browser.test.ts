import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { vitals } from '../src/index';
import { createEnv, type Env } from './helpers';

describe('vitals check', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv();
  });
  afterAll(() => env.close());

  it('reports LCP, CLS, TTFB and a null INP without raising findings', async () => {
    const r = await env.run({ path: '/vitals/page.html', checks: [vitals] });
    expect(r.findings).toEqual([]);
    const m = r.page.metrics;
    expect(m.lcpMs).toBeGreaterThan(0);
    expect(m.cls).toBe(0);
    expect(m.inpMs).toBeNull();
    expect(m.ttfbMs).toBeGreaterThanOrEqual(0);
  });

  it('measures a layout shift', async () => {
    const r = await env.run({ path: '/vitals/layout-shift.html', checks: [vitals] });
    expect(r.page.metrics.cls).toBeGreaterThan(0);
    expect(r.findings).toEqual([]);
  });
});
