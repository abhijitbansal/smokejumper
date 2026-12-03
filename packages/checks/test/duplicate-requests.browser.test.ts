import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond } from '../../../test/helpers/static-server';
import { duplicateRequests } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

describe('duplicate-requests check', () => {
  let env: Env;
  let flakyHits = 0;
  beforeAll(async () => {
    env = await createEnv({
      routes: {
        '/api/cart': respond.json(200, { items: [] }),
        '/api/poll': respond.json(200, { ok: true }),
        '/api/products': respond.json(200, []),
        '/api/flaky': (req, res) => {
          flakyHits++;
          return flakyHits === 1 ? respond.status(503)(req, res) : respond.json(200, { ok: true })(req, res);
        },
      },
    });
  });
  afterAll(() => env.close());

  const run = (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) =>
    env.run({ path: `/duplicate-requests/${path}`, checks: [duplicateRequests], ...extra });

  it('flags the same fetch fired twice at once', async () => {
    const r = await run('trigger-double-fetch.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      checkId: 'duplicate-requests',
      severity: 'medium',
      gating: true,
      target: 'GET /api/cart',
    });
    expect(r.findings[0]!.details).toMatchObject({ count: 2, devServer: false });
  });

  it('does not gate in a dev server', async () => {
    const r = await run('trigger-double-fetch.html', { devServer: true });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ gating: false });
    expect(r.findings[0]!.suppressedBy).toBeUndefined();
    expect(r.findings[0]!.details).toMatchObject({ devServer: true });
  });

  it('keeps an allowed duplicate as a suppressed, non-gating finding', async () => {
    const r = await run('trigger-double-fetch.html', {
      checksConfig: { 'duplicate-requests': { allow: [{ pattern: 'GET /api/cart', reason: 'known' }] } },
    });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ gating: false, suppressedBy: { pattern: 'GET /api/cart' } });
  });

  it.each(['clean-single-fetch', 'clean-polling', 'clean-prefetch', 'clean-prefetch-header'])(
    'raises nothing on %s',
    async (name) => {
      const r = await run(`${name}.html`);
      expect(summarize(r), name).toEqual([]);
    },
  );

  it('raises nothing for a retry after a 503', async () => {
    flakyHits = 0;
    const r = await run('clean-retry-503.html');
    expect(flakyHits).toBe(2);
    expect(summarize(r)).toEqual([]);
  });
});
