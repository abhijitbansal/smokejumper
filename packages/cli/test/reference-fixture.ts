import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Finding, Report } from '@smokejumper/core';
import type { PreviousRun, ReportExtras, RouteSpecFacts } from '@smokejumper/report';
import { catchAllReport } from './report-fixture';

/** The reference reports (D321): four files copied from real runs of `fixtures/buggy-shop`, and two built in code. */
export const REFERENCE_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'reference');

export const REFERENCE_NAMES = ['buggy-shop', 'buggy-shop-pass', 'v02', 'catch-all', 'catch-all-4-widths'] as const;
export type ReferenceName = (typeof REFERENCE_NAMES)[number];

/** The id every committed file of `buggy-shop` and both catch-all reports carry: a real run id may name the computer that made it, and the repository is public. */
export const REFERENCE_RUN_ID = '20261219-120000-reference-a1b2';
/** The id the 0.2 run was made with (the 0.2 shape has no computer name in it). */
export const V02_RUN_ID = '20261219-054626-4012';

/** What `run.git` and `run.app` hold in `buggy-shop` and `buggy-shop-pass`, in place of the commit, branch and app version of the computer that made the files. */
export const REFERENCE_GIT = { commit: '0123456789abcdef0123456789abcdef01234567', branch: 'main', dirty: true, changedFiles: 3 } as const;
export const REFERENCE_APP = { version: '1.4.2', source: 'package.json' } as const;

/** A commit whose uncommitted changes git did not give in time (p6 round 2). */
export const REFERENCE_GIT_UNREAD = { commit: REFERENCE_GIT.commit, branch: 'main', dirty: null, changedFiles: null } as const;

/** `report` with `run.git = REFERENCE_GIT_UNREAD` and `run.gitReason = 'timeout'`; every other key as it is. A new object. */
export function withUnreadDirty(report: Report): Report {
  return { ...report, run: { ...report.run, git: { ...REFERENCE_GIT_UNREAD }, gitReason: 'timeout' } };
}

// Hostile text is built from parts at run time, so no literal of the repository holds markup or a secret shape (D283).
const SCRIPT = ['<script>', 'alert(1)', '</script>'].join('');
const IMG = ['<img src=x ', 'onerror=alert(1)>'].join('');
const JS_URL = ['javascript', ':alert(1)'].join('');
const DATA_PATH = ['data:image/svg+xml', ',<svg onload=alert(1)>'].join('');
const HOSTILE_BRANCH = ['<img src=x ', 'onerror=1>'].join('');

/** The run the reference reports were "compared with" (D337): a real-looking ref, written out so the page holds the section without a second run on disk. */
export const REFERENCE_PREVIOUS_REF = '20261218-120000-reference-c3d4';
const REFERENCE_PREVIOUS_STARTED = '2026-12-18T12:00:00.000Z';

/** Two worse pages of the buggy-shop run, one by LCP and one by size and LCP, and a count of the rest. */
function buggyShopPrevious(): PreviousRun {
  return {
    ref: REFERENCE_PREVIOUS_REF, startedAt: REFERENCE_PREVIOUS_STARTED, how: 'command-and-base-url', compared: 54, worseTotal: 2, newPages: 1, gonePages: 0,
    worse: [
      { route: '/checkout', path: '/checkout', viewport: 375, lcpMs: { current: 2100, previous: 1500, delta: 600 }, transferBytes: null, flags: ['regression-lcp'] },
      {
        route: '/cart', path: '/cart', viewport: 1440, lcpMs: { current: 3100, previous: 2000, delta: 1100 },
        transferBytes: { current: 1_468_006, previous: 1_078_886, delta: 389_120 }, flags: ['regression-lcp', 'regression-transfer'],
      },
    ],
  };
}

/** The catch-all one: its one route, with markup in the path of a page (a stored report is input). */
function catchAllPrevious(): PreviousRun {
  return {
    ref: REFERENCE_PREVIOUS_REF, startedAt: REFERENCE_PREVIOUS_STARTED, how: 'group', compared: 118, worseTotal: 2, newPages: 2, gonePages: 1,
    worse: [
      { route: CATCH_ALL_ROUTE, path: `/p/${IMG}`, viewport: 375, lcpMs: { current: 4200, previous: 2500, delta: 1700 }, transferBytes: null, flags: ['regression-lcp'] },
      {
        route: CATCH_ALL_ROUTE, path: '/p/007', viewport: 1440, lcpMs: null,
        transferBytes: { current: 3_145_728, previous: 1_048_576, delta: 2_097_152 }, flags: ['regression-transfer'],
      },
    ],
  };
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(join(REFERENCE_DIR, file), 'utf8')) as T;
}

const CATCH_ALL_ROUTE = '/[[...path]]';
const CATCH_ALL_URL = (n: number): string => `http://localhost:3100/p/${String(n).padStart(3, '0')}`;

