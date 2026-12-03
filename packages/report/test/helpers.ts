import type { Finding, Report } from '@smokejumper/core';

export function finding(over: Partial<Finding> = {}): Finding {
  return {
    id: 'abc123def456',
    fingerprint: 'abc123def456'.padEnd(64, '0'),
    source: 'overflow',
    severity: 'high',
    status: 'new',
    gating: true,
    route: '/products',
    url: 'http://localhost:3100/products',
    viewports: [375],
    message: 'Text is clipped horizontally',
    selector: '.card',
    evidence: { screenshot: 'screenshots/abc123def456@375.png', trace: 'traces/products@375.zip', requestLog: 'requests/products@375.json', specFile: 'smokejumper/specs/products.md', specLine: 2 },
    ...over,
  };
}

export function report(findings: Finding[] = [finding()], over: Partial<Report> = {}): Report {
  const gating = findings.filter((f) => f.gating).length;
  return {
    schemaVersion: 1,
    tool: { name: 'smokejumper', version: '0.0.0' },
    run: { id: '20261203-120000-abcd', mode: 'crawl', startedAt: '2026-12-03T12:00:00.000Z', durationMs: 1234, baseURL: 'http://localhost:3100', devServer: false, judge: 'off' },
    summary: {
      exitCode: gating > 0 ? 1 : 0, pages: 1, findings: findings.length, gating,
      new: findings.filter((f) => f.status === 'new').length, baseline: 0, suppressed: findings.filter((f) => f.status === 'suppressed').length,
      flows: { passed: 0, healed: 0, failed: 0, skipped: 0 }, judgments: { pass: 0, fail: 0, unsure: 0, skipped: 0 },
      modelCalls: 0, costUsd: 0, budgetExhausted: false,
    },
    pages: [{ route: '/products', url: 'http://localhost:3100/products', viewport: 375, kind: 'page', status: 200, durationMs: 900, metrics: { lcpMs: 120, cls: 0, inpMs: null, ttfbMs: 5 }, screenshot: 'screenshots/products@375.png', requestLog: 'requests/products@375.json' }],
    findings, flows: [], judgments: [], newRoutes: [], warnings: [],
    ...over,
  };
}
