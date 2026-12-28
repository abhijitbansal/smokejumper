import type { Spec } from '@smokejumper/spec';
import { readInDarkAlone } from './color-scheme';
import { a11yShape, boxShape, findingId, fingerprint, groupKey, ownPageShape, pageScrollShape, SEVERITY_RANK } from './findings';
import { applyIgnores, type Ignoring } from './ignore-apply';
import { runExcludedOf } from './left-out';
import { isCheckId } from './pass-warnings';
import { capDeep, capText, MAX_REPORT_STRING_CHARS, redactDeep, redactText } from './redact';
import { ReportSchema } from './report-schema';
import { boundedAsked, boundedConfig, boundedGit } from './run-record';
import { shownStatus } from './run-counts';
import { runScreensOf } from './viewport';
import type { Baseline, Evidence, Finding, FindingPicture, PageResult, Report, ReportMeta, RunOutcome, Severity } from './types';

/** The most URLs `findings[].urls` lists (D311); the schema holds the same bound. */
const MAX_FINDING_URLS = 20;
/** The most characters of one string of a report; what is over is cut and counted (`capText`). */
/**
 * The most characters of a branch name a report keeps (D346). The reader of git (`readRunGit`) already keeps 200 and adds
 * the note of `capText`, which is about 30 characters more; this bound lets that one pass unchanged and cuts a name that
 * comes from anywhere else, so a branch never fills a report and a note is never added twice.
 */
const MAX_GIT_BRANCH_CHARS = 300;

const cappedBranch = (branch: string | null): string | null => (branch === null ? null : capText(branch, MAX_GIT_BRANCH_CHARS));

/**
 * 1 when a finding gates, 3 when the run is incomplete (budget, skipped passes, a check that
 * threw on a page, or a flow of an approved spec that needs a model and has none), else 0.
 * `buildReport` drops `incomplete` from the pages of draft specs first (their findings never gate
 * either) and counts `summary.flows.needModel` over approved specs only, so a built report decides
 * this alone. One exception: a `run --ci` that asked for AI and had no key does not fail for the
 * flows that need one, as a pull request of a fork gets no secret (D611); `ciNote` says they did not run.
 */
export function exitCodeFor(report: Pick<Report, 'summary' | 'pages' | 'flows' | 'judgments'> & { run?: Pick<Report['run'], 'ci'> }): 0 | 1 | 3 {
  if (report.summary.gating > 0) return 1;
  const unrun = report.run?.ci?.ai === 'no-key' ? 0 : (report.summary.flows.needModel ?? 0);
  const skipped =
    report.summary.budgetExhausted ||
    report.pages.some((p) => p.skipped !== undefined) ||
    report.pages.some((p) => (p.incomplete?.length ?? 0) > 0) ||
    unrun > 0 ||
    report.flows.some((f) => f.status === 'skipped-budget') ||
    report.judgments.some((j) => j.verdict === 'skipped-budget');
  return skipped ? 3 : 0;
}

/**
 * A draft spec's pages never gate, so a check that threw on one is a warning only and not `incomplete` (D140). `unfinished` keeps
 * the same ids on every page, draft or not, so that a comparison can tell that the check did not finish there (v0.4): it is
 * written from `incomplete` first, unless the pass wrote its own.
 */
function withoutDraftIncomplete(specById: Map<string, Spec>): (page: PageResult) => PageResult {
  return (page) => {
    if (page.incomplete === undefined) return page;
    const kept: PageResult = page.unfinished === undefined ? { ...page, unfinished: page.incomplete } : page;
    if (page.specId === undefined || specById.get(page.specId)?.frontmatter.status !== 'draft') return kept;
    const { incomplete, ...rest } = kept;
    // a crawl that checked no linked page is incomplete whatever the status of the start page's spec
    const marks = incomplete?.filter((id) => !isCheckId(id)) ?? [];
    return marks.length > 0 ? { ...rest, incomplete: marks } : rest;
  };
}

