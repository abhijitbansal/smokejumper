import { defaultChecks } from '@smokejumper/checks';
import { lookedOf, normalizeTarget, redactText, type Finding, type PageResult, type Report } from '@smokejumper/core';
import { levelOf, type Level } from '@smokejumper/report';
import { withoutQuery } from '../provenance/shown';
import { isStoredGlob } from './stored-globs';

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
  /**
   * `evidence.specFile`: the file of the spec whose job found it, null for a crawl. A flow id is the id of a flow in a spec, so two
   * specs of one route can have a flow of the same id; a finding does not record the id of its spec, only this file.
   */
  specFile: string | null;
  /**
   * what a finding with a limit band (`details.band`: warn or fail), or a `slow-api` finding (the lowest band of a request), measured:
   * `METHOD host/path?name=*` of a request (the host only when it is not the address of the run, ids, hashes and query values
   * folded as a fingerprint folds them, the names of the query kept), `''` for the page itself; null for any other. The method is
   * read from the start of the message, because `details` does not hold it.
   */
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
  /**
   * The finding is about another origin than the run's own, or its origin is not known (a finding with no address, one that does not
   * parse; a cookie or a server header of a security finding, which names no host). The setting `apiOrigins` decides only such a
   * finding; a request to the page's own origin is judged the same whatever the list holds. See `isOtherOrigin` for what it reads.
   */
  otherOrigin: boolean;
  /** the path (`pathname + search`) a broken link points to, which a run that left it out did not ask for (D412); else null */
  linkPath: string | null;
  /** the whole redacted path (not cut at 300) of every path in `paths` and of `linkPath` that was cut, by the cut one: a glob is matched against the whole path (D412) */
  fullPaths: ReadonlyMap<string, string>;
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
  /** the spec of the flow: a flow is a spec and a flow id, and two specs of one route may use one flow id */
  specId: string;
  flowId: string;
  viewport: number;
  /**
   * passed or healed: every step ran, so the flow ran to its end. A failed flow did not: the step loop stops at the first failed
   * step (`runStepLoop`), so what comes after it was never run. skipped-budget, skipped-no-model and error did not either.
   */
  finished: boolean;
  /**
   * How far the flow got: the steps that passed or healed before the first that did not (all of them for a finished flow); 0 for a
   * flow that failed at its first step or ended in error; null for a flow that never started (skipped-budget, skipped-no-model).
   */
  reached: number | null;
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
  /** `run.mode` is crawl: a crawl applies no `budgets` of a spec */
  crawl: boolean;
  looked: { checks: ReadonlySet<string>; rulesOff: ReadonlySet<string> };
  pages: readonly PageRec[];
  flows: readonly FlowRec[];
  findings: readonly FindingRec[];
  /** `summary.pages` */
  pageCount: number;
  /**
   * The Must fix and Should fix of the page header, in problems: the findings of one group key are one problem, at the level of
   * `levelOfGroup`. The closing box of the terminal counts findings (`fixCounts`); the comparison counts problems everywhere.
   */
  must: number;
  should: number;
  /** the settings of `run.config` by key, as text; null when the run stored none */
  settings: ReadonlyMap<string, string> | null;
  /** `run.screens`: the name and height of each width; empty for a run made before 0.4 */
  screens: ReadonlyArray<Readonly<{ name: string; width: number; height: number }>>;
  /**
   * what the run left out (`run.excluded`, D412); null when it was told to leave nothing out. `partial`: the report does not say
   * all of it (the list of paths is cut, a glob is not one that is matched, or the globs are cut or not stored). `globsRead`: every
   * glob of the run is stored and read here, so the globs alone tell whether a path was left out by one of them
   */
  excluded: { paths: ReadonlySet<string>; globs: readonly string[]; partial: boolean; globsRead: boolean } | null;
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

/** A method is any run of letters: `patch` and `PATCH` are two methods of a server, and `propfind` is one too. */
const METHOD_AT_START = /^([A-Za-z]+) /;