function catchAllFinding(i: number, over: Partial<Finding>): Finding {
  const id = `r${String(i).padStart(11, '0')}`;
  return {
    id,
    fingerprint: id.padEnd(64, 'e'),
    groupKey: id.padEnd(64, 'f'),
    source: 'perf',
    severity: 'medium',
    status: 'new',
    gating: false,
    route: CATCH_ALL_ROUTE,
    url: CATCH_ALL_URL(1),
    viewports: [375, 1440],
    message: 'x',
    evidence: {},
    ...over,
  };
}

/** One finding of each slow kind (p2): over the fail limit, over the warn limit, a request that never finished, and a request to another site. */
function slowFindings(firstNumber: number): Finding[] {
  const base: Partial<Finding> = { source: 'perf', viewports: [375, 1440], url: CATCH_ALL_URL(4), evidence: {} };
  return [
    catchAllFinding(firstNumber, {
      ...base, severity: 'high', gating: true, message: 'Page took 12.0 s to load (over 10 s)',
      details: { ruleId: 'slow-load', actual: 12010, threshold: 10000, unit: 'ms', band: 'fail', devServer: false },
    }),
    catchAllFinding(firstNumber + 1, {
      ...base, message: 'GET /api/items took 7.0 s (over 5 s)',
      details: { ruleId: 'slow-request', actual: 7013, threshold: 5000, unit: 'ms', url: 'http://localhost:3100/api/items', band: 'warn', devServer: false },
    }),
    catchAllFinding(firstNumber + 2, {
      ...base, message: 'GET /api/stream did not finish within 10 s',
      details: { ruleId: 'slow-request', actual: 10500, threshold: 10000, unit: 'ms', url: 'http://localhost:3100/api/stream', band: 'warn', pending: true, devServer: false },
    }),
    catchAllFinding(firstNumber + 3, {
      ...base, message: 'GET https://cdn.example.test/lib.js took 12.0 s (over 5 s; another site, so it does not fail the run)',
      details: { ruleId: 'slow-request', actual: 12000, threshold: 5000, unit: 'ms', url: 'https://cdn.example.test/lib.js', band: 'warn', devServer: false },
    }),
  ];
}

function catchAllFindings(): Finding[] {
  const grouped = Array.from({ length: 5 }, (_, i) => CATCH_ALL_URL(3 + i));
  return [
    // one finding grouped over several URLs; one of them is a `javascript:` URL, as a stored report may hold anything
    catchAllFinding(1, {
      source: 'overflow', severity: 'high', gating: true, url: CATCH_ALL_URL(3), urls: [...grouped, JS_URL],
      message: `Text is clipped horizontally ${SCRIPT}`, selector: `main > ${IMG}`,
      evidence: { screenshot: DATA_PATH, trace: JS_URL, requestLog: `requests/${SCRIPT}.json`, specFile: `smokejumper/specs/${IMG}.md`, specLine: 3 },
    }),
    catchAllFinding(2, {
      source: 'console', severity: 'medium', gating: false, url: CATCH_ALL_URL(7), viewports: [1440],
      message: `Uncaught TypeError: ${SCRIPT}`, request: { method: 'GET', url: `http://localhost:3100/api/${SCRIPT}`, status: 500 },
      evidence: { screenshot: 'screenshots/p-7@1440.png' },
    }),
    ...slowFindings(3),
  ];
}

/** `richReport()`'s parts that a crawl of one pattern route does not have are left as they are: the page only has to render them. */
function catchAllBase(widths: number[]): Report {
  const base = catchAllReport({ urls: 60, findingAt: 3, widths });
  const findings = catchAllFindings();
  const gating = findings.filter((f) => f.gating).length;
  return {
    ...base,
    run: {
      id: REFERENCE_RUN_ID, runName: null, mode: 'crawl', command: 'crawl', startedAt: base.run.startedAt, durationMs: base.run.durationMs,
      baseURL: base.run.baseURL, devServer: true, judge: 'advisory',
      safety: { skippedPaths: ['/logout', `/account/${SCRIPT}`], more: 3 },
      crawlAuth: `user ${SCRIPT}`,
      crawl: { maxPages: 60, moreFound: 140 },
    },
    summary: {
      ...base.summary, exitCode: gating > 0 ? 1 : 0, pages: base.pages.length, findings: findings.length, gating,
      new: findings.length, baseline: 0, suppressed: 0,
    },
    // a page of a crawl of this size has no screenshot: the report holds none, so no page links to one
    pages: base.pages.map(({ screenshot: _screenshot, screenshotFull: _screenshotFull, ...page }) => page),
    findings,
    warnings: [...base.warnings, `${SCRIPT} on ${JS_URL}`],
  };
}

