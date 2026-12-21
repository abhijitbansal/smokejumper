import type { Finding, Report } from '@smokejumper/core';
import { renderHtml, type ReportExtras } from '@smokejumper/report';
import { PERF } from '../../report/test/helpers';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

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

/** The findings of `richReport()`. */
function richFindings(): Finding[] {
  // In the order of a real report: gating first, then by severity (critical, high, medium), then the rest.
  // An a11y message is `<help> (<rule>) at <selector>` (packages/checks/src/a11y.ts).
  return [
    finding(2, { source: 'a11y', severity: 'critical', message: `Images must have alternative text (image-alt) at ${LONG_SELECTOR}`, selector: LONG_SELECTOR, details: { helpUrl: 'https://dequeuniversity.com/rules/axe/4.10/image-alt' } }),
    finding(1, { message: 'Text is clipped horizontally', selector: '.card' }),
    finding(3, { source: 'failed-requests', severity: 'high', message: 'Request failed with 500', selector: undefined, request: { method: 'GET', url: LONG_URL, status: 500 } }),
    finding(4, { source: 'console', severity: 'medium', message: `Uncaught TypeError: Cannot read properties of undefined (reading '${'x'.repeat(90)}')` }),
    finding(5, { source: 'broken-links', severity: 'medium', message: 'Broken link', selector: 'a.footer-link', evidence: { screenshot: 'screenshots/f5@375.png', specFile: 'smokejumper/specs/a-rather-long-spec-file-name-for-the-checkout-flow.md', specLine: 12 } }),
    finding(6, { gating: false, status: 'baseline', severity: 'low', message: 'Known layout shift', selector: '.hero' }),
    finding(7, { gating: false, status: 'suppressed', severity: 'low', message: 'Suppressed warning', suppression: { pattern: 'warning', reason: 'third-party widget' } }),
  ];
}

/** The analysis of `richReport()`: two anomalies with long unbreakable evidence. */
function richAnalysis(): NonNullable<Report['analysis']> {
  return {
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
  };
}

/**
 * A report that fills every section the HTML renders, with the long unbreakable strings (selectors, URLs,
 * file paths) that make a table overflow a phone screen. Deterministic: no clock, no run.
 */
export function richReport(): Report {
  const findings = richFindings();
  return {
    schemaVersion: 1,
    tool: { name: 'smokejumper', version: '0.1.0' },
    run: { id: '20261206-090000-abcd', mode: 'run', startedAt: '2026-12-06T09:00:00.000Z', durationMs: 48_123, baseURL: 'http://localhost:3100', devServer: true, changed: { base: 'origin/main' }, judge: 'advisory', signedIn: false },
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
    analysis: richAnalysis(),
  };
}

/** An advisory or budget `perf` finding of `/shop/route-1` at 1440 (the width that page pass was measured at), with its own `groupKey`. */
function sheetPerfFinding(i: number, over: Partial<Finding>): Finding {
  return finding(i, {
    source: 'perf', severity: 'low', gating: false, status: 'new', route: '/shop/route-1', url: 'http://localhost:3100/shop/route-1', viewports: [1440],
    selector: undefined, evidence: { requestLog: 'requests/route-1@1440.json' }, ...over,
  });
}

/**
 * `richReport()` with `run.runName` `pr-42`, `run.command` `run`, `summary.pages` 4 and one more page pass:
 * `/shop/route-1` at 1440, with its three screenshot and request-log paths; and three `perf` findings on that route at 1440,
 * none gating: `large-js` and `heavy-page` (low) and `budget-lcp` (medium, 2600 ms of a 2000 ms budget).
 */
export function sheetReport(): Report {
  const base = richReport();
  const perf = [
    sheetPerfFinding(11, { message: 'Large JavaScript: /static/app.js transfers 412 KB', details: { ruleId: 'large-js', actual: 421_888, threshold: 307_200, unit: 'bytes' } }),
    sheetPerfFinding(12, { message: 'The page transfers 3.4 MB', details: { ruleId: 'heavy-page', actual: 3_565_158, threshold: 3_145_728, unit: 'bytes' } }),
    sheetPerfFinding(13, { severity: 'medium', message: 'LCP 2600 ms is over the budget of 2000 ms', details: { ruleId: 'budget-lcp', actual: 2600, threshold: 2000, unit: 'ms' } }),
  ];
  return {
    ...base,
    run: { ...base.run, runName: 'pr-42', command: 'run' },
    summary: { ...base.summary, pages: 4, findings: base.summary.findings + perf.length, new: base.summary.new + perf.length },
    findings: [...base.findings, ...perf],
    pages: [
      ...base.pages,
      {
        route: '/shop/route-1', url: 'http://localhost:3100/shop/route-1', viewport: 1440, kind: 'page', status: 200, durationMs: 1100,
        metrics: { lcpMs: 2600, cls: 0.02, inpMs: null, ttfbMs: 40 },
        screenshot: 'screenshots/route-1@1440.png', screenshotFull: 'screenshots/route-1@1440-full.png', requestLog: 'requests/route-1@1440.json',
      },
    ],
  };
}

