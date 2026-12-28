export type EvalMode = 'crawl' | 'run';

export interface ManifestItem {
  id: string;
  route: string;
  /** The check id (`finding.source`). A `clean` item uses `*`: any check. */
  check: string;
  /**
   * `finding`: a planted bug the run must report as a new gating finding.
   * `no-finding`: a trap; a finding that hits it is a false positive.
   * `clean`: a control route (check `*`, `match: {}`); any non-suppressed finding on it fails the gate.
   */
  expected: 'finding' | 'no-finding' | 'clean';
  modes: EvalMode[];
  /** The exact viewport set of the finding (order ignored). Omitted: any set. */
  viewports?: number[];
  /** A `finding` item must set at least one key; an empty object is a lint error. */
  match: {
    selectorIncludes?: string;
    request?: string;
    rule?: string;
    url?: string;
    messageIncludes?: string;
  };
  needs?: 'flows' | 'model';
  /** Excluded from recall until a later task makes it detectable, but not from the gate: a run that detects it fails `gate`, because the flag is stale. Reported in `Score.pending`. */
  pending?: boolean;
  /** Why no check detects a `pending` item yet. Required with `pending`, and only allowed with it. */
  pendingReason?: string;
}

export interface EvalFinding {
  source: string;
  route: string;
  viewports: number[];
  status: 'new' | 'baseline' | 'suppressed';
  gating: boolean;
  message: string;
  selector?: string;
  request?: { method: string; url: string; status?: number };
  details?: Record<string, unknown>;
  url?: string;
}

/** The part of a report's `pages[]` entry the gate reads: whether the pass ran, and whether every check on it finished. */
export interface ScorePage {
  route: string;
  viewport: number;
  /** The document's HTTP status; null when navigation failed or the pass was skipped. */
  status?: number | null;
  /** Set on a pass the time budget cut off before it started. */
  skipped?: 'time';
  /** The ids of the checks that threw on this pass. */
  incomplete?: string[];
}

export interface ScoreOptions {
  mode: EvalMode;
  flows: boolean;
  model: boolean;
}

