import type { Finding, PageResult, Report } from '@smokejumper/core';
import type { NetworkCall, NetworkPage, PreviousPage, PreviousRun, ReportExtras, RouteSpecFacts } from '../src/html/extras';
import { PERF, tab } from './helpers';

/** What `crawlReport()` holds: a crawl of 300 routes at three widths, the largest report the page must carry in under 10 MiB (D361). */
export const CRAWL_ROUTES = 300;
export const CRAWL_WIDTHS = [375, 768, 1440] as const;
const GATING_GROUPS = 100;
const ADVISORY_GROUPS = 100;
const ADVISORY_ROUTES_PER_GROUP = 3;

const routeOf = (i: number): string => `/catalogue/item-${i}`;
const keyOf = (i: number, width: number): string => `catalogue_item-${i}@${width}`;
const hex = (prefix: string, i: number): string => `${prefix}${String(i).padStart(11, '0')}`;

function pagePass(i: number, width: number): PageResult {
  const key = keyOf(i, width);
  return {
    route: routeOf(i), url: `http://localhost:3100${routeOf(i)}`, viewport: width, kind: 'page', status: 200, durationMs: 900,
    metrics: { lcpMs: 900 + (i % 7) * 100, cls: 0.01 * (i % 5), inpMs: 80, ttfbMs: 40 },
    screenshot: `screenshots/${key}.png`, screenshotFull: `screenshots/${key}-full.png`, trace: `traces/${key}.zip`, requestLog: `requests/${key}.json`,
  };
}

/** One `overflow` finding on its own route, seen at every width: a 120-character message, a 40-character selector and the three evidence files. */
function gatingFinding(i: number): Finding {
  const id = hex('g', i);
  const key = keyOf(i, CRAWL_WIDTHS[0]);
  return {
    id, fingerprint: id.padEnd(64, 'a'), groupKey: id.padEnd(64, 'b'), source: 'overflow', severity: 'high', status: 'new', gating: true,
    route: routeOf(i), url: `http://localhost:3100${routeOf(i)}`, viewports: [...CRAWL_WIDTHS],
    message: `Text is clipped horizontally by div.product-card (content is ${400 + i}px wide in a 343px box)`.padEnd(120, '.'),
    // the number stays inside the 40 characters: 100 groups with one selector would read as one defect (D447)
    selector: `main > ul.product-grid > li.card-${i}`.padEnd(40, '_').slice(0, 40),
    evidence: { screenshot: `screenshots/${key}.png`, trace: `traces/${key}.zip`, requestLog: `requests/${key}.json` },
  };
}

/** One `large-js` advice on one of three routes that share a `groupKey`. */
function advisoryFinding(group: number, member: number): Finding {
  const i = group * ADVISORY_ROUTES_PER_GROUP + member;
  const id = hex('p', i);
  const key = keyOf(i, CRAWL_WIDTHS[0]);
  return {
    id, fingerprint: id.padEnd(64, 'c'), groupKey: hex('q', group).padEnd(64, 'd'), source: 'perf', severity: 'low', status: 'new', gating: false,
    route: routeOf(i), url: `http://localhost:3100${routeOf(i)}`, viewports: [CRAWL_WIDTHS[0]],
    message: `Large JavaScript: /static/chunk-${group}.js transfers 412 KB`,
    evidence: { requestLog: `requests/${key}.json` },
    details: { ruleId: 'large-js', actual: 421_888, threshold: 307_200, unit: 'bytes' },
  };
}

/** A crawl of 300 routes at 375, 768 and 1440: 100 gating groups, 100 advisory `perf` groups of 3 findings on 3 routes, exit 1. */
export function crawlReport(): Report {
  const findings: Finding[] = [
    ...Array.from({ length: GATING_GROUPS }, (_, i) => gatingFinding(i)),
    ...Array.from({ length: ADVISORY_GROUPS }, (_, g) => Array.from({ length: ADVISORY_ROUTES_PER_GROUP }, (_, m) => advisoryFinding(g, m))).flat(),
  ];
  const pages = Array.from({ length: CRAWL_ROUTES }, (_, i) => CRAWL_WIDTHS.map((width) => pagePass(i, width))).flat();
  return {
    schemaVersion: 1,
    tool: { name: 'smokejumper', version: '0.2.0' },
    run: { id: '20261214-101500-a1b2', mode: 'crawl', startedAt: '2026-12-14T10:15:00.000Z', durationMs: 648_000, baseURL: 'http://localhost:3100', devServer: false, judge: 'off' },
    summary: {
      exitCode: 1, pages: pages.length, findings: findings.length, gating: GATING_GROUPS, new: findings.length, baseline: 0, suppressed: 0,
      flows: { passed: 0, healed: 0, failed: 0, skipped: 0 }, judgments: { pass: 0, fail: 0, unsure: 0, skipped: 0 },
      modelCalls: 0, costUsd: 0, budgetExhausted: false,
    },
    pages, findings, flows: [], judgments: [], newRoutes: [], warnings: [],
  };
}

/** The longest call path the summary keeps (`callPath` caps it at 120 characters). */
const CALL_PATH_CHARS = 120;

const call = (n: number): NetworkCall => ({ method: 'GET', path: `/static/chunks/vendor-${n}.js`.padEnd(CALL_PATH_CHARS, 'x').slice(0, CALL_PATH_CHARS), status: 200, ms: 900 - n * 100, transferBytes: 200_000 - n * 10_000 });
/** The longest texts of a failed call the CLI keeps: a path of 300 characters, a type of 30 and an error text of 200. */
const FAILED_PATH_CHARS = 300;
/**
 * A failed call with no status (a network-level failure), the worst the renderer shows: its path holds `&`, which `escapeHtml`
 * writes as `&amp;` (5 bytes), and its error is one the page does not know, so the reason repeats it.
 */
