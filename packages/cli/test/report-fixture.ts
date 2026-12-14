import type { Finding, Report } from '@smokejumper/core';

const LONG_SELECTOR =
  'main > section.catalogue > ul.product-grid > li.product-card:nth-child(3) > div.product-card__body > a.product-card__link > span.product-card__title--truncated-without-spaces';
const LONG_URL = 'https://api.example.test/v1/catalogue/products/with/a/very/long/path/that/never/breaks?token=abcdefghijklmnopqrstuvwxyz0123456789&page=12';

function finding(i: number, over: Partial<Finding>): Finding {
  const id = `f${String(i).padStart(11, '0')}`;
  return {
    id,
    fingerprint: id.padEnd(64, 'a'),
    groupKey: id.padEnd(64, 'b'),
    source: 'overflow',
    severity: 'high',
    status: 'new',
    gating: true,
    route: `/shop/route-${i}`,
    url: `http://localhost:3100/shop/route-${i}`,
    viewports: [375, 768, 1440],
    message: 'Text is clipped horizontally',
    selector: '.card',
    evidence: { screenshot: `screenshots/${id}@375.png`, trace: `traces/route-${i}@375.zip`, requestLog: `requests/route-${i}@375.json` },
    ...over,
  };
}

/**
 * A report that fills every section the HTML renders, with the long unbreakable strings (selectors, URLs,
 * file paths) that make a table overflow a phone screen. Deterministic: no clock, no run.
 */
export function richReport(): Report {
  // In the order of a real report: gating first, then by severity (critical, high, medium), then the rest.
  // An a11y message is `<help> (<rule>) at <selector>` (packages/checks/src/a11y.ts).
  const findings: Finding[] = [
    finding(2, { source: 'a11y', severity: 'critical', message: `Images must have alternative text (image-alt) at ${LONG_SELECTOR}`, selector: LONG_SELECTOR, details: { helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/image-alt' } }),
    finding(1, { message: 'Text is clipped horizontally', selector: '.card' }),
    finding(3, { source: 'failed-requests', severity: 'high', message: 'Request failed with 500', selector: undefined, request: { method: 'GET', url: LONG_URL, status: 500 } }),
    finding(4, { source: 'console', severity: 'medium', message: `Uncaught TypeError: Cannot read properties of undefined (reading '${'x'.repeat(90)}')` }),
    finding(5, { source: 'broken-links', severity: 'medium', message: 'Broken link', selector: 'a.footer-link', evidence: { screenshot: 'screenshots/f5@375.png', specFile: 'smokejumper/specs/a-rather-long-spec-file-name-for-the-checkout-flow.md', specLine: 12 } }),
    finding(6, { gating: false, status: 'baseline', severity: 'low', message: 'Known layout shift', selector: '.hero' }),
    finding(7, { gating: false, status: 'suppressed', severity: 'low', message: 'Suppressed warning', suppression: { pattern: 'warning', reason: 'third-party widget' } }),
  ];
  return {
    schemaVersion: 1,
    tool: { name: 'smokejumper', version: '0.1.0' },
    run: { id: '20261206-090000-abcd', mode: 'run', startedAt: '2026-12-06T09:00:00.000Z', durationMs: 48_123, baseURL: 'http://localhost:3100', devServer: true, changed: { base: 'origin/main' }, judge: 'advisory' },
    summary: {
      exitCode: 1, pages: 3, findings: findings.length, gating: 5, new: 5, baseline: 1, suppressed: 1,
      flows: { passed: 1, healed: 0, failed: 1, skipped: 0 }, judgments: { pass: 0, fail: 1, unsure: 1, skipped: 0 },
      modelCalls: 4, costUsd: 0.1 + 0.2, budgetExhausted: false,
    },
    pages: [
      { route: '/shop/route-1', url: 'http://localhost:3100/shop/route-1', viewport: 375, kind: 'page', status: 200, durationMs: 900, metrics: { lcpMs: 1200, cls: 0.0123, inpMs: null, ttfbMs: 35 }, screenshot: 'screenshots/route-1@375.png', trace: 'traces/route-1@375.zip', requestLog: 'requests/route-1@375.json' },
      { route: '/shop/route-2', url: 'http://localhost:3100/shop/route-2', viewport: 1440, kind: 'flows', status: 500, durationMs: 1500, metrics: { lcpMs: null, cls: 0, inpMs: null, ttfbMs: null } },
      { route: '/shop/route-3', url: 'http://localhost:3100/shop/route-3', viewport: 375, kind: 'page', status: null, durationMs: 0, metrics: {}, skipped: 'time' },
    ],
    findings,
    flows: [
      {
        specId: 'checkout', route: '/checkout', flowId: 'place-order', viewport: 375, status: 'failed', attempts: 2, steps: [
          { index: 0, text: `Click the button labelled ${'Place-your-order-now-'.repeat(8)}`, status: 'passed', resolvedBy: 'rules' },
          { index: 1, text: 'Fill the shipping form', status: 'failed', error: 'Timeout 5000ms exceeded waiting for locator' },
        ], modelCalls: 2, durationMs: 4000,
        expect: { text: 'Order confirmation is shown', status: 'failed', proposed: { selector: 'main h1', text: 'Thank you for your order', note: 'x'.repeat(120) }, error: 'No element matched' },
        error: 'Flow failed at step 2',
      },
    ],
    judgments: [
      { specId: 'checkout', route: '/checkout', invariant: 'The total equals the sum of the line items', verdict: 'fail', reason: 'Shipping is missing from the total', evidence: { screenshot: 'judge/checkout@375.png' } },
      { specId: 'checkout', route: '/checkout', invariant: 'The page reads well on a phone', verdict: 'unsure', reason: 'Cannot tell from one screenshot', evidence: {} },
    ],
    impact: {
      affected: ['checkout'], reason: { checkout: ['src/components/checkout/a-very-long-component-file-name-for-the-order-summary-panel.tsx'] },
      escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: ['/pricing'], warnings: [],
    },
    newRoutes: ['/pricing', '/about/team-with-a-long-route-segment-that-never-breaks-anywhere-at-all'],
    drafts: [{ route: '/pricing', file: 'drafts/pricing.md', drafted: 'skeleton' }],
    warnings: [`network did not go idle on ${LONG_URL}`],
    analysis: {
      reviewer: { model: 'claude-haiku-5-5', harness: 'claude-code' },
      ingestedAt: '2026-12-13T10:20:00.000Z',
      compare: 'pr-42/20261213-100000-a1b1',
      anomalies: [
        {
          route: '/shop/route-1', viewport: 375, kind: 'regression', severity: 'high', confidence: 'medium', title: 'Catalogue request grew with the page',
          evidence: `GET ${LONG_URL} transfers 4x what it did in the compared run`, suggestion: 'Page the catalogue request.', cites: ['F1', 'requests/route-1@375.json'],
        },
        {
          route: '/shop/route-2', kind: 'n-plus-one', severity: 'medium', confidence: 'high', title: 'One request per product',
          evidence: 'GET /api/product is called 12 times', suggestion: 'Fetch the products in one request.', cites: ['F2'],
        },
      ],
    },
  };
}
