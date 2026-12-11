import { describe, expect, it } from 'vitest';
import { fingerprint, findingId, normalizeMessage, normalizeTarget, ReportSchema, silentLogger } from '../src/index';
import type { Report } from '../src/index';

describe('normalizeTarget', () => {
  it('strips the origin', () => {
    expect(normalizeTarget('GET http://localhost:3100/api/cart')).toBe('GET /api/cart');
    expect(normalizeTarget('GET https://shop.example.com/api/cart?x=1')).toBe('GET /api/cart?x=*');
  });
  it('replaces hex path segments and chunk hashes', () => {
    expect(normalizeTarget('GET /api/orders/9f86d081884c7d65')).toBe('GET /api/orders/:hash');
    expect(normalizeTarget('GET /api/u/550e8400-e29b-41d4-a716-446655440000/x')).toBe('GET /api/u/:hash/x');
    expect(normalizeTarget('/_next/static/chunks/app-3f9a8c1e2b.js')).toBe('/_next/static/chunks/app-:hash.js');
    expect(normalizeTarget('GET /api/products')).toBe('GET /api/products');
  });
  it('removes CSS-module hashes but keeps BEM names', () => {
    expect(normalizeTarget('.card_title__a1B2c')).toBe('.card_title');
    expect(normalizeTarget('.Card_title__Xy12Z > span')).toBe('.Card_title > span');
    expect(normalizeTarget('.card__title')).toBe('.card__title');
  });
  it('replaces query values with * and keeps digits', () => {
    expect(normalizeTarget('GET /api/search?q=shoes&page=2')).toBe('GET /api/search?q=*&page=*');
    expect(normalizeTarget('h1.title')).not.toBe(normalizeTarget('h2.title'));
    expect(normalizeTarget('link:/blog/post-1')).not.toBe(normalizeTarget('link:/blog/post-2'));
    expect(normalizeTarget('ul > li:nth-of-type(3)')).toBe('ul > li:nth-of-type(3)');
  });
  it('keeps a plain word after a Turbopack hash, so normalizing twice changes nothing (found by a property test)', () => {
    const once = normalizeTarget('.card-module__2nWZka__card__title');
    expect(once).toBe('.card-module__card__title');
    expect(normalizeTarget(once)).toBe(once);
  });
  it('settles rules that feed each other (found by a property test)', () => {
    const once = normalizeTarget('.card-module__2nWZka__card00__abcde');
    expect(normalizeTarget(once)).toBe(once);
  });
  it('removes Turbopack CSS-module hashes', () => {
    expect(normalizeTarget('.card-module__2nWZka__card')).toBe('.card-module__card');
    expect(normalizeTarget('.page-module__a1B2c3__title > a')).toBe('.page-module__title > a');
  });
});

describe('normalizeMessage', () => {
  it('replaces digit runs with N and collapses whitespace', () => {
    expect(normalizeMessage('Error at line 42:7')).toBe('Error at line N:N');
    expect(normalizeMessage('a   b\n\tc')).toBe('a b c');
  });
  it('cuts at 200 characters', () => {
    expect(normalizeMessage('x'.repeat(500))).toHaveLength(200);
  });
});

describe('fingerprint', () => {
  it('is stable for equal inputs and 64 hex chars', () => {
    const a = fingerprint('overflow', '/products', 'page-scroll:.row');
    expect(a).toBe(fingerprint('overflow', '/products', 'page-scroll:.row'));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(findingId(a)).toBe(a.slice(0, 12));
  });
  it('differs by route, source and target', () => {
    const base = fingerprint('overflow', '/products', 't');
    expect(fingerprint('overflow', '/cart', 't')).not.toBe(base);
    expect(fingerprint('console', '/products', 't')).not.toBe(base);
    expect(fingerprint('overflow', '/products', 'u')).not.toBe(base);
  });
  it('ignores origins, hashes and numbers in the target', () => {
    expect(fingerprint('failed-requests', '/x', 'GET http://a.test/api/o/12345678?t=1')).toBe(
      fingerprint('failed-requests', '/x', 'GET http://b.test:9/api/o/87654321?t=2'),
    );
  });
});

const minimalReport = (): Report => ({
  schemaVersion: 1,
  tool: { name: 'smokejumper', version: '0.0.0' },
  run: { id: '20261203-120000-abcd', mode: 'crawl', startedAt: '2026-12-03T12:00:00.000Z', durationMs: 10, baseURL: 'http://localhost:3100', devServer: false, judge: 'off' },
  summary: {
    exitCode: 0, pages: 0, findings: 0, gating: 0, new: 0, baseline: 0, suppressed: 0,
    flows: { passed: 0, healed: 0, failed: 0, skipped: 0 },
    judgments: { pass: 0, fail: 0, unsure: 0, skipped: 0 },
    modelCalls: 0, costUsd: 0, budgetExhausted: false,
  },
  pages: [], findings: [], flows: [], judgments: [], newRoutes: [], warnings: [],
});

describe('ReportSchema', () => {
  it('accepts a minimal valid report', () => {
    expect(ReportSchema.safeParse(minimalReport()).success).toBe(true);
  });
  it('accepts a report with a finding and impact', () => {
    const r = minimalReport();
    r.findings.push({
      id: 'abc', fingerprint: 'abc', source: 'overflow', severity: 'high', status: 'new', gating: true,
      route: '/', url: 'http://localhost:3100/', viewports: [375], message: 'm', evidence: {},
    });
    r.impact = { affected: [], reason: {}, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: [], warnings: [] };
    expect(ReportSchema.safeParse(r).success).toBe(true);
  });
  it('rejects schemaVersion 2 and an exit code the CLI never writes', () => {
    expect(ReportSchema.safeParse({ ...minimalReport(), schemaVersion: 2 }).success).toBe(false);
    const r = minimalReport();
    (r.summary as { exitCode: number }).exitCode = 4;
    expect(ReportSchema.safeParse(r).success).toBe(false);
  });
  it.each([0, 1, 2, 3] as const)('accepts exit code %i', (code) => {
    const r = minimalReport();
    r.summary.exitCode = code;
    expect(ReportSchema.safeParse(r).success).toBe(true);
  });
});

describe('silentLogger', () => {
  it('ignores every call', () => {
    expect(() => {
      silentLogger.debug('a');
      silentLogger.error('b');
    }).not.toThrow();
  });
});