function catchAllReview(): NonNullable<Report['review']> {
  const urls = [CATCH_ALL_URL(1), CATCH_ALL_URL(2), CATCH_ALL_URL(3), CATCH_ALL_URL(4)];
  return {
    reviewer: { model: `claude-haiku-5-5 ${SCRIPT}`, harness: 'claude-code' },
    ingestedAt: '2026-12-13T10:20:00.000Z',
    kind: 'pages',
    findings: [
      {
        route: CATCH_ALL_ROUTE, url: CATCH_ALL_URL(2), viewport: 375, category: 'wording', severity: 'medium', confidence: 'high',
        title: `Heading says ${SCRIPT}`, detail: `The heading reads ${IMG}`, evidence: `heading of ${JS_URL}`, suggestion: `Say ${SCRIPT}`,
      },
      {
        route: CATCH_ALL_ROUTE, category: 'layout', severity: 'low', confidence: 'medium',
        title: 'Cards are uneven', detail: 'The cards of the product list have different heights.', evidence: 'the third card is taller than the others',
      },
    ],
    coverage: {
      offered: [{ route: CATCH_ALL_ROUTE, urls }],
      widths: [375],
      runWidths: [375, 1440],
      notReviewable: ['/checkout', IMG],
      leftOut: ['/members', SCRIPT],
      leftOutMore: 3,
      // the reviewer's own list of what it looked at: a route with markup, and a URL that is not a URL
      reviewed: [
        { route: IMG, url: JS_URL, viewports: [375] },
        { route: CATCH_ALL_ROUTE, url: CATCH_ALL_URL(2), viewports: [375] },
        { route: CATCH_ALL_ROUTE, url: CATCH_ALL_URL(1) },
      ],
    },
    judgments: [{ specId: 'checkout', route: '/checkout', invariant: `The total is ${SCRIPT}`, verdict: 'unsure', reason: `Cannot tell ${IMG}`, evidence: JS_URL }],
  };
}

/** The extras of `catch-all`: one spec fact for its route at the limits of the spec fields, with markup in the free text. */
function catchAllExtras(): ReportExtras {
  const summary = `${IMG} ${'A page that serves any path of the shop. '.repeat(40)}`.slice(0, 1000);
  const tags = Array.from({ length: 10 }, (_, i) => `tag-${i}-`.padEnd(32, 'x'));
  const fact: RouteSpecFacts = {
    route: CATCH_ALL_ROUTE, purpose: `Serve any path ${SCRIPT}`, summary, criticality: 'high', tags,
    reviewed: { at: '2026-11-20', model: `reference-model ${SCRIPT}`, harness: `reference-harness ${SCRIPT}` },
  };
  return { specs: [fact] };
}

function catchAll(): { report: Report; extras: ReportExtras } {
  const base = catchAllBase([375, 1440]);
  return {
    report: {
      ...base,
      run: { ...base.run, git: null, gitReason: 'not-a-repo', app: { version: '2.14.0', source: 'ai' } },
      review: catchAllReview(),
    },
    extras: { ...catchAllExtras(), previous: catchAllPrevious() },
  };
}

function catchAll4Widths(): { report: Report; extras: ReportExtras } {
  const base = catchAllBase([320, 375, 768, 1440]);
  const { review: _review, ...rest } = base;
  return {
    report: {
      ...rest,
      run: { ...base.run, git: { commit: REFERENCE_GIT.commit, branch: HOSTILE_BRANCH, dirty: false, changedFiles: 0 } },
      reviewStatus: { state: 'not-run', reason: 'unattended', recordedAt: '2026-12-13T10:20:00.000Z' },
    },
    extras: { specs: [{ route: CATCH_ALL_ROUTE, purpose: 'Serve any path.', criticality: 'low', reviewed: { at: '2026-12-01', model: 'reference-model' } }] },
  };
}

/**
 * `buggy-shop`, `buggy-shop-pass` and `v02` are read from the committed files; the two catch-all reports are built in code.
 *
 * `catch-all`: catchAllReport({ urls: 60, findingAt: 3, widths: [375, 1440] }) plus: findings grouped over several URLs,
 * run.safety, run.crawl, run.crawlAuth, one finding of each slow kind (fail, warn, pending, another site), a review with
 * coverage, variants and a reviewer-reported list, and hostile strings in every free-text field. No page has a screenshot
 * path. `catch-all-4-widths`: the same at [320, 375, 768, 1440] with reviewStatus and no review.
 * A new object on each call.
 */
export function referenceReport(name: ReferenceName): { report: Report; extras: ReportExtras } {
  switch (name) {
    case 'buggy-shop':
      // the committed extras file has no `previous`: it is made from a run on disk, so the reference adds one here
      return { report: readJson<Report>('buggy-shop.report.json'), extras: { ...readJson<ReportExtras>('buggy-shop.extras.json'), previous: buggyShopPrevious() } };
    case 'buggy-shop-pass':
      return { report: readJson<Report>('buggy-shop-pass.report.json'), extras: { ...readJson<ReportExtras>('buggy-shop.extras.json'), previous: { none: 'no-earlier-run' } } };
    case 'v02':
      return { report: readJson<Report>('v02.report.json'), extras: {} };
    case 'catch-all':
      return catchAll();
    case 'catch-all-4-widths':
      return catchAll4Widths();
  }
}
