import { createHash } from 'node:crypto';
import { defaultChecks } from '@smokejumper/checks';
import { besideLight, boundedAsked, isHashPage, lookedOf, normalizeTarget, redactText, redirectedAsExpected, wasRefused, type Finding, type PageResult, type Report, type RunAsked } from '@smokejumper/core';
import { cardCounts, levelOf, pageKindOf, type Level } from '@smokejumper/report';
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
  /** seen by dark passes alone (D572) */
  dark?: true;
  /** of a finding of dark alone on a route its run did not read in light: the fingerprint of the same fault in light (D620) */
  lightFingerprint?: string;
  fingerprint: string;
  /** `groupKey`; the fingerprint for a report that has none (the finding is a problem of its own) */
  groupKey: string;
  /** `details.oldGroupKey`: the key 0.4.0 gave the same finding (D433); absent when the report names none */
  oldGroupKey?: string;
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
  /** the address a dead link of `outside-links` leads to: a run that did not check it did not look (D600) */
  address?: string;
  /** the other routes a finding of the whole run is about (`details.routes`): it is looked at only when all of them are (D582) */
  sharedRoutes?: readonly string[];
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
  /** a `page` finding about where the page landed on its own origin: `loginPaths` decides it */
  landing: boolean;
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
  /** a `flow` finding: the step or expectation each spec failed at, from the flows of its report (D419); empty for any other */
  failedAt: readonly FailedAt[];
}

/** Where a flow of one spec failed. `nth`: which of the steps of that text it was, as two steps of a flow may read the same. */
export interface FailedAt {
  specId: string;
  part: 'step' | 'expect';
  text: string;
  nth: number;
}

/** One page pass of a run. `ok`: the document answered 2xx or 3xx. */
export interface PageRec {
  /** a dark pass (D572) */
  dark?: true;
  /** a dark pass beside a light one of the same page and width: checked, not measured */
  beside?: true;
  route: string;
  path: string;
  viewport: number;
  kind: 'page' | 'flows';
  skipped: boolean;
  /** the site refused the page, so no check ran on it */
  refused: boolean;
  /** the page redirected as its spec expects, so no check ran on it (D571) */
  redirected: boolean;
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

export interface SettingList {
  items: readonly string[];
  complete: boolean;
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
  /** how many steps of each text the run lists (`textKey`): all the steps of a finished flow, up to the failed one otherwise */
  steps: ReadonlyMap<string, number>;
  /** the key of the expectation that was judged; null when the run judged none */
  expect: string | null;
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
  /** `run.mode` is crawl: a crawl runs no flow of a spec */
  crawl: boolean;
  /** `unchecked`: the addresses of other sites the run did not check, and `uncheckedCut`: there were more of them (D600) */
  looked: { checks: ReadonlySet<string>; rulesOff: ReadonlySet<string>; unchecked?: ReadonlySet<string>; uncheckedCut?: boolean };
  pages: readonly PageRec[];
  flows: readonly FlowRec[];
  findings: readonly FindingRec[];
  /** `summary.pages` */
  pageCount: number;
  /**
   * The Must fix and Should fix of the page header of this run, in its cards (`cardCounts`), computed from the report each time:
   * no count is stored. The closing box of the terminal shows the same two numbers. The new and fixed lists of a comparison
   * match by group key, as two runs have no card in common to match.
   */
  must: number;
  should: number;
  /** the settings of `run.config` by key, as text; null when the run stored none */
  settings: ReadonlyMap<string, string> | null;
  /** the entries of the list settings the run stored them for (D419); `complete`: none is past what a report holds */
  settingItems: ReadonlyMap<string, SettingList>;
  /** the keys whose value the run took from the defaults of its tool version */
  settingDefaults: ReadonlySet<string>;
  /** `--no-judge` was typed; null when the run stored no config */
  noJudge: boolean | null;
  /** the crawl stopped at its page limit with pages left */
  crawlCut: boolean;
  /** `run.screens`: the name and height of each width; empty for a run made before 0.4 */
  screens: ReadonlyArray<Readonly<{ name: string; width: number; height: number }>>;
  /**
   * what the run left out (`run.excluded`, D412); null when it was told to leave nothing out. `partial`: the report does not say
   * all of it (the list of paths is cut, a glob is not one that is matched, or the globs are cut or not stored). `globsRead`: every
   * glob of the run is stored and read here, so the globs alone tell whether a path was left out by one of them
   */
  excluded: { paths: ReadonlySet<string>; globs: readonly string[]; partial: boolean; globsRead: boolean } | null;
  /** what the specs asked for (`run.asked`, D419), redacted; null when the run recorded none */
  asked: RunAsked | null;
}

const cut = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);
const safe = (text: string, max = DIGEST_TEXT_MAX): string => cut(redactText(text), max);
const isOk = (status: number | null): boolean => status !== null && status >= 200 && status < 400;