/** The host of an address, or `''` when it is the origin of the run (the check names a host only for another origin). */
function hostOf(url: string, runOrigin: string | null): string {
  try {
    const u = new URL(url);
    return u.origin === runOrigin ? '' : u.host;
  } catch {
    return '';
  }
}

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/** What `details.subject` of an `open-cors` finding says for the page's own origin (`SAME_ORIGIN` of the security audits; a test holds it to that). */
const SAME_ORIGIN_SUBJECT = 'same-origin';

/** The security rules that name a host in `details.subject`: a secret in a URL sent to it, and its open CORS header (`SAME_ORIGIN_SUBJECT` for the page itself). */
function securityOtherOrigin(rule: string | null, subject: string | null, runOrigin: string): boolean {
  if (rule === 'open-cors') return subject !== SAME_ORIGIN_SUBJECT;
  if (rule === 'secret-in-url') return subject === null || subject !== new URL(runOrigin).host;
  return true;
}

/**
 * Whether a finding is about another origin than the run's own. A finding that does not tell is taken to be about another one, so
 * that a change of `apiOrigins` never makes it look fixed. A request says so by `details.url` or `request.url`; a security finding
 * by `details.subject` where it names a host (a cookie or a server header names none). A console finding: the list changes only
 * whether an exception gates, never whether it is reported, so only one that names a script of another origin (`scriptOrigin`) is.
 */
function isOtherOrigin(f: Finding, runOrigin: string | null): boolean {
  if (runOrigin === null) return true;
  if (f.source === 'console') return text(f.details?.scriptOrigin) !== null;
  if (f.source === 'security') return securityOtherOrigin(text(f.details?.ruleId), text(f.details?.subject), runOrigin);
  const address = text(f.details?.url) ?? f.request?.url;
  return address === undefined || originOf(address) !== runOrigin;
}

/**
 * The band is part of the fingerprint, so that an accepted warning never covers a failure: what was measured tells that two bands
 * (and `slow-api`, below both) are one problem. The method and the host are part of it: another one is another request. The text
 * is folded as the fingerprint folds a target (`normalizeTarget`: ids, hashes and query values), so a request that changes its id
 * or its build hash between two runs is the same request; the names of the query stay, so `?users=1` and `?orders=1` are two.
 */
function measuredOf(f: Finding, runOrigin: string | null): string | null {
  if (text(f.details?.band) === null && text(f.details?.ruleId) !== 'slow-api') return null;
  const url = text(f.details?.url);
  if (url === null) return '';
  const method = f.request?.method ?? METHOD_AT_START.exec(f.message)?.[1] ?? '';
  return safe(normalizeTarget(`${method} ${hostOf(url, runOrigin)}${pathOf(url, url)}`));
}

function linkUrlOf(f: Finding): string | null {
  return f.source === 'broken-links' ? text(f.details?.url) : null;
}

/** The whole redacted path, by its cut form, for each path that the digest had to cut. */
function fullPathsOf(pairs: ReadonlyArray<readonly [string, string]>): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const [shortPath, whole] of pairs) if (whole !== shortPath) map.set(shortPath, whole);
  return map;
}

function excludedOf(report: Report): RunRec['excluded'] {
  const excluded = report.run.excluded;
  if (excluded === undefined) return null;
  const globs = excluded.patterns.filter(isStoredGlob);
  const globsRead = (excluded.patternCount ?? 0) === 0 && globs.length === excluded.patterns.length;
  return { paths: new Set(excluded.paths.map((p) => safe(p))), globs, partial: excluded.more > 0 || !globsRead, globsRead };
}