/** The pages with `capped` made whole: what the pass wrote and the a11y rules `capA11yNodes` cut for the route, sorted and distinct. */
function withCappedRules(cutByRoute: ReadonlyMap<string, ReadonlySet<string>>): (page: PageResult) => PageResult {
  return (page) => {
    const cut = cutByRoute.get(page.route);
    if (cut === undefined) return page;
    return { ...page, capped: [...new Set([...(page.capped ?? []), ...cut])].sort() };
  };
}

type Raw = RunOutcome['findings'][number];

function isDraftRaw(raw: Raw, specById: Map<string, Spec>): boolean {
  return raw.specId !== undefined && specById.get(raw.specId)?.frontmatter.status === 'draft';
}

/**
 * The part of a groupKey beyond the check and target: the axe rule id of a11y; the route for `flow` and
 * `page` failures, whose targets are constant (`flow:<id>:<step>`, `unreachable`) while the cause differs
 * per route, so they never merge across routes; '' for every other check.
 */
function ruleOf(raw: Raw): string {
  if (raw.checkId === 'flow' || raw.checkId === 'page') return `route:${raw.route}`;
  const rule = raw.details?.ruleId;
  return typeof rule === 'string' ? rule : '';
}

/**
 * A fixed total order over every field the representative can show, so the representative raw never
 * depends on which pass finished first (the page and flows passes of one spec can tie on the
 * first four keys and differ only in evidence).
 */
