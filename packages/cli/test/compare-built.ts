import { buildReport, type FlowResult, type PageResult, type RawFinding, type Report, type RequestLogEntry, type RunConfig, type RunOutcome } from '@smokejumper/core';
import { DEFAULT_PERF, type PerfBudgets, type PerfThresholds } from '@smokejumper/spec';
import { auditBudgets, auditRequests, slowLoadIssue, type PerfIssue } from '../../checks/src/perf-audits';
import { recordOf } from '../src/compare/record';
import { compareRuns, type Comparison } from '../src/compare/rule';
import { ALL_CHECKS } from './compare-fixture';

/**
 * Reports made the way a run makes them: the real perf audits over a request log, `buildReport` for the findings, and the digest
 * (`recordOf`) read from the report, never written by hand. A test that holds a `measured` of its own proves the rule against the
 * test's idea of the digest; one that starts here proves it against what a run writes.
 */
export const BASE = 'http://localhost:3000';

export interface BuiltRequest {
  /** an address of the app (`/api/x`) or a full one (`http://api.test/x`) */
  url: string;
  ms: number;
  method?: string;
}

/** One page pass of a run: the route, the width, and what the page loaded and took. */
export interface BuiltPage {
  route: string;
  w: number;
  /** the address of the page when it is not the route */
  path?: string;
  /** how long the page took to load; absent: no slow-load is measured */
  loadMs?: number;
  reqs?: BuiltRequest[];
  /** findings of another check on this pass, as the check wrote them */
  raws?: Array<Partial<RawFinding> & { target: string }>;
  /** the spec the pass is of; a page of a spec has `specId` in the report */
  specId?: string;
  kind?: 'page' | 'flows';
  skipped?: boolean;
  /** a dark pass, and what was found on it (D572) */
  colorScheme?: 'dark';
  /** the rules or checks whose findings of this pass are not all there */
  capped?: string[];
  /** what the pass left undone: a check that did not finish, or `links` for the unread links of a start page */
  incomplete?: string[];
  /** the budgets the pass was judged by; with `lcpMs` over them the real audit makes the finding */
  budgets?: PerfBudgets;
  lcpMs?: number;
}

export interface BuiltOptions {
  base?: string;
  perf?: Partial<PerfThresholds>;
  apiOrigins?: string[];
  flows?: FlowResult[];
  config?: RunConfig;
  checks?: readonly string[];
  rulesOff?: readonly string[];
}

const entryOf = (r: BuiltRequest, base: string): RequestLogEntry => ({
  method: r.method ?? 'GET',
  url: r.url.startsWith('http') ? r.url : base + r.url,
  resourceType: 'fetch',
  phase: 'load',
  status: 200,
  ms: r.ms,
});

/** What the perf check writes of an issue (`toFinding` of the check): the target and the details are the audit's own. */
function rawOf(issue: PerfIssue): RawFinding {
  return {
    checkId: 'perf',
    severity: issue.severity,
    gating: issue.gates === true,
    message: issue.message,
    target: issue.target,
    details: {
      ruleId: issue.ruleId,
      actual: issue.actual,
      threshold: issue.threshold,
      unit: issue.unit,
      ...(issue.url === undefined ? {} : { url: issue.url }),
      ...(issue.band === undefined ? {} : { band: issue.band }),
      devServer: false,
    },
  };
}

type Raw = RunOutcome['findings'][number];

function rawsOf(p: BuiltPage, base: string, o: BuiltOptions): Raw[] {
  const where = { route: p.route, url: base + (p.path ?? p.route), viewport: p.w, evidence: {}, ...(p.specId === undefined ? {} : { specId: p.specId }), ...(p.colorScheme === undefined ? {} : { colorScheme: p.colorScheme }) };
  if (p.skipped === true) return [];
  const thresholds: PerfThresholds = { ...DEFAULT_PERF, ...o.perf };
  const log = (p.reqs ?? []).map((r) => entryOf(r, base));
  const issues = auditRequests(log, { origin: base, apiOrigins: o.apiOrigins ?? [], devServer: false, thresholds, longRequests: [] });
  const load = p.loadMs === undefined ? null : slowLoadIssue(p.loadMs, thresholds);
  const over = p.budgets === undefined ? [] : auditBudgets(p.budgets, { lcpMs: p.lcpMs ?? null, cls: 0, transferBytes: 0, requests: 0 });
  const perf = [...issues, ...(load === null ? [] : [load]), ...over].map((issue) => ({ ...rawOf(issue), ...where }));
  const others = (p.raws ?? []).map((r) => ({ checkId: 'console' as const, severity: 'high' as const, gating: true, message: r.target, ...where, ...r }));
  return [...perf, ...others];
}

function pageOf(p: BuiltPage, base: string): PageResult {
  return {
    route: p.route,
    url: base + (p.path ?? p.route),
    viewport: p.w,
    kind: p.kind ?? 'page',
    status: 200,
    durationMs: 1,
    metrics: {},
    ...(p.specId === undefined ? {} : { specId: p.specId }),
    ...(p.colorScheme === undefined ? {} : { colorScheme: p.colorScheme }),
    ...(p.skipped === true ? { skipped: 'time' as const } : {}),
    ...(p.capped === undefined ? {} : { capped: p.capped }),
    ...(p.incomplete === undefined ? {} : { incomplete: p.incomplete }),
  };
}

/** The report of a run that loaded these pages, with every check on unless `checks` says otherwise. */
export function built(id: string, pages: readonly BuiltPage[], o: BuiltOptions = {}): Report {
  const base = o.base ?? BASE;
  const outcome: RunOutcome = {
    pages: pages.map((p) => pageOf(p, base)),
    findings: pages.flatMap((p) => rawsOf(p, base, o)),
    flows: o.flows ?? [],
    judgments: [],
    judgeInputs: [],
    warnings: [],
    startedAt: '2026-12-21T09:00:00.000Z',
    durationMs: 1,
    budgetExhausted: false,
    looked: { checks: [...(o.checks ?? ALL_CHECKS)], rulesOff: [...(o.rulesOff ?? [])] },
  };
  const meta = { toolVersion: '0.4.0', runId: id, mode: 'run' as const, baseURL: base, devServer: false, judge: 'off' as const, modelCalls: 0, costUsd: 0, ...(o.config === undefined ? {} : { config: o.config }) };
  return buildReport(outcome, meta, { baseline: null, specs: [] });
}

/** The comparison of two built reports, through the digest of each. */
export const compareBuilt = (then: Report, now: Report): Comparison => compareRuns(recordOf(then), recordOf(now));

/** A list of problems, told as the route and the message of each finding of each. */
export const named = (lists: Comparison['fresh']): string[] => lists.flatMap((p) => p.findings.map((f) => `${f.route} ${f.message}`)).sort();

/** The lists of a comparison, by name; the counts as numbers. */
export const shape = (c: Comparison) => ({
  fresh: named(c.fresh),
  fixed: named(c.fixed),
  failsNow: named(c.nowGating),
  still: c.still,
  unseen: c.unseen,
  notChecked: c.notChecked,
  notCompared: c.notCompared,
});

export const THEN = '20261220-090000-aaaa';
export const NOW = '20261221-090000-bbbb';
