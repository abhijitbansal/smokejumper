/**
 * Data the CLI adds to `renderHtml` that `report.json` does not hold: request counts and sizes, the purpose of a route and
 * the limits a spec sets. The types live here and the computation in `packages/cli` (D14: `report` imports neither `spec`
 * nor `cli`). Every part is optional: a render with none of them draws what the report alone can say.
 */

/** One network call of a page, reduced to what a reader scans. */
export interface NetworkCall {
  method: string;
  /** as `callPath` gives it; at most 300 characters */
  path: string;
  /** of a failed or cancelled call */
  resourceType?: string;
  status?: number;
  failure?: string;
  ms?: number;
  transferBytes?: number;
  /** of a failed call: the request for a page that did not load, which the browser stopped */
  pageDidNotLoad?: boolean;
}

/** The request log of one page pass, summarised. */
export interface NetworkPage {
  route: string;
  viewport: number;
  /** relative to the run directory */
  requestLog: string;
  requests: number;
  /** null when no entry of the log has a size */
  transferBytes: number | null;
  /** the whole count; `failed` is capped */
  failedCount: number;
  /** at most 25, by address; the whole run lists at most 1,000 failed and cancelled calls, one failed call of a failing pass always */
  failed: NetworkCall[];
  /** the calls the browser stopped with no status of 400 or more: not failures (D407). The whole count; `cancelled` is capped */
  cancelledCount?: number;
  cancelled?: NetworkCall[];
  /** at most 3, slowest first */
  slowest: NetworkCall[];
  thirdParty: {
    requests: number;
    transferBytes: number | null;
    /** 0 to 1; null when it cannot be computed */
    share: number | null;
  };
}

export interface NetworkSummary {
  pages: NetworkPage[];
  /** page passes with no usable request log, and why */
  notAnalyzed: Array<{ route: string; viewport: number; reason: string }>;
}

/**
 * What a spec says about its route. `budgets`, `criticality` and `reviewed` have the shapes of `PerfBudgets`, `Criticality`
 * and `SpecReviewed` of the spec package (`SpecFrontmatter`); `report` cannot import `spec`, so they are written out here.
 */
export interface RouteSpecFacts {
  route: string;
  purpose?: string;
  summary?: string;
  criticality?: 'high' | 'normal' | 'low';
  tags?: string[];
  budgets?: { lcpMs?: number; cls?: number; transferKb?: number; requests?: number };
  reviewed?: { at: string; model?: string; harness?: string };
}

/** The performance settings of the config that the report shows: the limits a Network row names are the run's own (Fable F42). */
export interface PerfConfigFacts {
  heavyPageKb: number;
  gateBudgets: boolean;
  /** `perf.slowApiMs`: a call over this many ms is a tip */
  slowApiMs: number;
  /** `perf.slowWarnMs`: a page load or request over this many ms warns */
  slowWarnMs: number;
  /** `perf.slowFailMs`: over this many ms it fails the run */
  slowFailMs: number;
}

/**
 * How many of the newest run folders the scan opens for the run to compare with (D337, and design section 4: the scan opens up to
 * 60 folders and keeps up to 20 matching runs). The sentence "No earlier run ... was found in the 60 newest run folders" says it.
 * The CLI scan has its own `SCAN_FOLDERS`; `packages/cli/test/report-scan-folders.test.ts` holds the two equal.
 */
export const PREVIOUS_SCAN_FOLDERS = 60;

/** A measure of a page in this run and in the earlier one. The shape of `NumberDelta` of the CLI, which `report` cannot import. */
export interface PreviousDelta {
  current: number;
  previous: number;
  delta: number;
}

/** A page that got slower or heavier than the limits since the earlier run; `lcpMs` and `transferBytes` are null when a run has no value. */
export interface PreviousPage {
  route: string;
  path: string;
  viewport: number;
  lcpMs: PreviousDelta | null;
  transferBytes: PreviousDelta | null;
  /** the rules that fired: the ones of `CompareFlag` that say a page got worse; at least one */
  flags: Array<'regression-lcp' | 'regression-transfer'>;
}