/**
 * `pathname + search` of an address, and the hash of a hash page (D452): the identity of a page across runs (as `passId`
 * reads it); the route when it does not parse.
 */
export function pathOf(url: string, route: string): string {
  try {
    const u = new URL(url);
    return u.pathname + u.search + (isHashPage(u) ? u.hash : '');
  } catch {
    return route;
  }
}

/** A path of `pathOf` without its queries, the one behind a hash included: the form of a route. */
export const withoutQueries = (path: string): string => path.replace(/\?[^#]*/g, '');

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
 * by `details.subject` where it names a host (a cookie or a server header names none). A console finding: the list decides
 * whether an exception of a script elsewhere gates and whether what a frame there writes is reported, so it is one that names
 * another origin (`scriptOrigin`, or a `details.location` there); one with neither is the page's own.
 */
function isOtherOrigin(f: Finding, runOrigin: string | null): boolean {
  if (runOrigin === null) return true;
  if (f.source === 'console') {
    const at = originOf(text(f.details?.location) ?? '');
    // `null` is what `about:blank` and the like answer as their origin: no other site
    return text(f.details?.scriptOrigin) !== null || (at !== null && at !== 'null' && at !== runOrigin);
  }
  if (f.source === 'security') return securityOtherOrigin(text(f.details?.ruleId), text(f.details?.subject), runOrigin);
  const address = text(f.details?.url) ?? f.request?.url;
  return address === undefined || originOf(address) !== runOrigin;
}

/** A page that did not load and one that went to another origin are what they are whatever `loginPaths` holds. */
function isLanding(f: Finding): boolean {
  if (f.source !== 'page') return false;
  const kind = pageKindOf(f);
  return kind !== 'unreachable' && kind !== 'redirected-offsite';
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
  // a block that only counts links left out by their query (D438) is a run that was told to leave no route out
  if (excluded === undefined || (excluded.byQuery !== undefined && excluded.patterns.length + excluded.paths.length + excluded.more + (excluded.patternCount ?? 0) === 0)) return null;
  const globs = excluded.patterns.filter(isStoredGlob);
  const globsRead = (excluded.patternCount ?? 0) === 0 && globs.length === excluded.patterns.length;
  return { paths: new Set(excluded.paths.map((p) => safe(p))), globs, partial: excluded.more > 0 || !globsRead, globsRead };
}

/** The most specs whose failed step one flow finding keeps: more are a hostile report, and one is enough to say the step is gone. */
const FAILED_AT_MAX = 8;

/** A step or an expectation as it is compared: redacted, and a long one by its hash, so that two that differ far in are two. */
function textKey(value: string): string {
  const clean = redactText(value);
  return clean.length <= DIGEST_TEXT_MAX ? clean : createHash('sha256').update(clean).digest('hex');
}

type Flow = Report['flows'][number];

const flowAt = (route: string, flowId: string, viewport: number): string => `${route}\u0000${flowId}\u0000${viewport}`;

/** The flows of a report that failed, by route, flow id and width. */
function failedFlows(report: Report): ReadonlyMap<string, readonly Flow[]> {
  const map = new Map<string, Flow[]>();
  for (const flow of report.flows) {
    if (flow.status !== 'failed' && flow.status !== 'error') continue;
    const at = flowAt(flow.route, flow.flowId, flow.viewport);
    const list = map.get(at);
    if (list === undefined) map.set(at, [flow]);
    else if (list.length < FAILED_AT_MAX) list.push(flow);
  }
  return map;
}

/** The step or the expectation at `index` of a failed flow, the expectation after the last step (`failedStepIndex` of the flow pass). */
function failedPartOf(flow: Flow, index: number): FailedAt | null {
  const step = flow.steps[index];
  if (step?.status === 'failed') {
    const text = textKey(step.text);
    return { specId: safe(flow.specId), part: 'step', text, nth: flow.steps.slice(0, index + 1).filter((s) => textKey(s.text) === text).length };
  }
  if (index !== flow.steps.length || flow.expect?.status !== 'failed') return null;
  return { specId: safe(flow.specId), part: 'expect', text: textKey(flow.expect.text), nth: 1 };
}

function failedAtOf(f: Finding, failed: ReadonlyMap<string, readonly Flow[]>): FailedAt[] {
  const [flowId, index] = [text(f.details?.flowId), f.details?.stepIndex];
  if (f.source !== 'flow' || flowId === null || typeof index !== 'number' || !Number.isInteger(index) || index < 0) return [];
  const bySpec = new Map<string, FailedAt>();
  for (const viewport of f.viewports) {
    for (const flow of failed.get(flowAt(f.route, flowId, viewport)) ?? []) {
      const part = failedPartOf(flow, index);
      if (part !== null && bySpec.size < FAILED_AT_MAX) bySpec.set(part.specId, part);
    }
  }
  return [...bySpec.values()];
}

function findingRec(f: Finding, runOrigin: string | null, failed: ReadonlyMap<string, readonly Flow[]>): FindingRec {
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
  const oldGroupKey = text(f.details?.oldGroupKey);
  const lightFingerprint = text(f.details?.lightFingerprint);
  const routes = (f.source === 'page-basics' || f.source === 'outside-links') && Array.isArray(f.details?.routes) ? f.details.routes : [];
  const address = f.source === 'outside-links' ? text(f.details?.url) : null;
  return {
    fingerprint: f.fingerprint,
    groupKey: f.groupKey ?? f.fingerprint,
    ...(oldGroupKey === null ? {} : { oldGroupKey }),
    id: f.id,
    source: f.source,
    route: safe(f.route),
    rule: rule === null ? null : safe(rule),
    subject: subject === null ? null : safe(subject),
    flowId: flowId === null ? null : safe(flowId),
    specFile: specFile === null ? null : safe(specFile),
    measured: measuredOf(f, runOrigin),
    ...(address === null ? {} : { address: safe(address) }),
    paths,
    ...(routes.length === 0 ? {} : { sharedRoutes: routes.flatMap((route) => (typeof route === 'string' ? [safe(route)] : [])) }),
    pathsCut: urls.length >= FINDING_URLS_MAX,
    viewports: f.viewports,
    ...(f.colorSchemes === undefined ? {} : { dark: true as const }),
    ...(lightFingerprint === null ? {} : { lightFingerprint }),
    severity: f.severity,
    status: f.status,
    gating: f.gating,
    suppressed: f.status === 'suppressed',
    message: safe(f.message, DIGEST_MESSAGE_MAX),
    omitted: typeof omitted === 'number' && omitted > 0,
    landing: isLanding(f),
    otherOrigin: isOtherOrigin(f, runOrigin),
    linkPath: linkWhole === null ? null : linkWhole[0],
    fullPaths: fullPathsOf(linkWhole === null ? whole : [...whole, linkWhole]),
    failedAt: failedAtOf(f, failed),
  };
}

const metric = (page: PageResult, key: string): number | null => {
  const value = page.metrics[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

function pageRec(page: PageResult, beside: ReadonlySet<PageResult>): PageRec {
  return {
    ...(page.colorScheme === undefined ? {} : { dark: true as const }),
    ...(beside.has(page) ? { beside: true as const } : {}),
    route: safe(page.route),
    path: safe(pathOf(page.url, page.route)),
    viewport: page.viewport,
    kind: page.kind,
    skipped: page.skipped !== undefined,
    refused: wasRefused(page),
    redirected: redirectedAsExpected(page),
    ok: isOk(page.status),
    unfinished: page.unfinished ?? page.incomplete ?? [],
    capped: page.capped ?? [],
    lcpMs: metric(page, 'lcpMs'),
    cls: metric(page, 'cls'),
    inpMs: metric(page, 'inpMs'),
    requestLog: page.requestLog === undefined ? null : page.requestLog,
  };
}

function pageRecs(pages: readonly PageResult[]): PageRec[] {
  const beside = besideLight(pages);
  return pages.map((page) => pageRec(page, beside));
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
    steps: countOf(f.steps.map((s) => textKey(s.text))),
    expect: f.expect === undefined ? null : textKey(f.expect.text),
  };
}

function countOf(texts: readonly string[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const value of texts) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
}

/** A text of a read `run.asked` has this many characters at most: the cut of a written one and its note fit. */
const READ_TEXT_MAX = 400;
const READ_TOTAL_MAX = 1_000_000;

/** What the specs asked for, as a report holds it: input (D270), so every text is redacted and cut again; the route is cut as a finding's is. */
function askedOf(report: Report): RunAsked | null {
  if (report.run.asked === undefined) return null;
  const { specs, more } = boundedAsked(report.run.asked, READ_TEXT_MAX, READ_TOTAL_MAX);
  return { more, specs: specs.map((spec) => ({ ...spec, route: safe(spec.route) })) };
}

/** The checks that came after `run.looked`: a report without it did not run them. */
const SINCE_LOOKED: ReadonlySet<string> = new Set(['content', 'page-basics', 'outside-links', 'keyboard']);

/** What a report that has no `run.looked` is assumed to have looked at: every default check of its time, and the rules `--dev-server` leaves out. */
function assumedLooked(report: Report): { checks: ReadonlySet<string>; rulesOff: ReadonlySet<string> } {
  const looked = lookedOf(defaultChecks.filter((c) => !SINCE_LOOKED.has(c.id)), { devServer: report.run.devServer });
  return { checks: new Set(looked.checks), rulesOff: new Set(looked.rulesOff) };
}

function settingsOf(report: Report): ReadonlyMap<string, string> | null {
  const config = report.run.config;
  if (config === undefined) return null;
  return new Map(config.settings.map((s) => [s.key, safe(s.value)] as const));
}

/** The stored entries of the list settings, input (D270): each redacted and cut as a `run.asked` text is. */
function settingItemsOf(report: Report): ReadonlyMap<string, SettingList> {
  const out = new Map<string, SettingList>();
  for (const s of report.run.config?.settings ?? []) {
    if (s.items !== undefined) out.set(s.key, { items: s.items.map((item) => safe(item, READ_TEXT_MAX)), complete: s.moreItems === undefined });
  }
  return out;
}

function lookedRec(looked: NonNullable<Report['run']['looked']>): RunRec['looked'] {
  return {
    checks: new Set(looked.checks),
    rulesOff: new Set(looked.rulesOff),
    ...(looked.unchecked === undefined ? {} : { unchecked: new Set(looked.unchecked.map((address) => safe(address))) }),
    ...(looked.uncheckedMore === undefined ? {} : { uncheckedCut: true }),
  };
}

/** The place of a run: `<name>/<id>` for a run filed under a group, else `<id>`. */
export const refOf = (report: Pick<Report, 'run'>): string => (report.run.runName ? `${report.run.runName}/${report.run.id}` : report.run.id);

/** The digest of a report: redacted, cut, and nothing of the report kept. Pure. */
export function recordOf(report: Report): RunRec {
  const { run } = report;
  const recorded = run.looked !== undefined;
  const looked = run.looked === undefined ? assumedLooked(report) : lookedRec(run.looked);
  const runOrigin = originOf(run.baseURL);
  const failed = failedFlows(report);
  const findings = report.findings.map((f) => findingRec(f, runOrigin, failed));
  const counts = cardCounts(report);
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
    pages: pageRecs(report.pages),
    flows: report.flows.map(flowRec),
    findings,
    pageCount: report.summary.pages,
    must: counts.must,
    should: counts.should,
    settings: settingsOf(report),
    settingItems: settingItemsOf(report),
    settingDefaults: new Set((run.config?.settings ?? []).filter((s) => s.state === 'default').map((s) => s.key)),
    noJudge: run.config === undefined ? null : run.config.flags.some((f) => f.name === '--no-judge'),
    crawlCut: (run.crawl?.moreFound ?? 0) > 0,
    screens: (run.screens ?? []).map(({ name, width, height }) => ({ name: safe(name), width, height })),
    excluded: excludedOf(report),
    asked: askedOf(report),
  };
}

/** The level of a group of findings of one problem, as the page reads a group: any gating member, the best severity, `new` before `baseline` before `suppressed`. */
export function levelOfGroup(members: readonly FindingRec[]): Level {
  const status = members.some((m) => m.status === 'new') ? 'new' : members.some((m) => m.status === 'baseline') ? 'baseline' : 'suppressed';
  const order = ['critical', 'high', 'medium', 'low', 'info'] as const;
  const severity = order.find((s) => members.some((m) => m.severity === s)) ?? 'info';
  return levelOf({ gating: members.some((m) => m.gating), severity, status });
}