function findingRec(f: Finding, runOrigin: string | null): FindingRec {
  const omitted = f.details?.omittedNodes;
  const urls = f.urls ?? [];
  const whole = [f.url, ...urls].map((url) => [safe(pathOf(url, f.route)), redactText(pathOf(url, f.route))] as const);
  const paths = [...new Set(whole.map(([shortPath]) => shortPath))];
  const linkUrl = linkUrlOf(f);
  const linkWhole = linkUrl === null ? null : ([safe(pathOf(linkUrl, linkUrl)), redactText(pathOf(linkUrl, linkUrl))] as const);
  const rule = text(f.details?.ruleId);
  const subject = text(f.details?.subject);
  const flowId = text(f.details?.flowId);
  const specFile = text(f.evidence?.specFile);
  return {
    fingerprint: f.fingerprint,
    groupKey: f.groupKey ?? f.fingerprint,
    id: f.id,
    source: f.source,
    route: safe(f.route),
    rule: rule === null ? null : safe(rule),
    subject: subject === null ? null : safe(subject),
    flowId: flowId === null ? null : safe(flowId),
    specFile: specFile === null ? null : safe(specFile),
    measured: measuredOf(f, runOrigin),
    paths,
    pathsCut: urls.length >= FINDING_URLS_MAX,
    viewports: f.viewports,
    severity: f.severity,
    status: f.status,
    gating: f.gating,
    suppressed: f.status === 'suppressed',
    message: safe(f.message, DIGEST_MESSAGE_MAX),
    omitted: typeof omitted === 'number' && omitted > 0,
    otherOrigin: isOtherOrigin(f, runOrigin),
    linkPath: linkWhole === null ? null : linkWhole[0],
    fullPaths: fullPathsOf(linkWhole === null ? whole : [...whole, linkWhole]),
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

const STEP_RAN = new Set(['passed', 'healed']);

/** A flow of the report, reduced to whether it ran to its end and how many steps got through before one did not. */
function flowRec(f: Report['flows'][number]): FlowRec {
  const started = f.status !== 'skipped-budget' && f.status !== 'skipped-no-model';
  const firstStop = f.steps.findIndex((s) => !STEP_RAN.has(s.status));
  return {
    route: safe(f.route),
    specId: safe(f.specId),
    flowId: safe(f.flowId),
    viewport: f.viewport,
    finished: f.status === 'passed' || f.status === 'healed',
    reached: !started ? null : firstStop === -1 ? f.steps.length : firstStop,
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
  const runOrigin = originOf(run.baseURL);
  const findings = report.findings.map((f) => findingRec(f, runOrigin));
  const counts = problemCounts(findings);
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
    crawl: run.mode === 'crawl',
    looked,
    pages: report.pages.map(pageRec),
    flows: report.flows.map(flowRec),
    findings,
    pageCount: report.summary.pages,
    must: counts.must,
    should: counts.should,
    settings: settingsOf(report),
    screens: (run.screens ?? []).map(({ name, width, height }) => ({ name: safe(name), width, height })),
    excluded: excludedOf(report),
  };
}

/**
 * The Must fix and Should fix of the page header: problems, as the Findings tab counts them (one for each group key, on any number of
 * routes), each at the level of `levelOfGroup`. A problem that is only suppressed is neither.
 */
export function problemCounts(findings: readonly FindingRec[]): { must: number; should: number } {
  const groups = new Map<string, FindingRec[]>();
  for (const f of findings) {
    const list = groups.get(f.groupKey);
    if (list === undefined) groups.set(f.groupKey, [f]);
    else list.push(f);
  }
  const levels = [...groups.values()].map(levelOfGroup);
  return { must: levels.filter((l) => l === 'must').length, should: levels.filter((l) => l === 'should').length };
}

/** The level of a group of findings of one problem, as the page reads a group: any gating member, the best severity, `new` before `baseline` before `suppressed`. */
export function levelOfGroup(members: readonly FindingRec[]): Level {
  const status = members.some((m) => m.status === 'new') ? 'new' : members.some((m) => m.status === 'baseline') ? 'baseline' : 'suppressed';
  const order = ['critical', 'high', 'medium', 'low', 'info'] as const;
  const severity = order.find((s) => members.some((m) => m.severity === s)) ?? 'info';
  return levelOf({ gating: members.some((m) => m.gating), severity, status });
}