/** `no-pages`: no page of this run was measured (a `run --changed` that selected nothing, pages skipped or with no request log), so a comparison would only count the earlier run's pages as missing. */
export type PreviousNone = 'no-earlier-run' | 'outside-runs-dir' | 'unreadable' | 'no-pages';

/**
 * The change since the run `analyze` would compare with (D337). `worse` lists at most 20 pages, `worseTotal` counts them all;
 * `compared` is the pages both runs have, `newPages` those only this run has, `gonePages` those only the earlier one has (a run
 * that did not visit every page, such as `run --changed`, has the rest of the earlier run in `gonePages`: the copy says "not in this run").
 * Made when the page is rendered, from the runs on disk then; never a key of `report.json`.
 */
export type PreviousRun =
  | { ref: string; startedAt: string; how: 'group' | 'command-and-base-url'; compared: number; worseTotal: number; worse: PreviousPage[]; newPages: number; gonePages: number }
  | { none: PreviousNone };

/** The limits of the comparison data (0.4.0). The CLI cuts to these when it builds `CompareExtras`; the page draws what it is given. */
export const COMPARE_LIST_MAX = 20;
/** the longest message of a `CompareProblem`, in characters */
export const COMPARE_MESSAGE_MAX = 200;
/** the most rows of settings that changed between two runs */
export const COMPARE_CONFIG_MAX = 30;
/** the most earlier runs one page compares with */
export const COMPARE_RUNS_MAX = 10;
/** the most points of the history strip */
export const HISTORY_MAX = 20;
/** the most page trends listed */
export const TRENDS_MAX = 20;

/** A problem as a comparison lists it: one row for a `groupKey`, with the routes folded into a count. `moreRoutes` is how many routes past the first are not named. */
export interface CompareProblem {
  groupKey: string;
  id?: string;
  source: string;
  level: 'must' | 'should' | 'look' | 'ignored';
  route: string;
  routes: number;
  viewports: number[];
  message: string;
  moreRoutes?: number;
}

/** At most `COMPARE_LIST_MAX` rows; `total` counts them all. */
export interface ProblemList {
  rows: CompareProblem[];
  total: number;
}

/** A page whose speed or weight changed against an earlier run; `lcpMs` and `transferBytes` are null when a run has no value. */
export interface ComparePage {
  route: string;
  path: string;
  viewport: number;
  before: { lcpMs: number | null; transferBytes: number | null };
  now: { lcpMs: number | null; transferBytes: number | null };
  changed: Array<'lcp' | 'transfer'>;
}

/** At most `COMPARE_LIST_MAX` rows; `total` counts them all. */
export interface PageList {
  rows: ComparePage[];
  total: number;
}

/** Why a comparison may not mean what it seems to: the two runs differ in a way that changes what they look at. */
export type CompareNote =
  | 'tool-version'
  | 'base-url'
  | 'command'
  | 'incomplete'
  | 'auth'
  | 'http-access'
  | 'dev-server'
  | 'viewports'
  | 'no-record';

/** A screen size of a comparison: its width, and its name in words where the run that had it recorded one. */
export interface SizeSaid {
  width: number;
  name: string | null;
}

/** The screen sizes two runs did not share (D411): new in the later one, gone from it, and the widths whose height changed. */
export interface SizesChanged {
  added: SizeSaid[];
  removed: SizeSaid[];
  resized: Array<SizeSaid & { then: number; now: number }>;
}

/**
 * What a change of coverage does (D419). `less`: this run looked at less; `softer`: it judged more softly; `narrowed`: specs were left
 * out for this one call (`--spec`, `--tag`, `--changed`); `more` and `stricter`: the reverse of the first two; `neutral`: something
 * changed and takes nothing away (a rename, a move; D423). Only `less` and `softer` warn.
 */
export type CoverageEffect = 'less' | 'softer' | 'narrowed' | 'more' | 'stricter' | 'neutral';

/** What changed: a thing that is checked, or something that decides how it is judged. */
export type CoverageKind =
  | 'route' | 'size' | 'check' | 'rule' | 'spec' | 'flow' | 'step' | 'expect' | 'invariant'
  | 'setting' | 'flag' | 'ignore' | 'budget' | 'status' | 'auth' | 'cross-origin';