const failedCall = (n: number): NetworkCall => ({
  method: 'GET', path: `/api/catalogue?page=${n}&sort=price&limit=50&filter=in-stock`.padEnd(FAILED_PATH_CHARS, 'y').slice(0, FAILED_PATH_CHARS),
  resourceType: 'x'.repeat(30), failure: 'net::ERR_SOMETHING'.padEnd(200, 'z'), ms: 240, transferBytes: 0,
});

/** The most failed calls of a pass, the most the whole page lists, and so how many of the 900 passes can list 25: one call each is kept, 100 are left. */
const FAILED_PER_PASS = 25;
const LISTED_MAX = 1000;
const listedFor = (pass: number): number => {
  const left = LISTED_MAX - CRAWL_ROUTES * CRAWL_WIDTHS.length - pass * (FAILED_PER_PASS - 1);
  return 1 + Math.max(0, Math.min(FAILED_PER_PASS - 1, left));
};

/**
 * The extras of `crawlReport()`: one network page per pass, a 100-character purpose for every route and the page weight setting.
 * Worst case of what the CLI can compute: every pass fails 25 calls and holds the 3 slowest, and lists as many of the failed
 * ones as the cap of 1,000 over the whole page leaves it, each with the longest texts the CLI keeps.
 */
export function crawlExtras(): ReportExtras {
  const pages: NetworkPage[] = [];
  Array.from({ length: CRAWL_ROUTES }, (_, i) => i).forEach((i) => {
    CRAWL_WIDTHS.forEach((width) => {
      pages.push({
        route: routeOf(i), viewport: width, requestLog: `requests/${keyOf(i, width)}.json`, requests: 40, transferBytes: 800_000,
        failedCount: FAILED_PER_PASS, failed: Array.from({ length: listedFor(pages.length) }, (_, n) => failedCall(n)),
        slowest: [call(0), call(1), call(2)],
        thirdParty: { requests: 5, transferBytes: 100_000, share: 0.125 },
      });
    });
  });
  return {
    network: { pages, notAnalyzed: [] },
    specs: Array.from({ length: CRAWL_ROUTES }, (_, i) => specFact(i)),
    perf: PERF,
    previous: crawlPrevious(),
  };
}

/** The most the Performance tab says about the previous run: 20 worse pages (the cap), each with both changes and a 120-character path, and the counts of the rest. */
export const PREVIOUS_ROWS = 20;
function crawlPrevious(): PreviousRun {
  const worse: PreviousPage[] = Array.from({ length: PREVIOUS_ROWS }, (_, i) => ({
    route: routeOf(i),
    path: `${routeOf(i)}?page=${i}&sort=price&filter=in-stock`.padEnd(CALL_PATH_CHARS, 'q').slice(0, CALL_PATH_CHARS),
    viewport: CRAWL_WIDTHS[i % CRAWL_WIDTHS.length] as number,
    lcpMs: { current: 3100 + i, previous: 1500, delta: 1600 + i },
    transferBytes: { current: 2_500_000 + i, previous: 1_200_000, delta: 1_300_000 + i },
    flags: ['regression-lcp', 'regression-transfer'],
  }));
  return { ref: 'pr-42/20261218-101500-a1b2', startedAt: '2026-12-18T10:15:00.000Z', how: 'group', compared: CRAWL_ROUTES * CRAWL_WIDTHS.length - 5, worseTotal: 25, worse, newPages: 3, gonePages: 2 };
}

/**
 * The tags of the specs: ten of 32 characters, the same ten on every route. A report with a different set of ten on each of the
 * 300 routes would have 3000 filter controls; a vocabulary of tags is shared, so the worst case of a row is its own ten.
 */
const SPEC_TAGS = Array.from({ length: 10 }, (_, n) => `tag-${n}-`.padEnd(32, 'x'));

/** The spec fact of a route at the limits of the spec fields (p5): a 1000-character summary, ten tags of 32 characters, `high`, and a `reviewed` of a 100-character harness and a 200-character model, fresh against the run (the row prints the harness). */
function specFact(i: number): RouteSpecFacts {
  return {
    route: routeOf(i),
    purpose: `Show catalogue item ${i} with its photos, its price and the button that adds it to the cart.`.padEnd(100, '.').slice(0, 100),
    summary: `A catalogue page that shows item ${i}. `.repeat(40).slice(0, 1000),
    criticality: 'high',
    tags: SPEC_TAGS,
    reviewed: { at: '2026-12-10', harness: 'h'.repeat(100), model: 'm'.repeat(200) },
  };
}

/** The size of one tab section in KiB: its UTF-8 bytes over 1024. */
export function tabKb(html: string, id: string): number {
  return Buffer.byteLength(tab(html, id), 'utf8') / 1024;
}

/** The limit of the whole report of the 300-route crawl: 10 MiB (owner ruling, D361). */
export const REPORT_LIMIT_BYTES = 10 * 1024 * 1024;

/**
 * The share of each tab of the 300-route crawl, in KiB. D361 dropped the per-tab shares: each tab may be as large as the
 * whole report, so only `REPORT_LIMIT_BYTES` binds. The tab tests stay as regression guards at that limit.
 */
const TAB_LIMIT_KB = REPORT_LIMIT_BYTES / 1024;
export const TAB_BUDGET_KB = { overview: TAB_LIMIT_KB, findings: TAB_LIMIT_KB, performance: TAB_LIMIT_KB, routes: TAB_LIMIT_KB, network: TAB_LIMIT_KB } as const;