export interface Score {
  /** Planted bugs that count toward recall: applicable to the mode and not pending. */
  applicable: number;
  found: string[];
  missed: string[];
  recall: number;
  falsePositives: EvalFinding[];
  trapHits: string[];
  /** The CLI exit code of the scored run. */
  exitCode: number;
  /** Non-suppressed findings on clean control routes. */
  cleanRouteFindings: number;
  cleanRouteHits: string[];
  pending: { found: number; total: number };
  /** One line per page pass that was skipped or on which a check threw. A scored run must have none. */
  incompletePasses: string[];
  /** The run hit its time or model budget. */
  budgetExhausted: boolean;
  /** Ids of the clean controls and traps of this mode whose route no completed page pass reached: they tested nothing. */
  unvisited: string[];
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function sameSet(a: number[], b: number[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((v) => right.has(v));
}

/**
 * Whether a finding is about a manifest item: same check and route and every `match` key. Ignores
 * gating, status and viewports. It decides what is a false positive and which trap a finding hit, so
 * a finding that describes a planted bug is never noise, however it is reported.
 */
export function contentMatches(finding: EvalFinding, item: ManifestItem): boolean {
  if (finding.source !== item.check || finding.route !== item.route) return false;
  const m = item.match;
  if (m.selectorIncludes !== undefined && !(finding.selector ?? '').includes(m.selectorIncludes)) return false;
  if (m.rule !== undefined && finding.details?.ruleId !== m.rule) return false;
  if (m.messageIncludes !== undefined && !finding.message.includes(m.messageIncludes)) return false;
  if (m.request !== undefined) {
    if (!finding.request) return false;
    if (`${finding.request.method} ${pathOf(finding.request.url)}` !== m.request) return false;
  }
  if (m.url !== undefined) {
    const haystack = [finding.request?.url, typeof finding.details?.url === 'string' ? finding.details.url : undefined, finding.url];
    if (!haystack.some((h) => h !== undefined && h.includes(m.url as string))) return false;
  }
  return true;
}

/**
 * Whether a finding counts as detecting a planted bug: it content-matches, it is a new gating finding
 * (a non-gating or baseline report does not fail a build), and its viewport set equals the item's
 * exactly when the item gives one.
 */
export function matches(finding: EvalFinding, item: ManifestItem): boolean {
  if (!contentMatches(finding, item)) return false;
  if (!(finding.gating && finding.status === 'new')) return false;
  return !item.viewports || sameSet(finding.viewports, item.viewports);
}

function applicable(item: ManifestItem, opts: ScoreOptions): boolean {
  if (!item.modes.includes(opts.mode)) return false;
  if (item.needs === 'flows' && !opts.flows) return false;
  if (item.needs === 'model' && !opts.model) return false;
  return true;
}

/** The passes the run did not finish. Exit 1 hides this from the exit code (planted bugs always gate), so the gate reads the pages. */
function incompletePassesOf(pages: ScorePage[]): string[] {
  return pages.flatMap((p) => {
    const at = `${p.route} @${p.viewport}`;
    if (p.skipped !== undefined) return [`${at}: skipped for the time budget`];
    if ((p.incomplete?.length ?? 0) > 0) return [`${at}: check threw: ${(p.incomplete as string[]).join(', ')}`];
    return [];
  });
}

const isCompletedPass = (p: ScorePage): boolean => p.skipped === undefined && (p.incomplete?.length ?? 0) === 0 && p.status !== null;

export function scoreRun(
  fullReport: { findings: EvalFinding[]; pages: ScorePage[]; summary: { exitCode: number; budgetExhausted?: boolean } },
  fullManifest: ManifestItem[],
  opts: ScoreOptions,
): Score {
  // perf, security, layout, content and page-basics findings are scored apart (`scorePerf` and the four after it): the gate sees neither them nor their
  // manifest items. A `slow-load` or `slow-request` finding can fail a run, but eval does not score gating.
  const report = { ...fullReport, findings: fullReport.findings.filter((f) => !ADVISORY_CHECKS.includes(f.source)) };
  const manifest = fullManifest.filter((i) => !ADVISORY_CHECKS.includes(i.check));
  const planted = manifest.filter((i) => i.expected === 'finding' && applicable(i, opts));
  const counted = planted.filter((i) => !i.pending);
  const pendingBugs = planted.filter((i) => i.pending);
  const traps = manifest.filter((i) => i.expected === 'no-finding' && i.modes.includes(opts.mode));
  const cleanRoutes = new Set(manifest.filter((i) => i.expected === 'clean' && i.modes.includes(opts.mode)).map((i) => i.route));
  const live = report.findings.filter((f) => f.status !== 'suppressed');
  const found = counted.filter((b) => live.some((f) => matches(f, b))).map((b) => b.id);
  const missed = counted.filter((b) => !found.includes(b.id)).map((b) => b.id);
  const falsePositives = live.filter((f) => !planted.some((b) => contentMatches(f, b)));
  const trapHits = [
    ...new Set(falsePositives.flatMap((f) => traps.filter((t) => contentMatches(f, t)).map((t) => t.id))),
  ];
  const onClean = live.filter((f) => cleanRoutes.has(f.route));
  // a clean control or trap is a claim that nothing is found there; it holds only if a check ran there
  const reached = new Set(report.pages.filter(isCompletedPass).map((p) => p.route));
  const unvisited = manifest.filter((i) => (i.expected === 'clean' || i.expected === 'no-finding') && i.modes.includes(opts.mode) && !reached.has(i.route));
  return {
    applicable: counted.length,
    found,
    missed,
    recall: counted.length === 0 ? 1 : found.length / counted.length,
    falsePositives,
    trapHits,
    exitCode: report.summary.exitCode,
    cleanRouteFindings: onClean.length,
    cleanRouteHits: [...new Set(onClean.map((f) => f.route))].sort(),
    pending: { found: pendingBugs.filter((b) => live.some((f) => matches(f, b))).length, total: pendingBugs.length },
    incompletePasses: incompletePassesOf(report.pages),
    budgetExhausted: report.summary.budgetExhausted === true,
    unvisited: unvisited.map((i) => i.id),
  };
}

/**
 * Scores one CLI run of `eval`: maps what `runCli` collected onto `scoreRun`. Flows replay in `run` mode only,
 * and an eval run never has a model, so a `needs: 'model'` item is never applicable.
 */
export function scoreCliRun(
  run: { mode: EvalMode; findings: EvalFinding[]; passes: ScorePage[]; exitCode: number; budgetExhausted: boolean },
  manifest: ManifestItem[],
): Score {
  return scoreRun(
    { findings: run.findings, pages: run.passes, summary: { exitCode: run.exitCode, budgetExhausted: run.budgetExhausted } },
    manifest,
    { mode: run.mode, flows: run.mode === 'run', model: false },
  );
}

const MATCH_KEYS = ['selectorIncludes', 'request', 'rule', 'url', 'messageIncludes'];
const EXPECTED_VALUES = ['finding', 'no-finding', 'clean'];
const MODE_VALUES = ['crawl', 'run'];
const NEEDS_VALUES = ['flows', 'model'];

/** An item whose `expected`, `modes` or `needs` is a typo scores as nothing: a bug never applicable, a trap that never trips. */
function lintValues(i: ManifestItem): string[] {
  const errors: string[] = [];
  if (!EXPECTED_VALUES.includes(i.expected)) errors.push(`manifest item ${i.id}: expected must be finding, no-finding or clean, got "${String(i.expected)}"`);
  if (!Array.isArray(i.modes) || i.modes.length === 0 || i.modes.some((m) => !MODE_VALUES.includes(m))) {
    errors.push(`manifest item ${i.id}: modes must be a non-empty list of crawl or run, got ${JSON.stringify(i.modes)}`);
  }
  if (i.needs !== undefined && !NEEDS_VALUES.includes(i.needs)) errors.push(`manifest item ${i.id}: needs must be flows or model when set, got "${String(i.needs)}"`);
  return errors;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const shown = (v: unknown): string => (v === undefined ? 'undefined' : JSON.stringify(v));

/** A `match` that is not an object (missing, null, a string, a list) is reported before anything reads its keys. */
function lintMatchShape(i: ManifestItem): string[] {
  return isObject(i.match) ? [] : [`manifest item ${i.id}: match must be an object (use {} for none), got ${shown(i.match)}`];
}

/**
 * `contentMatches` ignores an unknown key (the item would accept any finding of its check), `includes('')` matches
 * everything, `includes(' ')` nearly everything, and a value that is not a string is ignored or throws in scoring.
 */
function lintMatch(i: ManifestItem): string[] {
  const errors: string[] = [];
  for (const [key, value] of Object.entries(i.match)) {
    if (!MATCH_KEYS.includes(key)) errors.push(`manifest item ${i.id}: unknown match key "${key}"; accepted: ${MATCH_KEYS.join(', ')}`);
    else if (typeof value !== 'string') errors.push(`manifest item ${i.id}: match.${key} must be a string, got ${shown(value)}`);
    else if (value === '') errors.push(`manifest item ${i.id}: match.${key} is an empty string`);
    else if (value.trim() === '') errors.push(`manifest item ${i.id}: match.${key} is blank (only whitespace)`);
  }
  return errors;
}

/**
 * Manifest errors that make a score meaningless. An empty `match` on a planted bug would let any finding on the
 * route count as detection; a `pending` item with no reason hides why a bug is not scored, and a reason left
 * behind after the flag is removed is stale.
 */
export function lintManifest(manifest: ManifestItem[]): string[] {
  const errors: string[] = [];
  for (const i of manifest) {
    const shape = lintMatchShape(i);
    // a `match` that is not an object has no keys to lint: say so once and skip every check that reads it
    const hasMatch = shape.length === 0;
    errors.push(...lintValues(i), ...shape, ...(hasMatch ? lintMatch(i) : []));
    if (i.expected === 'clean') {
      if (i.check !== '*') errors.push(`manifest item ${i.id}: a clean item must use check "*", got "${i.check}"`);
      const keys = hasMatch ? Object.entries(i.match).filter(([, v]) => v !== undefined).map(([k]) => k) : [];
      if (keys.length > 0) errors.push(`manifest item ${i.id}: a clean item must have an empty match, got ${keys.join(', ')}`);
    } else if (i.check === '*') {
      errors.push(`manifest item ${i.id}: check "*" is only allowed on a clean item`);
    }
    const rules = ADVISORY_RULE_IDS.get(i.check);
    if (rules && i.expected !== 'clean' && hasMatch && !rules.includes(String(i.match.rule))) {
      errors.push(`manifest item ${i.id}: a ${i.check} item needs match.rule, one of ${rules.join(', ')}`);
    }
    if (hasMatch && i.expected === 'finding' && Object.values(i.match).every((v) => v === undefined)) {
      errors.push(`manifest item ${i.id}: a planted bug needs a non-empty match object (empty match accepts any finding on ${i.route})`);
    }
    if (i.pending && !(i.pendingReason ?? '').trim()) {
      errors.push(`manifest item ${i.id}: a pending item needs a pendingReason that says why no check detects it yet`);
    }
    if (!i.pending && i.pendingReason !== undefined) {
      errors.push(`manifest item ${i.id}: has a pendingReason but is not pending; remove the reason with the flag`);
    }
  }
  return errors;
}

export const PERF_CHECK = 'perf';

/** The rule ids of `packages/spec/src/perf.ts` (`PERF_RULES`; a test keeps them equal): eleven audits, then four budgets. Scripts do not import from `packages/`. */
export const PERF_RULE_IDS = [
  'oversized-image',
  'uncompressed-text',
  'no-cache-static',
  'large-js',
  'heavy-page',
  'slow-api',
  'render-blocking',
  'lazy-offscreen',
  'unused-js',
  'slow-load',
  'slow-request',
  'budget-lcp',
  'budget-cls',
  'budget-transfer',
  'budget-requests',
];

export interface PerfScore {
  applicable: number;
  found: string[];
  missed: string[];
  recall: number;
  falsePositives: EvalFinding[];
  trapHits: string[];
  unreached: string[];
}

export const SECURITY_CHECK = 'security';

/** The rule ids of `packages/spec/src/security.ts` (`SECURITY_RULES`; a test keeps them equal). */
export const SECURITY_RULE_IDS: readonly string[] = [
  'secret-in-url',
  'secret-in-page',
  'mixed-content',
  'cookie-flags',
  'missing-headers',
  'open-cors',
  'server-disclosure',
];

export const LAYOUT_CHECK = 'layout';

/** The rule ids of `packages/checks/src/layout-scan.ts`. */
export const LAYOUT_RULE_IDS: readonly string[] = ['covered', 'spills'];

export const CONTENT_CHECK = 'content';

/** The rule ids of `packages/checks/src/content.ts`. */
export const CONTENT_RULE_IDS: readonly string[] = ['raw-value', 'placeholder-text', 'translation-key', 'stuck-loading'];

/** The checks scored in a section of their own, not by the gate. Eval scores whether a finding is raised, never whether it gates. */
export const PAGE_BASICS_CHECK = 'page-basics';
/** `PAGE_BASICS_RULES` of `packages/spec`. */
export const PAGE_BASICS_RULE_IDS: readonly string[] = ['missing-title', 'repeated-title', 'missing-description', 'missing-lang', 'missing-icon', 'missing-link-preview'];
export const KEYBOARD_CHECK = 'keyboard';
/** The rule ids of `packages/checks/src/keyboard.ts`. */
export const KEYBOARD_RULE_IDS: readonly string[] = ['unreachable', 'invisible-focus', 'focus-trap'];
const ADVISORY_CHECKS: readonly string[] = [PERF_CHECK, SECURITY_CHECK, LAYOUT_CHECK, CONTENT_CHECK, PAGE_BASICS_CHECK, KEYBOARD_CHECK];

export type SecurityScore = PerfScore;
export type LayoutScore = PerfScore;
export type ContentScore = PerfScore;
export type PageBasicsScore = PerfScore;
export type KeyboardScore = PerfScore;

/** The rules a manifest item of an advisory check may name. */
const ADVISORY_RULE_IDS: ReadonlyMap<string, readonly string[]> = new Map([
  [PERF_CHECK, PERF_RULE_IDS],
  [SECURITY_CHECK, SECURITY_RULE_IDS],
  [LAYOUT_CHECK, LAYOUT_RULE_IDS],
  [CONTENT_CHECK, CONTENT_RULE_IDS],
  [PAGE_BASICS_CHECK, PAGE_BASICS_RULE_IDS],
  [KEYBOARD_CHECK, KEYBOARD_RULE_IDS],
]);

/**
 * Scores the findings of one check apart from the gate. A planted item is found by any non-suppressed finding
 * of the check that content-matches it: gating, status and viewports do not count, because this section scores that a
 * finding is raised, not that it gates.
 * A false positive is a finding of the check that no planted item of the mode matches, on any route (clean controls
 * included).
 */
function scoreAdvisory(check: string, report: { findings: EvalFinding[]; pages: ScorePage[] }, manifest: ManifestItem[], mode: EvalMode): PerfScore {
  const items = manifest.filter((i) => i.check === check && i.modes.includes(mode));
  const planted = items.filter((i) => i.expected === 'finding');
  const traps = items.filter((i) => i.expected === 'no-finding');
  const live = report.findings.filter((f) => f.source === check && f.status !== 'suppressed');
  const found = planted.filter((b) => live.some((f) => contentMatches(f, b))).map((b) => b.id);
  const falsePositives = live.filter((f) => !planted.some((b) => contentMatches(f, b)));
  const trapHits = [...new Set(falsePositives.flatMap((f) => traps.filter((t) => contentMatches(f, t)).map((t) => t.id)))];
  // a trap on a page the run never opened tests nothing (D193), the same rule `scoreRun` applies to traps and clean routes
  const reached = new Set(report.pages.filter(isCompletedPass).map((p) => p.route));
  return {
    applicable: planted.length,
    found,
    missed: planted.filter((b) => !found.includes(b.id)).map((b) => b.id),
    recall: planted.length === 0 ? 1 : found.length / planted.length,
    falsePositives,
    trapHits,
    unreached: items.filter((i) => !reached.has(i.route)).map((i) => i.id),
  };
}

export function scorePerf(report: { findings: EvalFinding[]; pages: ScorePage[] }, manifest: ManifestItem[], mode: EvalMode): PerfScore {
  return scoreAdvisory(PERF_CHECK, report, manifest, mode);
}

export function scoreSecurity(report: { findings: EvalFinding[]; pages: ScorePage[] }, manifest: ManifestItem[], mode: EvalMode): SecurityScore {
  return scoreAdvisory(SECURITY_CHECK, report, manifest, mode);
}

/** Unlike perf and security, both fixture apps score it: a layout finding of either app is planted or a false positive. */
export function scoreLayout(report: { findings: EvalFinding[]; pages: ScorePage[] }, manifest: ManifestItem[], mode: EvalMode): LayoutScore {
  return scoreAdvisory(LAYOUT_CHECK, report, manifest, mode);
}

/** As layout, both fixture apps score it. */
export function scoreContent(report: { findings: EvalFinding[]; pages: ScorePage[] }, manifest: ManifestItem[], mode: EvalMode): ContentScore {
  return scoreAdvisory(CONTENT_CHECK, report, manifest, mode);
}

/** The held-out app scores no perf and no security: an item of one in its manifest would be scored nowhere, so it is an error. */
const lintHeldOut = (check: string, manifest: ManifestItem[]): string[] =>
  manifest.filter((i) => i.check === check).map((i) => `held-out-vite does not score ${check}; remove ${i.id}`);

/** It is not changed for P4, so it scores no perf. */
export function lintHeldOutPerf(manifest: ManifestItem[]): string[] {
  return lintHeldOut(PERF_CHECK, manifest);
}

export function lintHeldOutSecurity(manifest: ManifestItem[]): string[] {
  return lintHeldOut(SECURITY_CHECK, manifest);
}

/** The pass bar of an advisory section: 100 percent recall, no false positive, every item's route reached. */
function gateAdvisory(check: string, score: PerfScore): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (score.recall < 1) reasons.push(`${check} recall ${(score.recall * 100).toFixed(0)}%, missed: ${score.missed.join(', ')}`);
  if (score.falsePositives.length > 0) {
    const hits = score.trapHits.length ? `, trap hits: ${score.trapHits.join(', ')}` : '';
    const each = score.falsePositives.map((f) => `${String(f.details?.ruleId ?? '?')} ${f.route} ${f.message}`).join('; ');
    reasons.push(`${score.falsePositives.length} ${check} false positive(s)${hits}: ${each}`);
  }
  if (score.unreached.length > 0) reasons.push(`${check} item(s) not reached: ${score.unreached.join(', ')}`);
  return { pass: reasons.length === 0, reasons };
}

export function gatePerf(score: PerfScore): { pass: boolean; reasons: string[] } {
  return gateAdvisory(PERF_CHECK, score);
}

export function gateSecurity(score: SecurityScore): { pass: boolean; reasons: string[] } {
  return gateAdvisory(SECURITY_CHECK, score);
}

export function gateLayout(score: LayoutScore): { pass: boolean; reasons: string[] } {
  return gateAdvisory(LAYOUT_CHECK, score);
}

export function gateContent(score: ContentScore): { pass: boolean; reasons: string[] } {
  return gateAdvisory(CONTENT_CHECK, score);
}

export function scorePageBasics(report: { findings: EvalFinding[]; pages: ScorePage[] }, manifest: ManifestItem[], mode: EvalMode): PageBasicsScore {
  return scoreAdvisory(PAGE_BASICS_CHECK, report, manifest, mode);
}

export function gatePageBasics(score: PageBasicsScore): { pass: boolean; reasons: string[] } {
  return gateAdvisory(PAGE_BASICS_CHECK, score);
}

/** As layout, both fixture apps score it. */
export function scoreKeyboard(report: { findings: EvalFinding[]; pages: ScorePage[] }, manifest: ManifestItem[], mode: EvalMode): KeyboardScore {
  return scoreAdvisory(KEYBOARD_CHECK, report, manifest, mode);
}

export function gateKeyboard(score: KeyboardScore): { pass: boolean; reasons: string[] } {
  return gateAdvisory(KEYBOARD_CHECK, score);
}

export function gate(score: Score): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (score.recall < 1) reasons.push(`recall ${(score.recall * 100).toFixed(0)}%, missed: ${score.missed.join(', ')}`);
  if (score.applicable > 0 && score.exitCode !== 1) reasons.push(`planted bugs present but the run exited ${score.exitCode}`);
  if (score.falsePositives.length > 0) {
    reasons.push(
      `${score.falsePositives.length} false positive(s)${score.trapHits.length ? `, trap hits: ${score.trapHits.join(', ')}` : ''}: ${score.falsePositives
        .map((f) => `${f.source} ${f.route} ${f.selector ?? f.message}`)
        .join('; ')}`,
    );
  }
  if (score.cleanRouteFindings > 0) reasons.push(`${score.cleanRouteFindings} finding(s) on clean control route(s): ${score.cleanRouteHits.join(', ')}`);
  if (score.incompletePasses.length > 0) {
    reasons.push(`${score.incompletePasses.length} page pass(es) did not complete, so a clean control or trap on them tested nothing: ${score.incompletePasses.join('; ')}`);
  }
  if (score.unvisited.length > 0) reasons.push(`clean control(s) and trap(s) whose route no completed page pass reached: ${score.unvisited.join(', ')}`);
  if (score.budgetExhausted) reasons.push('the run exhausted its budget, so it did not test everything');
  if (score.pending.found > 0) {
    reasons.push(`${score.pending.found} pending item(s) are now detected; remove the pending flag and its reason from the manifest in the change that added the check`);
  }
  return { pass: reasons.length === 0, reasons };
}