/**
 * Why it changed, as far as the two reports tell. `exclude`: left out by a glob; `spec-gone`: its spec was deleted; `not-chosen`: by
 * `--spec`, `--tag` or `--changed`; `stopped`: the run ended early; `page-limit`: the page limit of the crawl; `unknown`: between two
 * crawls, not known; `not-run`: not known, and no crawl could have found it; `moved`: a spec that names another route now;
 * `renamed`: a spec or a flow under another name; `tool-default`: a setting that is the default in both runs, of two tool versions;
 * `unread-links`: the crawl could not read the links of its start page.
 */
export type CoverageCause = 'exclude' | 'spec-gone' | 'not-chosen' | 'refused' | 'redirected' | 'unread-links' | 'stopped' | 'page-limit' | 'unknown' | 'not-run' | 'moved' | 'renamed' | 'tool-default';

/**
 * One change, structured, so that the page, the terminal and the Markdown say it with the same words. `subject` is what it is
 * about: the spec id for a step, an expectation, an invariant, a budget, an ignore or a status (`flow` names the flow), the key for a
 * setting, the flag for a flag; `''` for a kind whose `names` say it all (routes, sizes, checks, rules, specs). `count` is how many;
 * `names` at most `COVERAGE_NAMES_MAX` of them. `then` and `now` are the two values of a setting, a budget or a status that has one.
 */
export interface CoverageChange {
  effect: CoverageEffect;
  kind: CoverageKind;
  subject: string;
  flow?: string;
  /** the route of the spec that `subject` names */
  route?: string;
  count: number;
  names: string[];
  then?: string;
  now?: string;
  cause?: CoverageCause;
}

/** One line of a spec that was put in or taken out. */
export interface SpecLine {
  sign: '+' | '-';
  part: 'flow' | 'step' | 'expect' | 'invariant' | 'ignore' | 'budget' | 'status' | 'size' | 'url' | 'auth' | 'crossOrigin';
  /** the flow of a step or an expectation */
  flow?: string;
  text: string;
}

/** A spec that differs between the two runs. `more`: lines past the limit; `notStored`: the text changed and a report does not hold it. */
export interface SpecDiff {
  id: string;
  route: string;
  change: 'added' | 'removed' | 'changed';
  lines: SpecLine[];
  more: number;
  notStored?: true;
}

/**
 * Why a problem that failed the earlier run does not fail this one and is not called fixed (D423). Still there: `baseline`, `draft`,
 * `setting` (a setting that decides it differs), `unknown` (the reports do not tell) and `ignored`. Not looked for: `exclude` (its page
 * was left out), `page`, `width`, `check`, `rule`, `flow`, `spec`, `spec-auth` (its spec signs in another way), `auth`,
 * `http-access`. `not-compared`: a list was cut, or a setting that decides whether it is there differs or was not recorded.
 */
export type LostReason =
  | 'baseline' | 'draft' | 'setting' | 'unknown' | 'ignored'
  | 'exclude' | 'page' | 'width' | 'scheme' | 'check' | 'rule' | 'flow' | 'spec' | 'spec-auth' | 'auth' | 'http-access' | 'unchecked' | 'not-compared';

/** A failed earlier run that says what the chosen comparison does not: the line is `Run <ref> <what>.` (D423). */
export interface FailedRun {
  ref: string;
  what: string;
}

/** A problem that failed the earlier run, does not fail this one and is not fixed. Its level is the one it failed with. */
export interface SoftenedProblem extends CompareProblem {
  because: LostReason;
}

/** The limits of the coverage data: the names of one change, the changes, the specs that differ and the lines of one. */
export const COVERAGE_NAMES_MAX = 10;
export const COVERAGE_CHANGES_MAX = 60;
export const COVERAGE_SPECS_MAX = 30;
export const COVERAGE_LINES_MAX = 40;

/**
 * What this run was asked to check and how it judged, against the earlier one (D419). `changes`: `less` first, then `softer`,
 * `narrowed`, `more`, `stricter`. `totals` counts all changes by effect. `comparable`: the two runs are of one command and address and
 * both finished; without it no headline is drawn. `specsRecorded`: which runs recorded their specs.
 */