function compareRaws(a: Raw, b: Raw): number {
  return (
    // light first, so that what stands for a fault of both schemes is what a light run shows
    isDark(a) - isDark(b) ||
    a.viewport - b.viewport ||
    cmp(a.specId ?? '', b.specId ?? '') ||
    cmp(a.url, b.url) ||
    cmp(a.message, b.message) ||
    cmp(a.selector ?? '', b.selector ?? '') ||
    cmp(JSON.stringify(a.evidence), JSON.stringify(b.evidence)) ||
    cmp(JSON.stringify(a.details ?? null), JSON.stringify(b.details ?? null)) ||
    cmp(JSON.stringify(a.request ?? null), JSON.stringify(b.request ?? null)) ||
    // last, so the `suppression` note of a group of raws that tie on everything above never depends on input order
    cmp(JSON.stringify(a.suppressedBy ?? null), JSON.stringify(b.suppressedBy ?? null))
  );
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const isDark = (r: Raw): number => Number(r.colorScheme === 'dark');

/** The raws of a run by the fingerprint of their finding: one that dark passes alone saw has a fingerprint of its own (D572). */
function byFingerprint(raws: Raw[]): Map<string, RunOutcome['findings']> {
  const groups = new Map<string, RunOutcome['findings']>();
  for (const raw of raws) {
    const fp = fingerprint(raw.checkId, raw.route, raw.target);
    const list = groups.get(fp);
    if (list) list.push(raw);
    else groups.set(fp, [raw]);
  }
  return new Map(
    [...groups].map(([fp, group]) => {
      const first = group[0] as Raw;
      return [group.every((r) => isDark(r) === 1) ? fingerprint(first.checkId, first.route, first.target, 'dark') : fp, group];
    }),
  );
}

/** At most this many a11y findings per route and rule that are not `new` (D25, moved here from the check by D174). */
const MAX_A11Y_NODES_PER_RULE = 10;

/**
 * Caps the baseline and suppressed a11y findings of one rule on one route at `MAX_A11Y_NODES_PER_RULE` minus the
 * rule's `new` findings, and counts what it dropped in `details.omittedNodes` of the findings it kept. A `new`
 * finding is never dropped: the cap runs after the baseline status is known, so ten known nodes earlier in the DOM
 * cannot push an eleventh, new one out of the report (D174). Keeps the order it is given. `cutRules` says, for each route, the
 * a11y rules that lost a finding here: the pages of that route are `capped` for them (v0.4).
 */
function capA11yNodes(findings: Finding[]): { findings: Finding[]; cutRules: Map<string, Set<string>> } {
  const groups = new Map<string, { route: string; rule: string; list: Finding[] }>();
  for (const f of findings) {
    const rule = f.source === 'a11y' ? f.details?.ruleId : undefined;
    if (typeof rule !== 'string') continue;
    const key = `${f.route}\u0000${rule}`;
    const group = groups.get(key);
    if (group) group.list.push(f);
    else groups.set(key, { route: f.route, rule, list: [f] });
  }
  const dropped = new Set<Finding>();
  const omittedBy = new Map<Finding, number>();
  const cutRules = new Map<string, Set<string>>();
  for (const { route, rule, list } of groups.values()) {
    if (list.length <= MAX_A11Y_NODES_PER_RULE) continue;
    const fresh = list.filter((f) => f.status === 'new');
    const known = list.filter((f) => f.status !== 'new');
    const room = Math.max(0, MAX_A11Y_NODES_PER_RULE - fresh.length);
    const omitted = known.length - Math.min(room, known.length);
    if (omitted === 0) continue;
    for (const f of known.slice(room)) dropped.add(f);
    for (const f of [...fresh, ...known.slice(0, room)]) omittedBy.set(f, omitted);
    cutRules.set(route, (cutRules.get(route) ?? new Set<string>()).add(rule));
  }
  if (dropped.size === 0) return { findings, cutRules };
  const kept = findings
    .filter((f) => !dropped.has(f))
    .map((f) => {
      const omitted = omittedBy.get(f);
      return omitted === undefined ? f : { ...f, details: { ...f.details, omittedNodes: omitted } };
    });
  return { findings: kept, cutRules };
}

/** The most paths `run.safety` lists; `more` counts the rest. */
const MAX_SAFETY_PATHS = 50;
/** The most paths a skipped-path warning names; the rest is "and N more". */
const MAX_WARNED_PATHS = 10;

/** Distinct and sorted as the passes list them (code point order); the paths were masked when they were recorded. */
function sortedDistinct(paths: readonly string[] | undefined): string[] {
  return [...new Set(paths ?? [])].sort();
}

/** `<prefix> N path(s) <what>: <first 10, comma separated>` plus ` and M more` past 10; null for an empty list. */
function pathsWarning(prefix: string, what: string, paths: readonly string[]): string | null {
  if (paths.length === 0) return null;
  const shown = paths.slice(0, MAX_WARNED_PATHS).join(', ');
  const rest = paths.length - MAX_WARNED_PATHS;
  return `${prefix} ${paths.length} path(s) ${what}: ${shown}${rest > 0 ? ` and ${rest} more` : ''}`;
}

/** The most pictures one finding keeps, one for each screen width. */
const MAX_FINDING_PICTURES = 8;

/**
 * The representative's evidence with the pictures of the whole group added (D410): one for each screen width, of the URL
 * the finding shows. The raws are in width order, so the narrowest comes first.
 */
function evidenceOfGroup(first: Raw, group: RunOutcome['findings']): Evidence {
  const byWidth = new Map<number, FindingPicture>();
  for (const r of group) {
    if (r.url !== first.url) continue;
    for (const picture of r.evidence.pictures ?? []) {
      if (!byWidth.has(picture.viewport)) byWidth.set(picture.viewport, picture);
    }
  }
  return byWidth.size === 0 ? first.evidence : { ...first.evidence, pictures: [...byWidth.values()].slice(0, MAX_FINDING_PICTURES) };
}

/** What of a raw finding names its fix, for the checks where that is not the target itself. */
function shapeOfRaw(raw: Raw): string | null {
  if (raw.checkId === 'a11y' || raw.checkId === 'keyboard') return a11yShape(raw);
  if (raw.checkId === 'console') return ownPageShape(raw);
  return raw.checkId === 'layout' && ruleOf(raw) === 'covered' ? boxShape(raw.target) : null;
}

/** One finding for the raws that share a fingerprint: the status, the representative raw and the best severity. */
function findingOfGroup(fp: string, group: RunOutcome['findings'], specById: Map<string, Spec>, known: Set<string>, pages: readonly PageResult[]): Finding {
  const darkOnly = group.every((r) => isDark(r) === 1);
  const allSuppressed = group.every((r) => r.suppressedBy !== undefined);
  // A `page` finding says the page was never tested (it did not load, or landed elsewhere), so a baseline entry
  // for it, written by an older version or by hand, must not turn that into a pass (D172).
  const isBaselined = known.has(fp) && (group[0] as Raw).checkId !== 'page';
  const status: Finding['status'] = allSuppressed ? 'suppressed' : isBaselined ? 'baseline' : 'new';
  const isEligible = (r: Raw): boolean => r.gating && r.suppressedBy === undefined && !isDraftRaw(r, specById);
  const gating = status === 'new' && group.some(isEligible);
  // the raws that count: those that could gate (so a draft spec's critical raw does not raise an approved high one), else
  // the unsuppressed ones, else the whole group (an all-suppressed group keeps its best)
  const counted = [group.filter(isEligible), group.filter((r) => r.suppressedBy === undefined), group].find((raws) => raws.length > 0) as Raw[];
  const severity = counted.reduce<Severity>(
    (best, r) => (SEVERITY_RANK[r.severity] < SEVERITY_RANK[best] ? r.severity : best),
    (counted[0] as Raw).severity,
  );
  // the raw whose message, selector and evidence stand for the group: the first of those that count (the group is already
  // in a fixed order, the narrowest screen first); of the links of one fingerprint the worst, so that a 429 never stands
  // in front of a 404 (D622)
  const first = ((counted[0] as Raw).checkId === 'broken-links' ? counted.find((r) => r.severity === severity) : counted[0]) as Raw;
  const rule = ruleOf(first);
  // the edges and the width of one raw: the group is in a fixed order, the narrowest screen first
  const scrolls = first.checkId === 'overflow' ? group.map((r) => pageScrollShape(r.target, r.details)).find((shape) => shape !== null) : undefined;
  const shape = shapeOfRaw(first) ?? scrolls ?? first.target;
  // a fault of dark alone is not the same row as one that light shows too
  const keyRule = darkOnly ? `${rule}\u0000dark` : rule;
  const key = groupKey(first.checkId, shape, keyRule);
  // an earlier version keyed an a11y finding (D433), a page that scrolls sideways (D457) and a console message that names its
  // page (D527) by its own target: an `ignore` entry or a report of that time names that key
  const oldKey = first.checkId === 'layout' || first.checkId === 'keyboard' ? key : groupKey(first.checkId, first.target, keyRule);
  const finding: Finding = {
    id: findingId(fp),
    fingerprint: fp,
    groupKey: key,
    source: first.checkId,
    severity,
    status,
    gating,
    route: first.route,
    url: first.url,
    viewports: [...new Set(group.map((r) => r.viewport))].sort((a, b) => a - b),
    ...(darkOnly ? { colorSchemes: ['dark' as const] } : {}),
    message: first.message,
    evidence: evidenceOfGroup(first, group),
  };
  if (first.selector !== undefined) finding.selector = first.selector;
  if (first.request !== undefined) finding.request = first.request;
  const suppression = group.find((r) => r.suppressedBy)?.suppressedBy;
  if (suppression) finding.suppression = suppression;
  if (first.details !== undefined) finding.details = first.details;
  if (oldKey !== key) finding.details = { ...finding.details, oldGroupKey: oldKey };
  // a raw of another pass or screen may be the one whose check left texts out: the finding says so all the same
  if (group.some((r) => r.details?.['moreTexts'] === true)) finding.details = { ...finding.details, moreTexts: true };
  // where light was not read, the fingerprint the fault has when light shows it too, so that the two are matched (D620)
  if (darkOnly && readInDarkAlone(pages, first.route, first.checkId)) {
    finding.details = { ...finding.details, lightFingerprint: fingerprint(first.checkId, first.route, first.target) };
  }
  // the URLs the group was seen at, when that is more than the one `url` shows (D311). Redacted first, so that two URLs
  // differing only in a credential count once, and the sort and the cut at 20 see what the report will show
  const urls = [...new Set(group.map((r) => redactText(r.url)))].sort(cmp);
  if (urls.length >= 2) finding.urls = urls.slice(0, MAX_FINDING_URLS);
  return finding;
}

/** A raw finding, and one more for each other distinct text that its check folded into it (`alsoSeen`). */
function unfolded({ alsoSeen, ...head }: Raw): Raw[] {
  if (alsoSeen === undefined) return [head];
  const { message, severity, gating, selector, request, details, suppressedBy, ...where } = head;
  return [head, ...alsoSeen.map((own): Raw => ({ ...where, ...own }))];
}

/** The report's findings: the raws grouped by fingerprint, the a11y nodes capped, in the report's order. */
function findingsOf(
  outcome: RunOutcome,
  specById: Map<string, Spec>,
  baseline: Baseline | null,
  ignoring: Ignoring | undefined,
): { findings: Finding[]; cutRules: Map<string, Set<string>>; warnings: string[] } {
  // an entry accepted in dark while light was not read stands for the light finding of the fault too (D620)
  const known = new Set(baseline?.entries.flatMap((e) => [e.fingerprint, ...(e.lightFingerprint === undefined ? [] : [e.lightFingerprint])]) ?? []);
  const raws = outcome.findings.flatMap(unfolded).sort(compareRaws);

  const groups = byFingerprint(raws);

  const built: Finding[] = [];
  const parts = new Map<Finding, Finding[]>();
  for (const [fp, group] of groups) {
    const finding = findingOfGroup(fp, group, specById, known, outcome.pages);
    built.push(finding);
    // a rule of the config must cover each raw finding folded into it, so each is built as a finding of its own too
    if (group.length > 1 && ignoring?.rules.length) parts.set(finding, group.map((raw) => findingOfGroup(fp, [raw], specById, known, outcome.pages)));
  }

  const ignored = applyIgnores(built, ignoring, parts);
  const { findings, cutRules } = capA11yNodes(ignored.findings);
  findings.sort(
    (a, b) =>
      Number(b.gating) - Number(a.gating) ||
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.route.localeCompare(b.route) ||
      a.source.localeCompare(b.source) ||
      a.id.localeCompare(b.id),
  );
  return { findings, cutRules, warnings: ignored.warnings };
}

function flowCounts(outcome: RunOutcome, specById: Map<string, Spec>): Report['summary']['flows'] {
  // a draft spec never gates, so its flows that need a model do not make the run incomplete (D140)
  const unrun = outcome.flows.filter((f) => f.status === 'skipped-no-model' && specById.get(f.specId)?.frontmatter.status !== 'draft');
  const ambiguous = unrun.filter((f) => shownStatus(f) === 'skipped-ambiguous').length;
  return {
    passed: outcome.flows.filter((f) => f.status === 'passed').length,
    healed: outcome.flows.filter((f) => f.status === 'healed').length,
    failed: outcome.flows.filter((f) => f.status === 'failed' || f.status === 'error').length,
    skipped: outcome.flows.filter((f) => f.status === 'skipped-budget' || f.status === 'skipped-no-model').length,
    flaky: outcome.flows.filter((f) => f.flaky === true).length,
    needModel: unrun.length,
    ...(ambiguous > 0 ? { ambiguous } : {}),
  };
}

function judgmentCounts(outcome: RunOutcome): Report['summary']['judgments'] {
  return {
    pass: outcome.judgments.filter((j) => j.verdict === 'pass').length,
    fail: outcome.judgments.filter((j) => j.verdict === 'fail').length,
    unsure: outcome.judgments.filter((j) => j.verdict === 'unsure').length,
    skipped: outcome.judgments.filter((j) => j.verdict === 'skipped-budget').length,
  };
}

/** The `run` block: what the run was and did, with the safety list cut at `MAX_SAFETY_PATHS`. */
function runBlock(outcome: RunOutcome, meta: ReportMeta, skippedPaths: string[]): Report['run'] {
  // `run.excluded` is there when the run was told to leave something out, or left a link out by its query (D438)
  const told = meta.excluded === undefined ? undefined : runExcludedOf(meta.excluded, outcome.excludedPaths, outcome.leftOutByRedirect);
  const excluded = outcome.queryLinks === undefined ? told : { ...(told ?? { patterns: [], paths: [], more: 0 }), byQuery: outcome.queryLinks };
  return {
    id: meta.runId,
    runName: meta.runName ?? null,
    mode: meta.mode,
    command: meta.command ?? meta.mode,
    startedAt: outcome.startedAt,
    durationMs: outcome.durationMs,
    baseURL: meta.baseURL,
    devServer: meta.devServer,
    judge: meta.judge,
    ...(meta.changed ? { changed: meta.changed } : {}),
    ...(meta.ci ? { ci: meta.ci } : {}),
    ...(skippedPaths.length > 0
      ? { safety: { skippedPaths: skippedPaths.slice(0, MAX_SAFETY_PATHS), more: Math.max(0, skippedPaths.length - MAX_SAFETY_PATHS) } }
      : {}),
    ...(outcome.crawlAuth !== undefined ? { crawlAuth: outcome.crawlAuth } : {}),
    ...(meta.httpAccess === true ? { httpAccess: true as const } : {}),
    ...(outcome.crawl !== undefined ? { crawl: outcome.crawl } : {}),
    ...(outcome.startRoute !== undefined ? { startRoute: outcome.startRoute } : {}),
    ...(meta.git !== undefined ? { git: meta.git === null ? null : { ...boundedGit(meta.git), branch: cappedBranch(meta.git.branch) } } : {}),
    ...(meta.gitReason !== undefined ? { gitReason: meta.gitReason } : {}),
    ...(meta.app !== undefined ? { app: meta.app } : {}),
    ...(outcome.site !== undefined ? { site: outcome.site } : {}),
    ...(meta.config !== undefined ? { config: boundedConfig(meta.config) } : {}),
    ...(meta.asked !== undefined ? { asked: boundedAsked(meta.asked) } : {}),
    ...(meta.screens !== undefined && outcome.pages.length > 0 ? { screens: runScreensOf(outcome.pages.map((p) => p.viewport), meta.screens) } : {}),
    ...(outcome.looked !== undefined ? { looked: outcome.looked } : {}),
    ...(excluded !== undefined ? { excluded } : {}),
    ...(meta.anonymous === true ? { anonymous: true as const } : {}),
  };
}

/**
 * What would fail the run if the draft specs were approved (D449): the new findings that do not gate and that a draft spec's
 * raw would have gated, the failed journeys apart, and how many draft specs they come from. Undefined when there are none.
 */
function draftFailuresOf(outcome: RunOutcome, findings: Finding[], specById: Map<string, Spec>): Report['summary']['draftFailures'] {
  const held = new Map<string, string[]>();
  for (const [fp, group] of byFingerprint(outcome.findings.flatMap(unfolded))) {
    const specs = group.filter((r) => r.gating && r.suppressedBy === undefined && isDraftRaw(r, specById)).map((r) => r.specId as string);
    if (specs.length > 0) held.set(fp, specs);
  }
  const counted = findings.filter((f) => f.status === 'new' && !f.gating && held.has(f.fingerprint));
  if (counted.length === 0) return undefined;
  const journeys = counted.filter((f) => f.source === 'flow').length;
  return { specs: new Set(counted.flatMap((f) => held.get(f.fingerprint) as string[])).size, findings: counted.length - journeys, journeys };
}

function summaryOf(outcome: RunOutcome, meta: ReportMeta, findings: Finding[], specById: Map<string, Spec>): Report['summary'] {
  const draftFailures = draftFailuresOf(outcome, findings, specById);
  return {
    ...(draftFailures === undefined ? {} : { draftFailures }),
    exitCode: 0,
    pages: outcome.pages.length,
    findings: findings.length,
    gating: findings.filter((f) => f.gating).length,
    new: findings.filter((f) => f.status === 'new').length,
    baseline: findings.filter((f) => f.status === 'baseline').length,
    suppressed: findings.filter((f) => f.status === 'suppressed').length,
    flows: flowCounts(outcome, specById),
    judgments: judgmentCounts(outcome),
    modelCalls: meta.modelCalls,
    costUsd: meta.costUsd,
    budgetExhausted: outcome.budgetExhausted,
  };
}

/** Redacted by shape, bounded, and held to the schema. */
const finished = (report: Report) => ReportSchema.safeParse(capDeep(redactDeep(report), MAX_REPORT_STRING_CHARS));

const MASK_MISFIT =
  'the report did not fit its format after the known secrets were taken out, so its findings, pages and settings are left out: this is a bug in smokejumper, please report it';

/**
 * What is written instead of a masked report that the schema refuses (D427): the verdict, the counts and the words of the tool.
 * It takes no text from the run, the address and the group name included, so it needs no mask and holds no secret.
 */
function bareReport(report: Report): Report {
  const { id, mode, command, startedAt, durationMs, devServer, judge } = report.run;
  return {
    schemaVersion: 1,
    tool: report.tool,
    run: { id, runName: null, mode, ...(command === undefined ? {} : { command }), startedAt, durationMs, baseURL: 'REDACTED', devServer, judge },
    summary: report.summary,
    pages: [],
    findings: [],
    flows: [],
    judgments: [],
    newRoutes: [],
    warnings: [MASK_MISFIT],
  };
}

/** The report as it is written. An unmasked one is never written in place of a masked one that does not parse. */
function written(report: Report, mask: BuildReportOptions['mask']): Report {
  const parsed = finished(mask ? mask(report) : report);
  if (parsed.success) return parsed.data as Report;
  if (!mask) throw parsed.error;
  return ReportSchema.parse(bareReport(report)) as Report;
}

/** What `buildReport` reads beside the outcome and the meta of a run. */
export interface BuildReportOptions {
  baseline: Baseline | null;
  specs: Spec[];
  ignore?: Ignoring;
  /**
   * The caller's known secrets out of the built report (D424). It runs once the fingerprints, the group keys, the ignores and the
   * exit code are made, and before any string is cut, so that no cut leaves a first part of a value.
   */
  mask?: (report: Report) => Report;
}

export function buildReport(outcome: RunOutcome, meta: ReportMeta, opts: BuildReportOptions): Report {
  const specById = new Map(opts.specs.map((s) => [s.id, s]));
  const { findings, cutRules, warnings: ignoreWarnings } = findingsOf(outcome, specById, opts.baseline, opts.ignore);
  const skippedPaths = sortedDistinct(outcome.skippedPaths);
  const excludedPaths = sortedDistinct(outcome.excludedPaths);
  // after every warning the run and the impact map already have, so a stall or incomplete warning keeps its place when a
  // reader cuts the list
  const skipWarnings = [
    pathsWarning('signed-in safety:', 'were not requested', skippedPaths),
    pathsWarning('excluded:', 'matched an exclude glob and were not visited', excludedPaths),
  ].filter((w): w is string => w !== null);

  const report: Report = {
    schemaVersion: 1,
    tool: { name: 'smokejumper', version: meta.toolVersion },
    run: runBlock(outcome, meta, skippedPaths),
    summary: summaryOf(outcome, meta, findings, specById),
    pages: outcome.pages.map(withoutDraftIncomplete(specById)).map(withCappedRules(cutRules)),
    findings,
    flows: outcome.flows.map((f) => (specById.get(f.specId)?.frontmatter.status === 'draft' ? { ...f, draft: true } : f)),
    judgments: outcome.judgments,
    ...(outcome.judgeInputs.length > 0 ? { judgeInputs: outcome.judgeInputs } : {}),
    ...(meta.impact ? { impact: meta.impact } : {}),
    newRoutes: meta.newRoutes ?? meta.impact?.newRoutes ?? [],
    ...(meta.drafts && meta.drafts.length > 0 ? { drafts: meta.drafts } : {}),
    // the run's warnings, then the impact map's (so a PR comment shows why every spec ran), then what the run skipped, then the crash line last
    warnings: [
      ...outcome.warnings,
      ...(meta.impact?.warnings ?? []),
      ...skipWarnings,
      ...ignoreWarnings,
      ...(meta.crash === undefined ? [] : [`run stopped early: ${meta.crash}`]),
    ],
  };
  // a run that stopped early has no complete verdict, so 2 outranks even a gating finding
  report.summary.exitCode = meta.crash === undefined ? exitCodeFor(report) : 2;
  // the one choke point (D178): fingerprints and statuses above came from the raw targets, and nothing a reader sees
  // in a report, or in an output rendered from it, still carries a credential from a URL. Then every string is bounded:
  // a page decides how long a URL or a message is, and one of them repeated must not make a report too long to write
  return written(report, opts.mask);
}
