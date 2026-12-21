import { defaultChecks } from '@smokejumper/checks';
import { fixCounts, lookedOf, redactText, type Finding, type PageResult, type Report } from '@smokejumper/core';
import { levelOf, type Level } from '@smokejumper/report';
import { withoutQuery } from '../provenance/shown';

/** The verdict a run prints: exit 0 PASS, exit 1 FAIL, any other INCOMPLETE. */
export type Verdict = 'PASS' | 'FAIL' | 'INCOMPLETE';

/** The most characters of a finding message the digest keeps (`COMPARE_MESSAGE_MAX` of the page); the digest is cut after redaction. */
export const DIGEST_MESSAGE_MAX = 200;
/** `findings[].urls` lists at most this many addresses: a finding that lists this many has been cut (D311). */
export const FINDING_URLS_MAX = 20;
/** The most characters of any other text a digest keeps: it is shown in a table cell and a terminal line. */
const DIGEST_TEXT_MAX = 300;
const COMMIT_SHOWN = 7;

/** One finding of a run, reduced to what a comparison reads. Every text is redacted and cut. */
export interface FindingRec {
  fingerprint: string;
  /** `groupKey`; the fingerprint for a report that has none (the finding is a problem of its own) */
  groupKey: string;
  id: string;
  source: string;
  route: string;
  /** `details.ruleId` */
  rule: string | null;
  /** `details.subject`: the part of a rule that has parts (`missing-headers`) */
  subject: string | null;
  /** `details.flowId`, for a finding of source `flow` */
  flowId: string | null;
  /** what a finding with a limit band (`details.band`: warn or fail) measured: the path of a request, `''` for the page itself; null for any other */
  measured: string | null;
  /** the paths (`pathname + search`) the finding was seen at: `url` and `urls` */
  paths: readonly string[];
  /** the finding lists as many addresses as the report keeps: it may have been seen at more */
  pathsCut: boolean;
  viewports: readonly number[];
  severity: Finding['severity'];
  status: Finding['status'];
  gating: boolean;
  suppressed: boolean;
  message: string;
  /** a11y findings of the rule past the cap were dropped (`details.omittedNodes`) */
  omitted: boolean;
}

/** One page pass of a run. `ok`: the document answered 2xx or 3xx. */
export interface PageRec {
  route: string;
  path: string;
  viewport: number;
  kind: 'page' | 'flows';
  skipped: boolean;
  ok: boolean;
  /** the checks that did not finish here */
  unfinished: readonly string[];
  /** the rules and checks whose findings here are not all there */
  capped: readonly string[];
  lcpMs: number | null;
  cls: number | null;
  inpMs: number | null;
  /** relative to the run folder: only the comparison with one named run opens it */
  requestLog: string | null;
}

export interface FlowRec {
  route: string;
  flowId: string;
  viewport: number;
  /** passed, healed or failed: the flow ran to its end. skipped-budget, skipped-no-model and error did not. */
  finished: boolean;
}

/**
 * What a comparison keeps of a report: the digest. Made once per run (`recordOf`), so that a scan holds one report at a time and
 * keeps only this. `recorded`: the report has `run.looked`; without it the default checks are assumed (`looked`).
 */
export interface RunRec {
  runId: string;
  /** `<name>/<id>` or `<id>`: what `report` and `review` take */
  ref: string;
  name: string | null;
  command: string;
  baseURL: string;
  startedAt: string;
  toolVersion: string;
  verdict: Verdict;
  devServer: boolean;
  crawlAuth: string | null;
  httpAccess: boolean;
  commit: string | null;
  branch: string | null;
  recorded: boolean;
  looked: { checks: ReadonlySet<string>; rulesOff: ReadonlySet<string> };
  pages: readonly PageRec[];
  flows: readonly FlowRec[];
  findings: readonly FindingRec[];
  /** `summary.pages` */
  pageCount: number;
  /** `fixCounts`: the terminal's Must fix and Should fix */
  must: number;
  should: number;
  /** the settings of `run.config` by key, as text; null when the run stored none */
  settings: ReadonlyMap<string, string> | null;
}

const cut = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
const safe = (text: string, max = DIGEST_TEXT_MAX): string => cut(redactText(text), max);
const isOk = (status: number | null): boolean => status !== null && status >= 200 && status < 400;

/** `pathname + search` of an address, the identity of a page across runs (as `passId` reads it); the route when it does not parse. */
export function pathOf(url: string, route: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search;
  } catch {
    return route;
  }
}

const verdictOf = (exitCode: number): Verdict => (exitCode === 0 ? 'PASS' : exitCode === 1 ? 'FAIL' : 'INCOMPLETE');
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The band is part of the fingerprint, so that an accepted warning never covers a failure: what was measured tells that two bands are one problem. */
function measuredOf(f: Finding): string | null {
  if (text(f.details?.band) === null) return null;
  const url = text(f.details?.url);
  return url === null ? '' : safe(pathOf(url, url).split('?')[0] ?? '');
}