export interface CoverageDiff {
  changes: CoverageChange[];
  totals: Record<CoverageEffect, number>;
  comparable: boolean;
  specsRecorded: { then: boolean; now: boolean };
  specs: SpecDiff[];
  specsTotal: number;
  /** every problem that failed the earlier run, is not fixed and does not fail this one; `by` counts all of them by why */
  softened: { rows: SoftenedProblem[]; total: number; by?: Partial<Record<LostReason, number>> };
  /** the other problems that are ignored now: they did not fail the earlier run */
  ignoredNow: ProblemList;
}

/** What a run was asked to check, for the history: null where the run did not record its specs. */
export interface CheckedCounts {
  routes: number;
  /** the screen widths the run loaded a page at (D423) */
  sizes?: number;
  flows: number | null;
  steps: number | null;
}

/** One earlier run, and what changed from it to this one. */
export interface ComparedRun {
  ref: string;
  startedAt: string;
  command: string;
  baseURL: string;
  toolVersion: string;
  verdict: 'PASS' | 'FAIL' | 'INCOMPLETE';
  commit?: string;
  branch?: string;
  how: 'group' | 'command-and-base-url' | 'chosen';
  fresh: ProblemList;
  fixed: ProblemList;
  nowGating: ProblemList;
  still: number;
  nowIgnored: number;
  unseen: number;
  notCompared: number;
  /**
   * What the earlier run had that this one did not. `widths`: screen sizes not used on some page that this run did load; `flows`:
   * user journeys that did not run as far; `rules`: rules that are off in this run and were on in the earlier one; `cut`: routes on
   * which a list was cut by its own limit in either run. Page data only: it is never a key of `report.json`.
   */
  notChecked: { problems: number; pages: number; widths: number; checks: number; flows: number; rules: number; cut: number };
  slower: PageList;
  faster: PageList;
  transferCompared: boolean;
  /** the settings that differ, at most `COMPARE_CONFIG_MAX` rows; null when one of the runs did not record its config */
  config: { rows: Array<{ key: string; now: string; then: string; added?: string[]; removed?: string[] }>; total: number } | null;
  /** what this run checked less or judged more softly; absent when it could not be told */
  coverage?: CoverageDiff;
  /** only on the run the page opens on, when it warns of nothing and a comparison with a failed earlier run does */
  failedBefore?: FailedRun;
  notes: CompareNote[];
  /** what the `viewports` note says; absent when the two runs used the same sizes */
  sizes?: SizesChanged;
}

/** One run of the history strip; `current` is the run the page is of. */
export interface HistoryPoint {
  ref: string;
  startedAt: string;
  verdict: 'PASS' | 'FAIL' | 'INCOMPLETE';
  must: number;
  should: number;
  medianLcpMs: number | null;
  pages: number;
  /** what the run was asked to check; absent in data made before D419 */
  checked?: CheckedCounts;
  current: boolean;
}

/** One measure of one page over the runs of the history; `values` has a null where a run has no value. */
export interface PageTrend {
  route: string;
  path: string;
  viewport: number;
  metric: 'lcp' | 'cls' | 'inp' | 'transfer';
  values: Array<number | null>;
  median: number;
  current: number;
  state: 'slower' | 'faster' | 'steady';
}

/** What the comparison section draws. Made when the page is rendered, from the runs on disk then; never a key of `report.json`. */
export interface CompareExtras {
  runs: ComparedRun[];
  selected: string | null;
  none?: PreviousNone;
  history: HistoryPoint[];
  historyCut: boolean;
  trends: PageTrend[];
  trendsTotal: number;
}

export interface ReportExtras {
  network?: NetworkSummary;
  specs?: RouteSpecFacts[];
  perf?: PerfConfigFacts;
  previous?: PreviousRun;
  /** 0.4.0; `previous` stays until the comparison section replaces it */
  compare?: CompareExtras;
  /** 0.4.0: the one line that says what a setting does, by its key (`CONFIG_REFERENCE[].doc`, which `report` may not import: D14) */
  settingDocs?: Readonly<Record<string, string>>;
}