const ROUTE_1_CALLS = {
  failed: [{ method: 'GET', path: '/api/catalogue?page=2', status: 500, ms: 240 }],
  slowest: [
    { method: 'GET', path: '/api/catalogue?page=1', status: 200, ms: 910, transferBytes: 412_000 },
    { method: 'GET', path: '/static/app.js', status: 200, ms: 620, transferBytes: 301_000 },
    { method: 'GET', path: '/api/cart', status: 200, ms: 480, transferBytes: 2_100 },
  ],
};
const ROUTE_1_THIRD_PARTY = { requests: 4, transferBytes: 153_600, share: 0.1332 };

/** The extras of `sheetReport()`: the request logs of `/shop/route-1`, one page that was not analysed, one spec and the perf settings. */
export function sheetExtras(): ReportExtras {
  const page = (viewport: number) => ({
    route: '/shop/route-1', viewport, requestLog: `requests/route-1@${viewport}.json`, requests: 31, transferBytes: 1_153_434,
    failedCount: 1, ...ROUTE_1_CALLS, thirdParty: ROUTE_1_THIRD_PARTY,
  });
  return {
    network: {
      pages: [page(375), page(1440)],
      notAnalyzed: [{ route: '/shop/route-3', viewport: 375, reason: 'not visited (skipped for the time budget)' }],
    },
    specs: [{ route: '/shop/route-1', purpose: 'Show one product.', budgets: { lcpMs: 2000, requests: 40 } }],
    perf: PERF,
  };
}

/** Exit 0: `sheetReport()` without its findings, plus 20 advisory `perf` findings (`large-js`) on 4 routes and 1 suppressed one. */
export function passReport(): Report {
  const base = sheetReport();
  const perf = (i: number, over: Partial<Finding>): Finding => {
    const id = `p${String(i).padStart(11, '0')}`;
    const route = `/shop/route-${(i % 4) + 1}`;
    return {
      id, fingerprint: id.padEnd(64, 'c'), groupKey: id.padEnd(64, 'd'), source: 'perf', severity: 'low', status: 'new', gating: false,
      route, url: `http://localhost:3100${route}`, viewports: [375], message: `Large JavaScript: /static/chunk-${i}.js is 412 KB`,
      evidence: { requestLog: `requests/route-${(i % 4) + 1}@375.json` }, details: { ruleId: 'large-js' },
      ...over,
    };
  };
  const findings = [
    ...Array.from({ length: 20 }, (_, i) => perf(i, {})),
    perf(20, { status: 'suppressed', suppression: { pattern: 'chunk-20', reason: 'third-party widget' } }),
  ];
  return { ...base, findings, summary: { ...base.summary, exitCode: 0, findings: 21, gating: 0, new: 20, baseline: 0, suppressed: 1 } };
}

/**
 * A report of one pattern route, `/[[...path]]`, that a crawl visited at `opts.urls` URLs (`<base>/p/001`, `<base>/p/002`, ...),
 * each at `opts.widths` (default 375 and 1440) with its own screenshot and page text. With `opts.findingAt` (a 1-based
 * number of a URL) it holds one grouped finding of the route whose `url` is that URL.
 */
export function catchAllReport(opts: { urls: number; findingAt?: number; widths?: number[] }): Report {
  const base = richReport();
  const route = '/[[...path]]';
  const widths = opts.widths ?? [375, 1440];
  const urlOf = (n: number): string => `${base.run.baseURL}/p/${String(n).padStart(3, '0')}`;
  const pages = Array.from({ length: opts.urls }, (_, i) => i + 1).flatMap((n) =>
    widths.map((viewport) => ({
      route, url: urlOf(n), viewport, kind: 'page' as const, status: 200, durationMs: 100, metrics: {},
      screenshot: `screenshots/p-${n}@${viewport}.png`, snapshot: `snapshots/p-${n}@${viewport}.yml`,
    })),
  );
  const findings = opts.findingAt === undefined ? [] : [finding(1, { route, url: urlOf(opts.findingAt) })];
  return { ...base, pages, findings };
}

const PNG_SIGNATURE =Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

/** A decodable PNG of one flat grey 8 by 6 image: a stand-in for a screenshot that a page can load and a browser can decode. */
export function tinyPng(): Buffer {
  const width = 8;
  const height = 6;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8); // 8 bits, grey, deflate, adaptive filter, no interlace
  const rows = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(width, 0xcc)])));
  return Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0))]);
}

/** Every screenshot path a report names: page passes, full pages, findings and judgments. */
function screenshotPaths(report: Report): string[] {
  const named = [
    ...report.pages.flatMap((p) => [p.screenshot, p.screenshotFull]),
    ...report.findings.map((f) => f.evidence.screenshot),
    ...report.judgments.map((j) => j.evidence.screenshot),
  ];
  return [...new Set(named.filter((p): p is string => p !== undefined))];
}

/** Writes `report.html` and a real PNG at every screenshot path the report names; returns `dir`. */
export async function writeReportFixture(dir: string, report: Report = sheetReport(), extras: ReportExtras = sheetExtras()): Promise<string> {
  await writeFile(join(dir, 'report.html'), renderHtml(report, extras));
  const png = tinyPng();
  for (const path of screenshotPaths(report)) {
    const file = join(dir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, png);
  }
  return dir;
}