function findingRec(f: Finding): FindingRec {
  const omitted = f.details?.omittedNodes;
  const urls = f.urls ?? [];
  const paths = [...new Set([f.url, ...urls].map((url) => safe(pathOf(url, f.route))))];
  const rule = text(f.details?.ruleId);
  const subject = text(f.details?.subject);
  const flowId = text(f.details?.flowId);
  return {
    fingerprint: f.fingerprint,
    groupKey: f.groupKey ?? f.fingerprint,
    id: f.id,
    source: f.source,
    route: safe(f.route),
    rule: rule === null ? null : safe(rule),
    subject: subject === null ? null : safe(subject),
    flowId: flowId === null ? null : safe(flowId),
    measured: measuredOf(f),
    paths,
    pathsCut: urls.length >= FINDING_URLS_MAX,
    viewports: f.viewports,
    severity: f.severity,
    status: f.status,
    gating: f.gating,
    suppressed: f.status === 'suppressed',
    message: safe(f.message, DIGEST_MESSAGE_MAX),
    omitted: typeof omitted === 'number' && omitted > 0,
  };
}

const metric = (page: PageResult, key: string): number | null => {
  const value = page.metrics[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

function pageRec(page: PageResult): PageRec {
  return {
    route: safe(page.route),
    path: safe(pathOf(page.url, page.route)),
    viewport: page.viewport,
    kind: page.kind,
    skipped: page.skipped !== undefined,
    ok: isOk(page.status),
    unfinished: page.unfinished ?? page.incomplete ?? [],
    capped: page.capped ?? [],
    lcpMs: metric(page, 'lcpMs'),
    cls: metric(page, 'cls'),
    inpMs: metric(page, 'inpMs'),
    requestLog: page.requestLog === undefined ? null : page.requestLog,
  };
}

/** What a report that has no `run.looked` is assumed to have looked at: every default check, and the rules `--dev-server` leaves out. */
function assumedLooked(report: Report): { checks: ReadonlySet<string>; rulesOff: ReadonlySet<string> } {
  const looked = lookedOf(defaultChecks, { devServer: report.run.devServer });
  return { checks: new Set(looked.checks), rulesOff: new Set(looked.rulesOff) };
}

function settingsOf(report: Report): ReadonlyMap<string, string> | null {
  const config = report.run.config;
  if (config === undefined) return null;
  return new Map(config.settings.map((s) => [s.key, safe(s.value)] as const));
}

/** The place of a run: `<name>/<id>` for a run filed under a group, else `<id>`. */
export const refOf = (report: Pick<Report, 'run'>): string => (report.run.runName ? `${report.run.runName}/${report.run.id}` : report.run.id);

/** The digest of a report: redacted, cut, and nothing of the report kept. Pure. */
export function recordOf(report: Report): RunRec {
  const { run } = report;
  const recorded = run.looked !== undefined;
  const looked = run.looked === undefined ? assumedLooked(report) : { checks: new Set(run.looked.checks), rulesOff: new Set(run.looked.rulesOff) };
  const counts = fixCounts(report);
  return {
    runId: run.id,
    ref: safe(refOf(report)),
    name: run.runName ? safe(run.runName) : null,
    command: run.command ?? run.mode,
    baseURL: safe(withoutQuery(run.baseURL)),
    startedAt: run.startedAt,
    toolVersion: safe(report.tool.version),
    verdict: verdictOf(report.summary.exitCode),
    devServer: run.devServer,
    crawlAuth: run.crawlAuth === undefined ? null : safe(run.crawlAuth),
    httpAccess: run.httpAccess === true,
    commit: run.git ? run.git.commit.slice(0, COMMIT_SHOWN) : null,
    branch: run.git?.branch ? safe(run.git.branch) : null,
    recorded,
    looked,
    pages: report.pages.map(pageRec),
    flows: report.flows.map((f) => ({ route: safe(f.route), flowId: safe(f.flowId), viewport: f.viewport, finished: f.status === 'passed' || f.status === 'healed' || f.status === 'failed' })),
    findings: report.findings.map(findingRec),
    pageCount: report.summary.pages,
    must: counts.mustFix,
    should: counts.shouldFix,
    settings: settingsOf(report),
  };
}

/** The level of a group of findings of one problem, as the page reads a group: any gating member, the best severity, `new` before `baseline` before `suppressed`. */
export function levelOfGroup(members: readonly FindingRec[]): Level {
  const status = members.some((m) => m.status === 'new') ? 'new' : members.some((m) => m.status === 'baseline') ? 'baseline' : 'suppressed';
  const order = ['critical', 'high', 'medium', 'low', 'info'] as const;
  const severity = order.find((s) => members.some((m) => m.severity === s)) ?? 'info';
  return levelOf({ gating: members.some((m) => m.gating), severity, status });
}
