import type { APIRequestContext, Browser, Page } from 'playwright';
import type { ColorScheme, Flow, HttpOptions, PerfThresholds, Screen, Spec, Suppression } from '@smokejumper/spec';
import type { RunApp } from './app-version';
import type { PageShowed } from './coverage';
import type { LighthouseSummary, PerfContext } from './perf';
import type { RequestLogEntry } from './request-log';
import type { SecurityContext } from './security';
import type { StoredAnomaly } from './analysis-schema';
import type { StoredReviewCoverage, StoredReviewFinding, StoredReviewJudgment, StoredReviewKnown, StoredReviewPageAnswer, StoredReviewStoredAnswer, StoredReviewSummary, StoredReviewVisualAnswer } from './review-schema';
import type { StoredReviewIdea, StoredReviewInstruction } from './review-own-schema';

export type CheckId =
  | 'overflow'
  | 'duplicate-requests'
  | 'console'
  | 'failed-requests'
  | 'a11y'
  | 'broken-links'
  | 'vitals'
  | 'perf'
  | 'security'
  | 'layout'
  | 'content'
  | 'page-basics'
  | 'outside-links'
  | 'keyboard';
export type FindingSource = CheckId | 'flow' | 'page';
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface RequestRef {
  method: string;
  url: string;
  status?: number;
  resourceType?: string;
  failure?: string;
}
export interface Viewport {
  width: number;
  height: number;
  isMobile: boolean;
}

export interface LinkStatus {
  status: number | null;
  contentType?: string;
  error?: string;
  finalUrl?: string;
  /** The probe stopped at a redirect whose Location is on another origin; `finalUrl` is that Location, never fetched. */
  leftOrigin?: true;
  /** The probe stopped before requesting `finalUrl` because the `skip` predicate named it; `status` is null and nothing was sent to it. */
  skipped?: true;
  /** The last URL a redirect led on to before the probe gave up (no answer, too many redirects); `status` is null. */
  lastUrl?: string;
  method: 'HEAD' | 'GET';
}
export interface LinkStatusCache {
  /** `again`: asks once more, whatever an earlier answer was. */
  check(url: string, again?: boolean): Promise<LinkStatus>;
}
export type CreateLinkStatusCache = (request: APIRequestContext) => LinkStatusCache;

export interface CheckContext {
  readonly route: string;
  readonly url: string;
  readonly origin: string;
  readonly viewport: Viewport;
  readonly suppressions: readonly Suppression[];
  readonly devServer: boolean;
  readonly phase: () => string;
  /**
   * Whether the page is only opened yet, by the pass, by the judge or at the start of a flow: nobody has acted on it, so
   * what it sends it sends by itself. Absent where the page is never acted on.
   */
  readonly opening?: () => boolean;
  readonly links: LinkStatusCache;
  readonly excludes: readonly string[];
  /**
   * Whether a link to `pathname` is left alone: an exclude glob matches it, or the pass carries credentials (a saved
   * sign-in, http access) and the path is a logout or delete path (`isDestructivePath`). A check that requests or
   * follows links asks this before it requests one.
   */
  readonly isSkippedPath: (pathname: string) => boolean;
  /** Origins of an API on another host (config `apiOrigins`): failed fetch and XHR requests to them are reported like same-origin ones. */
  readonly apiOrigins?: readonly string[];
  /** `checks.duplicate-requests.crossOrigin: true`: duplicate-requests also counts requests to any other origin. */
  readonly duplicateCrossOrigin?: boolean;
  /** The pass has no sign-in and no `http` access, so a 401 may be the right answer to it (D455). Absent: it may have one. */
  readonly anonymous?: boolean;
  /** Config `crawl.excludeQuery`: an address with one of these parameters may act (D438). Absent: the default list. */
  readonly excludeQuery?: readonly string[];
  /** Config `loginPaths`: the paths where the app signs a visitor in (D481). Absent: the default list. */
  readonly loginPaths?: readonly string[];
  /** This attempt's request log; valid from `collect()` on, once the recorder has settled and joined Resource Timing. */
  readonly requests?: () => readonly RequestLogEntry[];
  /** Thresholds and the viewport role of this pass, for the `perf` check. */
  readonly perf?: PerfContext;
  /** The rule switches of the config, for the `security` check. */
  readonly security?: SecurityContext;
  /** Config `checks.a11y`, for the `a11y` check. Absent means nothing of it gates. */
  readonly a11y?: A11yContext;
}
/** `checks.a11y` of the config: with `gate`, a critical or serious violation fails the run (D408). */
export interface A11yContext {
  readonly gate: boolean;
}
export interface RawFinding {
  checkId: FindingSource;
  severity: Severity;
  gating: boolean;
  message: string;
  target: string;
  selector?: string;
  request?: RequestRef;
  details?: Record<string, unknown>;
  suppressedBy?: Suppression;
  /**
   * The other distinct texts that the check folded into this finding (one target), each with what is its own. The report
   * builder reads each as a finding of its own, so a rule of the config must cover every one of them.
   */
  alsoSeen?: Array<Omit<RawFinding, 'checkId' | 'target' | 'alsoSeen'>>;
  /** Set by the run (or a judgement of the whole run), never by a page's check: a dark pass saw it (D572). */
  colorScheme?: 'dark';
}
export interface CheckSession {
  setup(page: Page): Promise<void>;
  collect(page: Page): Promise<void>;
  evaluate(): Promise<RawFinding[]>;
  metrics?(): Record<string, number | null>;
  warnings?(): string[];
  /**
   * The rule ids, or the check's own id where the cut is not by rule, whose findings on this page are not all there: a list was cut
   * (security: 20 a rule, 60 a page; overflow: 5000 elements, 10 page-scroll findings), or the check answered from part of its
   * data (the page HTML past 2 MB, response headers it could not read). Read after `evaluate`; it becomes `pages[].capped`.
   */
  capped?(): string[];
  /** What this page shows about the run as a whole, read after `evaluate`: see `CheckPlugin.runRules`. */
  runFacts?(): string[];
  /**
   * What the check finds only by using the page, such as by pressing keys (D602). Called once, after everything else of the
   * pass is read and saved, so that nothing it moves can change another check's finding, a picture or the request log.
   * Called only when the page was loaded and did not stall. A probe that throws is a warning, never an incomplete page.
   */
  probe?(page: Page): Promise<ProbeResult>;
  /**
   * The browser was put back to how a flow starts (D648): what a listener check learned about the visitor from earlier
   * requests, such as a sign-in, no longer holds. What it found stays.
   */
  reset?(): void;
}
export interface ProbeResult {
  findings: RawFinding[];
  warnings?: string[];
  /** As `CheckSession.capped`: what the probe did not get to. */
  capped?: string[];
}
/**
 * A rule that means nothing when every page of the run says `clear` of it (`CheckSession.runFacts`). A page that was not
 * read says nothing, which keeps the findings. When they are left out, `run.looked.rulesOff` names the rule, so that a
 * comparison never calls one fixed, and the run warns `why`.
 */
export interface RunRule {
  readonly rule: string;
  readonly clear: string;
  readonly why: string;
}
/** What a check is told about the run when it is asked which of its rules the run leaves out (`CheckPlugin.rulesOff`). */
export interface RunScope {
  readonly devServer: boolean;
  /** The rule switches of the config, as `CheckContext.security` has them. */
  readonly security?: SecurityContext;
}
export interface CheckPlugin {
  readonly id: CheckId;
  readonly listener: boolean;
  /**
   * The rules of this check that the run leaves out, by the config or by `--dev-server` (v0.4 design, section 4): a finding of such
   * a rule is never made, so its absence says nothing. An entry is a rule id (`unused-js`), or `<rule id>:<subject>` for one part of
   * a rule that has parts (`missing-headers:content-security-policy`, the `details.ruleId` and `details.subject` of its findings).
   * The check answers from the lists and conditions it applies itself, never from a copy. Absent: it leaves none out.
   */
  rulesOff?(run: RunScope): string[];
  /** The rules of this check that are judged once the last page is done (`RunRule`). */
  readonly runRules?: readonly RunRule[];
  /**
   * What the check judges once the run is over, after `runRules`: it gets every finding of the run and what each page showed
   * (`runFacts`; none for a run that broke off), and gives back the findings of the run: less what it takes back, and with
   * what only the run as a whole can say (D582).
   */
  judgeRun?(findings: readonly PlacedFinding[], pages: readonly PageShowed[]): PlacedFinding[];
  /**
   * Work of the check's own once the last page is done and the browser is closed, such as requests to other sites (D600).
   * Not called for a run that broke off.
   */
  afterRun?(run: AfterRunInput): Promise<AfterRunResult>;
  /**
   * Whether the check cannot give its result without a live page (D292). Default: yes for a check that reads the page, no for a
   * `listener` one. A page pass that finds the page stuck (D291) closes it, and marks `incomplete` every check that needs it and
   * could not finish. A check that sets `false` is advisory: it reads what it can, says in its own warnings what it could not
   * read, and reports from what it holds (the request log, the responses), so a stall never makes it `incomplete`.
   */
  readonly needsPage?: boolean;
  create(ctx: CheckContext): CheckSession;
}

/** What `CheckPlugin.afterRun` is told about the run. */
export interface AfterRunInput {
  /** What each page said (`CheckSession.runFacts`). */
  readonly pages: readonly PageShowed[];
  /** The globs of `exclude`, `--exclude` and `crawl.exclude`. */
  readonly excludes: readonly string[];
  /** Config `crawl.excludeQuery`; absent: the default list. */
  readonly excludeQuery?: readonly string[];
  /** When the run must end, in ms since the epoch. */
  readonly deadline: number;
}
export interface AfterRunResult {
  findings: PlacedFinding[];
  warnings: string[];
  /** The check did not look, and says why in `warnings`: it leaves `run.looked.checks`. */
  off?: true;
  /** What the check was asked to look at and did not check, redacted: `run.looked.unchecked`. */
  unchecked?: string[];
}

/** A finding with the place it was found at, as the outcome of a run holds it. */
export type PlacedFinding = RawFinding & { route: string; url: string; viewport: number; specId?: string; evidence: Evidence };

export interface Evidence {
  screenshot?: string;
  trace?: string;
  requestLog?: string;
  specFile?: string;
  specLine?: number;
  /** The pictures of the element the finding names, one for each screen width that has one, narrowest first (D410). */
  pictures?: FindingPicture[];
}
/** A picture of a finding with marks drawn on it (D410). */
export interface FindingPicture {
  /** Relative to the run folder. */
  path: string;
  viewport: number;
  /** A box is drawn round the element. */
  box: boolean;
  /** A dashed line is drawn at the right edge of the screen, which is this many px wide. */
  edge?: number;
}
/**
 * Why a finding is ignored. `by` says where it was written (D413): `config` for the config's `ignore`, `file` for `smokejumper/ignore.json`,
 * absent for a spec file and in a report written before 0.4.0.
 */
export interface FindingSuppression extends Suppression {
  by?: 'config' | 'file';
}

/** A screen size of a run (D411). `viewport` and `viewports` everywhere else in the report hold its `width`. */
export interface RunScreen {
  name: string;
  width: number;
  height: number;
}

/** What a run was told to leave out (D412): the globs of the config and the command line, and the first paths they matched, sorted; `more` counts the rest. */
export interface RunExcluded {
  patterns: string[];
  paths: string[];
  more: number;
  /** how many globs there were, written only when `patterns` may not list them: a crawl of another site */
  patternCount?: number;
  /** how many distinct links `crawl.excludeQuery` left out; no name or value of them is stored (D438) */
  byQuery?: number;
}

export interface Finding {
  id: string;
  fingerprint: string;
  /**
   * sha256 of the check, the normalised target and the rule, without the route: the same defect on many
   * routes shares one. Reports show one row per groupKey. Absent in reports written before it existed.
   */
  groupKey?: string;
  source: FindingSource;
  severity: Severity;
  status: 'new' | 'baseline' | 'suppressed';
  gating: boolean;
  route: string;
  url: string;
  /** The distinct URLs of the group's raw findings, sorted, at most 20; written only when there are two or more (D311). */
  urls?: string[];
  viewports: number[];
  /** Only for a finding that dark passes alone saw (D572); its fingerprint holds the scheme. */
  colorSchemes?: Array<'dark'>;
  message: string;
  selector?: string;
  request?: RequestRef;
  evidence: Evidence;
  suppression?: FindingSuppression;
  details?: Record<string, unknown>;
}

export interface StepResult {
  /** Why a step was not run (D437): what the rules could not do with its sentence. */
  reason?: string;
  /** Set on a step that was not run because several elements have its name (D646): a model is not the only way out. */
  cause?: 'ambiguous';
  index: number;
  text: string;
  status: 'passed' | 'healed' | 'failed' | 'skipped-budget' | 'skipped-no-model';
  resolvedBy?: 'cache' | 'rules' | 'model';
  error?: string;
}
export interface FlowResult {
  specId: string;
  route: string;
  flowId: string;
  viewport: number;
  status: 'passed' | 'healed' | 'failed' | 'skipped-budget' | 'skipped-no-model' | 'error';
  attempts: number;
  /** Set (true) when the flow passed or healed only on a retry; absent otherwise. */
  flaky?: boolean;
  steps: StepResult[];
  expect?: {
    text: string;
    status: 'passed' | 'failed' | 'skipped-budget' | 'skipped-no-model';
    proposed?: unknown;
    error?: string;
  };
  modelCalls: number;
  durationMs: number;
  error?: string;
  /** Set (true) in a report for a flow of a `status: draft` spec, which never fails the run; absent otherwise (D440). */
  draft?: true;
}
export interface Judgment {
  specId: string;
  route: string;
  invariant: string;
  verdict: 'pass' | 'fail' | 'unsure' | 'skipped-budget';
  reason: string;
  evidence: Evidence;
  /** the id of the user's instruction this verdict is about (D595); `invariant` then holds its words */
  instruction?: string;
}

export interface Logger {
  debug(msg: string): void;
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}
export interface FlowExecutor {
  run(
    page: Page,
    input: {
      spec: Spec;
      flow: Flow;
      baseURL: string;
      setPhase(phase: string): void;
      /** true before the flow opens its first page, false as its first action is made (`CheckContext.opening`) */
      setOpening?(opening: boolean): void;
      runDir: string;
      /** records an address that a step was not allowed to open (D452); given as it is, masked by the pass */
      noteSkipped?(route: string): void;
      /** `crawl.excludeQuery` (D438): of several links to an address that one of these names, a step takes none */
      excludeQuery?: string[];
    },
  ): Promise<FlowResult>;
  /** warnings gathered so far (cache and pricing warnings, changed targets); read after the flow passes */
  warnings?(): string[];
}
/**
 * What the judge would have been given for a spec, saved when no model verdict was made (D236), so a coding agent's own
 * model can judge the invariants. Paths are relative to the run directory.
 */
export interface JudgeInput {
  specId: string;
  route: string;
  url: string;
  viewport: number;
  /** the screenshot of the widest page pass of the spec (D474); `screenshots/<spec id>-judge.png` for a spec with no page pass */
  screenshot: string;
  /** the page text of the same pass (redacted); `snapshots/<spec id>-judge.yml` for a spec with no page pass */
  snapshot: string;
  /** why no model verdict was made: no model, the budget ran out, the call failed, or it gave no verdict for an invariant */
  reason: 'no model' | 'budget' | 'call failed' | 'no verdict';
  /** The pictures and the text are of the page as the run first loaded it, before any journey (D474). Absent in an earlier report. */
  firstVisit?: true;
  /**
   * The same page at the narrowest width of the run (D444). Absent for a run at one width and when that picture could not
   * be taken.
   */
  narrow?: {
    viewport: number;
    screenshot: string;
    /**
     * The slices of the whole page that the page pass took at this width (D442): `shown` is the height in px they show
     * together and `of` the height of the page (`FULL_PAGE_MAX_HEIGHT` where only the full picture tells it: at least
     * that high). `of` is absent for a box that scrolls
     * inside the page, and both are when a picture could not be read.
     */
    slices?: { screenshots: string[]; shown?: number; of?: number };
  };
}
export interface Judge {
  /** baseURL: the app origin; a page on another origin is never sent to the model */
  judge(page: Page, input: { spec: Spec; runDir: string; baseURL: string }): Promise<Judgment[]>;
  warnings?(): string[];
}
export interface AuthStates {
  storageStatePath(name: string): Promise<string>;
  /**
   * Signs in again once per run (the saved state looked expired). Resolves to the state file's path, or null
   * when the state has no setup script and cannot be refreshed.
   */
  refresh?(name: string): Promise<string | null>;
  /** True when the state's entry names a `setup` script. */
  hasSetup?(name: string): boolean;
}

export interface SpecTarget {
  spec: Spec;
  url: string;
  viewports: number[];
  /** Absent: light alone (D572). */
  colorSchemes?: ColorScheme[];
  flowViewport: number | null;
}
export interface RunPlan {
  mode: 'crawl' | 'run';
  baseURL: string;
  targets: SpecTarget[];
  /** How long a page or a link that could not be reached rests before it is asked for again (D633). Default 30 s. */
  lostWaitMs?: number;
  /** `auth`: a key of the config's `auth`; every crawled page without a spec of its own `auth` is requested with it. */
  crawl?: {
    startURL: string;
    maxPages: number;
    excludes: string[];
    viewports: number[];
    colorSchemes?: ColorScheme[];
    auth?: string;
    /** the sign-ins of the config, when the crawl uses none of them: a page that is sent to the login page names them */
    signIns?: string[];
    /**
     * What a run that GitHub gives no secrets lacks: the sign-in of the crawl itself (`crawl`), and the specs that sign in, which `specs`
     * of the plan does not hold. `all` has both kinds in the order of the project, which decides between two patterns.
     */
    withheld?: { crawl: boolean; specs: Spec[]; all: Spec[] };
    obeyRobots?: boolean;
  };
  /** The screens of the run (D411): the height of each width a page is opened at. A width with no screen here has its own size (`screenForWidth`). */
  screens?: Screen[];
  specs: Spec[];
  excludes: string[];
  /**
   * The globs of `exclude` and `--exclude` (D412), which `excludes` and `crawl.excludes` hold as well: a page that a redirect
   * leads into one of them is not checked, and no probe follows a redirect into one.
   */
  leftOut?: string[];
  /** Config `crawl.excludeQuery` (D438): a link with one of these parameters is neither visited nor requested by the link check. */
  excludeQuery?: string[];
  concurrency: number;
  devServer: boolean;
  runDir: string;
  deadline: number;
  /** Paths that count as the login page (config `loginPaths`); default `DEFAULT_LOGIN_PATHS`. */
  loginPaths?: string[];
  /** Config `http` (D154): headers, basic-auth credentials and the TLS opt-out, applied to every context of the run. */
  http?: HttpOptions;
  /** Config `apiOrigins`, as origins. */
  apiOrigins?: string[];
  /** Config `capture`: `fullPage` saves a full-page screenshot with each page pass; `hide` leaves the boxes of these selectors out of it. Absent means off. */
  capture?: { fullPage: boolean; hide?: readonly string[] };
  /** Config `perf`: the thresholds of the `perf` check's audits. Absent means `DEFAULT_PERF`. */
  perf?: { thresholds: PerfThresholds; gateBudgets?: boolean; longRequests?: readonly string[] };
  /** Config `checks.security.rules`. Absent means every rule is on. */
  security?: SecurityContext;
  /** Config `checks.a11y`. Absent means accessibility findings do not gate. */
  a11y?: A11yContext;
  /** The checks the config switches off, which `deps.checks` does not hold: the run only names them (`run.looked.off`). */
  checksOff?: CheckId[];
}
/**
 * What a run reports as it goes, beside the progress lines (D341). `label` is the label of the progress line; `url` is
 * redacted like every URL in the report. An event holds labels, redacted URLs, counts and times, never the message of a finding.
 */
export type RunEvent =
  | { type: 'round'; round: number; pages: number }
  | { type: 'pass-start'; label: string; route: string; url: string; width: number; kind: 'page' | 'flows'; scheduled: number }
  | {
      type: 'pass-end';
      label: string;
      route: string;
      url: string;
      width: number;
      kind: 'page' | 'flows';
      /** `skipped`: the time budget ran out before the pass began; `not-loaded`: the pass has a finding of check `page`. */
      outcome: 'ok' | 'findings' | 'not-loaded' | 'skipped';
      findings: number;
      durationMs: number;
      finished: number;
      scheduled: number;
    };

export interface RunDeps {
  checks: CheckPlugin[];
  browser?: Browser;
  auth?: AuthStates;
  flows?: FlowExecutor;
  judge?: Judge;
  /** Save the judge's input for specs with invariants when no model verdict is made (`judgeInputs`, D236); off for `--no-judge`. */
  captureJudgeInputs?: boolean;
  log: Logger;
  /** Called with each `RunEvent`. A listener that throws is ignored: it never stops a run (D341). */
  onEvent?: (event: RunEvent) => void;
  /**
   * Applied to every text the run saves in its folder that a page can fill (the strings of a request log, the text of a page, the
   * input of a judge): the caller's known secrets and home folder, which `core` does not know. Only the files change: a finding,
   * its fingerprint and what a check reads are made from the text as the page gave it.
   */
  scrubSaved?: (text: string) => string;
}
export interface PageResult {
  route: string;
  url: string;
  viewport: number;
  specId?: string;
  kind: 'page' | 'flows';
  status: number | null;
  durationMs: number;
  metrics: Record<string, number | null>;
  screenshot?: string;
  /** The address the last flow ended on, when that is another page than the one the flows started on, on its origin, masked by `maskPageAddress`; `kind: 'flows'` only. */
  endedOn?: string;
  /** The whole page, `screenshots/<key>-full.png` (at most 12,000 px tall), relative to the run directory; `kind: 'page'` only. */
  screenshotFull?: string;
  /** The slices of the page from the top to its end or to the limit of the width (12,000 or 7,000 px), `screenshots/<key>-part<n>.png`, relative to the run directory; `kind: 'page'` only (D442). */
  screenshotParts?: string[];
  /** A box scrolls inside the page (an app shell): `screenshotFull` is its first screen, and `screenshotParts`, where taken, are of the box, each as high as the window (D442). */
  innerScroller?: true;
  /** Where `screenshotParts` stop short of the page: the px they reach, and the height of the page (of the box, with `innerScroller`). */
  slicesEnd?: { at: number; of: number };
  /** The page's text (accessibility snapshot, redacted), relative to the run directory; `kind: 'page'` only (D232). */
  snapshot?: string;
  trace?: string;
  requestLog?: string;
  /** The Lighthouse run of this route (`--lighthouse`), on the narrowest page entry for mobile and the widest for desktop. Advisory. */
  lighthouse?: LighthouseSummary;
  skipped?: 'time';
  /**
   * The page was sent on to another place of its origin, `to` (a route, masked); `kind: 'page'` only (D571). With `expected`
   * the spec's `redirectsTo` named that place and nothing on it was checked; without, the checks ran where it landed.
   */
  redirect?: { to: string; expected: boolean };
  /** The pass ran in dark mode (D572). Absent for a light one. */
  colorScheme?: 'dark';
  /**
   * Pathnames (no query, masked by `maskPath`, sorted, distinct) this pass did not request because it carries
   * credentials and they are logout or delete paths. Absent when none.
   */
  skippedPaths?: string[];
  /** Ids of the checks that threw in `collect` or `evaluate` on this pass (D140). Absent when every check completed. */
  incomplete?: string[];
  /**
   * The checks that did not finish on this pass: the same as `incomplete`, but kept on the pages of a draft spec too, where
   * `buildReport` drops `incomplete` (their findings never gate). `incomplete` and the exit code are unchanged. Absent when every
   * check finished. `buildReport` writes it from `incomplete` when the pass wrote none.
   */
  unfinished?: string[];
  /**
   * The rule ids, or check ids where the cut is not by rule, whose findings on this page are not all there: a list was cut here,
   * or a check answered from part of its data (see `CheckSession.capped`; also a check that needs no page and ran after a stall).
   * Sorted, distinct. `buildReport` adds the a11y rules it cut for the route. Absent when nothing was.
   */
  capped?: string[];
}
export interface ReportDraft {
  route: string;
  /** relative to the run directory */
  file: string;
  drafted: 'model' | 'skeleton';
}

export interface RunOutcome {
  pages: PageResult[];
  findings: PlacedFinding[];
  flows: FlowResult[];
  judgments: Judgment[];
  judgeInputs: JudgeInput[];
  warnings: string[];
  /**
   * Every pathname (masked by `maskPath`, sorted, distinct) the run did not request because it carried credentials and
   * the path is a logout or delete path: each page's `skippedPaths` and the ones crawl admission skipped (D304).
   * Absent when none; `buildReport` writes it as `run.safety`.
   */
  skippedPaths?: string[];
  /**
   * Pathnames (masked, sorted, distinct) crawl admission did not visit because an exclude glob matched, in any crawl.
   * A path in `skippedPaths` is not listed here. Absent when none; `buildReport` writes one warning, no report field.
   */
  excludedPaths?: string[];
  /** the paths of `excludedPaths` that a page was asked for and a redirect or a script took to an excluded page: kept whatever their own name is (D412) */
  leftOutByRedirect?: string[];
  /** How many distinct links were left out by their query (D438). Absent when none. */
  queryLinks?: number;
  /** The auth state name a crawl used for its pages (`plan.crawl.auth`). Absent when the crawl had none, and in every other run. */
  crawlAuth?: string;
  /**
   * Present for every crawl, absent in a run. `maxPages` is the page limit; `moreFound` is the number of distinct URLs
   * (the hash of a hash page kept) that passed every admission test and were not visited only because of it, so a floor, 0 when the
   * crawl ended on its own (D309).
   */
  crawl?: { maxPages: number; moreFound: number };
  /** The route of the page a crawl started on. Absent in a run, and when that page is not among the pages. */
  startRoute?: string;
  /**
   * The version the page pass that was asked to read it found (`readAppVersion`: the first page job), already cleaned by
   * `cleanAppVersion` (D347). Absent when none was asked or none was found.
   */
  appVersion?: { version: string; source: 'meta' | 'next-data' | 'header' };
  /** The words and the icon of the site, from the pass that reads the version (D543). Absent when none was read. */
  site?: RunSite;
  /** What the run looked at, written by the run itself from what it did (`lookedOf`); `buildReport` writes it as `run.looked`. */
  looked?: RunLooked;
  startedAt: string;
  durationMs: number;
  budgetExhausted: boolean;
}
export type ExecuteRun = (plan: RunPlan, deps: RunDeps) => Promise<RunOutcome>;

export interface Baseline {
  version: 1;
  createdAt: string;
  entries: Array<{
    fingerprint: string;
    source: FindingSource;
    route: string;
    message: string;
    /** of a finding that dark passes alone saw (D572): a run without dark cannot find it again (D621) */
    colorSchemes?: Array<'dark'>;
    /** of one accepted while light was not read: the fingerprint of the same fault in light, which the entry covers too (D620) */
    lightFingerprint?: string;
  }>;
}

export interface ChangedFile {
  path: string;
  status: 'A' | 'M' | 'D';
}
export interface ImpactSummary {
  affected: string[];
  reason: Record<string, string[]>;
  escalated: boolean;
  escalations: Array<{
    file: string;
    rule: 'global' | 'unmapped' | 'deleted' | 'git-error' | 'tsconfig-unreadable' | 'basepath-unknown';
    detail: string;
  }>;
  changedFiles: ChangedFile[];
  ignoredFiles: string[];
  newRoutes: string[];
  warnings: string[];
}

/** One uncommitted file: `status` is the two characters of `git status --porcelain` (`^[ MADRCUT?!]{2}$`), `path` as git gives it. */
export interface RunGitFile {
  status: string;
  path: string;
}

/**
 * The git state of the working tree a run read (D346). `changedFiles` is a count. `dirty: null` with
 * `changedFiles: null`: the commit was read, the uncommitted changes were not (git was too slow, or failed). `notCompared`: how many
 * git-lfs files (`filter=lfs`) read modified in the work tree and were not compared, so are not in `changedFiles` (D346 (6));
 * absent when there are none, and set only with `dirty` true or with `dirty` null and the reason `filters`.
 * `files` (v0.4) names the first 30 uncommitted files, `moreFiles` how many more there were (at least 1, absent when none): a path
 * is redacted and cut at 200 characters, and a folder may stand for the files in it. Both are absent in a report of 0.3.
 */
export interface RunGit {
  commit: string;
  branch: string | null;
  dirty: boolean | null;
  changedFiles: number | null;
  notCompared?: number;
  files?: RunGitFile[];
  moreFiles?: number;
}

/** What a run looked at (v0.4 design, section 4). `checks`: the ids of the checks that ran. `rulesOff`: see `CheckPlugin.rulesOff`. */
export interface RunLooked {
  checks: string[];
  rulesOff: string[];
  /** The ids of the checks that `checks.<id>.enabled: false`, or `ci.checks` of a `run --ci`, switched off, sorted (D580, D610). Absent when none. */
  off?: string[];
  /**
   * The addresses of other sites that `outside-links` was to check and did not, redacted and sorted (D600): a finding
   * about one of them that the run lacks is not fixed. Absent when it checked them all.
   */
  unchecked?: string[];
  /** How many more such addresses there were than `unchecked` holds. */
  uncheckedMore?: number;
}

/** What a CI run did with AI: none asked for, a model to call, or one asked for and no key to call it with. */
export interface RunCi {
  ai: 'off' | 'on' | 'no-key';
  /** Only ever `false` (`ci.gate`): the job passes whatever the run found, and `summary.exitCode` keeps its own verdict (D677). */
  gate?: false;
  /**
   * What was left out because GitHub gives the run no secrets (0.10.0): a pull request from a fork, or Dependabot. The sign-ins by name,
   * and the specs that need one of them (at most 50; `more` counts the rest). A crawl that lacks its own sign-in may name no spec.
   */
  withheld?: { why: 'fork' | 'dependabot'; signIns: string[]; specs: string[]; more: number };
}

/**
 * One setting of `RunConfig`. `items`: the entries of a setting that is a list (`exclude`, `ignore`), each cut by itself, so that a
 * comparison can say which entry came or went although `value` is one cut line; `moreItems` counts the entries past the limit. Both
 * are absent for a setting that is no list or that is stored as a count, and in a report written before 0.4.0 (D419).
 */
export interface RunSetting {
  key: string;
  value: string;
  state: 'default' | 'changed' | 'set';
  default?: string;
  items?: string[];
  moreItems?: number;
}

/** A flow as its spec asks for it. */
export interface AskedFlow {
  id: string;
  steps: string[];
  expect?: string;
}

/**
 * What one spec asked for when the run read it (D419): only what decides what is checked and how it is judged. `run`: `yes`, or why
 * the spec did not run (`not-chosen` by `--spec`, `--tag` or `--changed`; `excluded` by `exclude`). `digest`: a SHA-256 of the whole
 * masked content, so that a text that was cut still reads as changed. `cut`: the text was left out because the report holds enough
 * of it; the digest still tells a change.
 */
export interface AskedSpec {
  id: string;
  route: string;
  run: 'yes' | 'not-chosen' | 'excluded';
  status: 'draft' | 'approved';
  viewports?: number[];
  colorSchemes?: ColorScheme[];
  flows: AskedFlow[];
  invariants: string[];
  /** the `ignore` and `allow` entries of the spec's `checks` */
  ignores: Array<{ check: string; pattern: string; reason?: string }>;
  budgets?: { lcpMs?: number; cls?: number; transferKb?: number; requests?: number };
  /** the spec's `url`, `auth` (the name of the state) and `checks.duplicate-requests.crossOrigin: true`; absent when the spec sets none (D423) */
  url?: string;
  auth?: string;
  crossOrigin?: true;
  digest: string;
  cut?: true;
}

/** Every spec the run read, by id, also those it did not run; `more` counts the specs past the limit. */
export interface RunAsked {
  specs: AskedSpec[];
  more: number;
}

/**
 * The config and the command line of a run as a report stores them (v0.4 design, section 3). The setting values are text, made
 * by the allowlist of `CONFIG_REFERENCE` (`report`) and `FLAG_REFERENCE`, then redacted and cut to 200 characters by `buildReport`.
 * `file` is the name of the config file, never its path; `null`: there was none. `env` holds the names of the environment
 * variables that changed the run, never their values.
 */
export interface RunConfig {
  file: string | null;
  /** `default`: the default of the tool that made the run, as `value` is written; only on a `changed` setting, and absent in a report written before 0.4.0. */
  settings: RunSetting[];
  flags: Array<{ name: string; value: string }>;
  env: string[];
}
/**
 * Why something about the git state is not known (`ReportMeta.gitReason`). `index-flags`: an entry of the index is marked
 * assume-unchanged or skip-worktree and its file is there, so `status` cannot say whether the file was edited (D346 (3a)).
 * `filters`: every file that reads modified in the work tree is a git-lfs file (`filter=lfs`), and with every filter off such a
 * file cannot be compared with what git stored (D346 (6)).
 */
export const GIT_REASONS = ['not-a-repo', 'no-git', 'no-commit', 'timeout', 'error', 'index-flags', 'filters'] as const;
export type GitReason = (typeof GIT_REASONS)[number];

export interface ReportMeta {
  toolVersion: string;
  runId: string;
  mode: 'crawl' | 'run';
  /** the group the run was filed under (`--run-id`), null for an unnamed run */
  runName?: string | null;
  /** the command that made the run; `mode` stays `run` for a `baseline` without `--crawl` */
  command?: 'run' | 'crawl' | 'baseline';
  baseURL: string;
  devServer: boolean;
  judge: 'off' | 'advisory';
  /** the run sent a header or basic auth to the site (`hasHttpAccess` of the run's `http`); `buildReport` writes it as `run.httpAccess` (D357) */
  httpAccess?: true;
  changed?: { base: string };
  /** Set for `run --ci` only; `buildReport` writes it as `run.ci`. */
  ci?: RunCi;
  /** Absent: git was not read. `null`: it was read and is not known (`gitReason` says why). */
  git?: RunGit | null;
  /** Set when `git` is null or `git.dirty` is null, and never otherwise. */
  gitReason?: GitReason;
  /** The version of the app under test and where it came from; absent when nothing gave one (D347). */
  app?: RunApp;
  /** The config and flags snapshot; `buildReport` writes it as `run.config`. Absent when the caller made none. */
  config?: RunConfig;
  /** What the specs asked for (D419), already scrubbed of the known secrets; `buildReport` cuts it and writes it as `run.asked`. Absent when the caller made none. */
  asked?: RunAsked;
  /** The screens the run had (D411); `buildReport` writes those of the widths its pages have as `run.screens`. */
  screens?: readonly Screen[];
  impact?: ImpactSummary;
  newRoutes?: string[];
  drafts?: ReportDraft[];
  /** What the run was told to leave out (D412): the globs to store and the paths left out before it started; `buildReport` writes `run.excluded`. */
  excluded?: { patterns: string[]; paths: string[]; patternCount?: number };
  /** A crawl of a site that is not the project's own; `buildReport` writes `run.anonymous`. */
  anonymous?: true;
  modelCalls: number;
  costUsd: number;
  /** the message of the error that stopped the run early; the report then has exit code 2 */
  crash?: string;
}

/** What the site says of itself (D543): its title and its description, masked and cut, and its icon as a PNG the tool drew. */
export interface RunSite {
  title?: string;
  tagline?: string;
  /** relative to the run folder */
  icon?: string;
}

export interface Report {
  schemaVersion: 1;
  tool: { name: 'smokejumper'; version: string };
  run: {
    id: string;
    /** absent in a report written before 0.2.0: read it as null */
    runName?: string | null;
    mode: 'crawl' | 'run';
    /** absent in a report written before 0.2.0: read it as `mode` */
    command?: 'run' | 'crawl' | 'baseline';
    startedAt: string;
    durationMs: number;
    baseURL: string;
    devServer: boolean;
    changed?: { base: string };
    /** A `run --ci` (D610). Absent for every other run, and in a report written before 0.7.0. */
    ci?: RunCi;
    judge: 'off' | 'advisory';
    /** The paths a run with credentials did not request (D304): at most 50, sorted; `more` counts the rest. Absent when none. */
    safety?: { skippedPaths: string[]; more: number };
    /** The key of the config's `auth` that a crawl requested its pages with (D322). Absent when it used none. */
    crawlAuth?: string;
    /** `true` when the run sent `http.headers` or `http.credentials` (`SMOKEJUMPER_HEADERS` included) to the site (D357). Absent otherwise, and in a report written before 0.3.0. */
    httpAccess?: true;
    /** Whether the run used a sign-in: headers or basic auth, a crawl's saved sign-in, or a pass of a spec with `auth`. Absent in a report written before 0.4.0. */
    signedIn?: boolean;
    /** A crawl's page limit and how many more URLs it found than it visited (D309). Absent in a run, and in a report written before 0.3.0. */
    crawl?: { maxPages: number; moreFound: number };
  /** The route of the page a crawl started on. Absent in a run, and when that page is not among the pages. */
  startRoute?: string;
    /** The commit, branch and dirty state of the working tree the run read (D346). Absent in a report written before 0.3.0; `null`: read and not known. */
    git?: RunGit | null;
    /** Why `git` is null or `git.dirty` is null. Absent otherwise. */
    gitReason?: GitReason;
    /** The version of the app under test and where it came from (D347). Absent when nothing gave one, and in a report written before 0.3.0. */
    app?: RunApp;
    /** What the site says of itself on the first page of the run, and its icon (D543). Absent when it says nothing, and in a report written before 0.6.0. */
    site?: RunSite;
    /** The config and the flags of the run, as it ran (v0.4). Absent in a report written before 0.4.0 and where the caller stored none. */
    config?: RunConfig;
    /** What the run looked at, so a later comparison can tell "fixed" from "not looked for" (v0.4). Absent in a report written before 0.4.0. */
    looked?: RunLooked;
    /** What the specs of the project asked for (D419). Absent for a crawl of another site, a run with no config, and in a report written before 0.4.0. */
    asked?: RunAsked;
    /** The screen sizes of the run, narrowest first (D411). Absent in a report written before 0.4.0: read the widths from `pages`. */
    screens?: RunScreen[];
    /** The routes the run was told to leave out (D412). Absent when it was told of none, and in a report written before 0.4.0. */
    excluded?: RunExcluded;
    /** A crawl of a site that is not the project's own (D152): it read no specs, baseline or ignore file (D413). Absent otherwise, and in a report written before 0.4.0. */
    anonymous?: true;
  };
  summary: {
    exitCode: 0 | 1 | 2 | 3;
    pages: number;
    findings: number;
    gating: number;
    new: number;
    baseline: number;
    suppressed: number;
    /**
     * `flaky`: flows that passed or healed only on a retry. `needModel`: flows of an approved spec that
     * were skipped for want of a model (they make the exit code 3; a draft spec's never do).
     * Both are absent in reports written before they existed. `ambiguous`: those of `needModel` that were stopped by a
     * name several elements have (D646); absent when there is none.
     */
    flows: { passed: number; healed: number; failed: number; skipped: number; flaky?: number; needModel?: number; ambiguous?: number };
    judgments: { pass: number; fail: number; unsure: number; skipped: number };
    modelCalls: number;
    costUsd: number;
    budgetExhausted: boolean;
    /**
     * What would fail the run if the draft specs were approved (D449): draft specs with such a failure, findings, failed
     * journeys. Absent when there is none, and in a report written before it existed.
     */
    draftFailures?: { specs: number; findings: number; journeys: number };
    /** the routes of the run but those it could not check, and all of them (D563); absent in a report written before */
    routesChecked?: number;
    routesTried?: number;
  };
  pages: PageResult[];
  findings: Finding[];
  /** the problems that reach most pages or come from the server, as a second view of `findings` (D560); written only when non-empty */
  siteWide?: SiteWideEntry[];
  flows: FlowResult[];
  judgments: Judgment[];
  /** the judge's input for specs no model judged, for an agent to judge (D236); written only when non-empty */
  judgeInputs?: JudgeInput[];
  impact?: ImpactSummary;
  newRoutes: string[];
  /** drafts of specs for new routes, written under `<run dir>/drafts/` (run --changed) */
  drafts?: ReportDraft[];
  warnings: string[];
  /** an agent's advisory review of the pages, attached by `smokejumper review --ingest`; never gates (D233) */
  review?: {
    reviewer: { model?: string; harness?: string };
    /** ISO time */
    ingestedAt: string;
    /** `pages`: a review of a pack of routes; `judge-only`: verdicts only, no page reviewed (D314). Absent in a review stored before 0.3.0. */
    kind?: 'pages' | 'judge-only';
    /** a small model read the pages and the pictures (`review --level economy`); absent for the thorough level and in a review of before 0.8.0 */
    level?: 'economy';
    findings: StoredReviewFinding[];
    /** what the pack offered and what the reviewer said it looked at (D314); absent for a judge-only review and when the run had no readable `review/pack.json` */
    coverage?: StoredReviewCoverage;
    /** an agent's verdicts on invariants no model judged (D236); advisory, apart from the top-level `judgments` of the CLI judge */
    judgments?: StoredReviewJudgment[];
    /** which question of the visual pass was answered for which page and width (D443); absent when no answer file said */
    answers?: StoredReviewVisualAnswer[];
    /** the same for an answer that names no width: a pack asks each question once per page; absent when no answer file said */
    pageAnswers?: StoredReviewPageAnswer[];
    /** What an earlier run's review reported on the pages of this one and was not checked again; in no total. */
    known?: StoredReviewKnown[];
    /** the picture jobs whose answer was read in an earlier run and used again; absent when each was read for this one */
    storedAnswers?: StoredReviewStoredAnswer[];
    /** what was found and what to do first, in 1 to 5 bullets of the reviewer; each names findings that the ingest checked (D541) */
    summary?: StoredReviewSummary[];
    /** the user's instructions of the pack, in the user's words, and what became of each (D595); absent when there was none */
    instructions?: StoredReviewInstruction[];
    /** usability ideas, at most 3 a page and 10 a run (D596): not findings, and counted nowhere; absent when the answer gave none */
    ideas?: StoredReviewIdea[];
  };
  /**
   * why this run has no AI page review, recorded by `smokejumper review --not-run <reason>` (D315): `unattended` when no person could
   * answer (CI, a scheduled or headless run), `declined` when a person was asked and said no or did not answer. Absent when nobody
   * recorded a status. A full `review --ingest` removes it; a judge-only ingest keeps it. Never gates.
   */
  reviewStatus?: {
    state: 'not-run';
    reason: 'unattended' | 'declined';
    /** ISO time */
    recordedAt: string;
  };
  /**
   * an agent's advisory analysis of the run statistics, attached by `smokejumper analyze --ingest`; never gates (D269).
   * `compare` is the run the statistics were compared with (a run reference or a run id), null when there was none.
   */
  analysis?: {
    reviewer: { model?: string; harness?: string };
    /** ISO time */
    ingestedAt: string;
    compare: string | null;
    anomalies: StoredAnomaly[];
  };
  /**
   * what the anomaly scan of the code counted and flagged, without a model: at the end of every `run`, `crawl` and `baseline`
   * (D406) and by `smokejumper analyze --print` (D318). `passes` is the number of page passes with a request log it read,
   * `flags` the number of flagged items, `items` the first 100 of them. Never gates.
   */
  analysisStats?: {
    /** ISO time */
    computedAt: string;
    passes: number;
    flags: number;
    items?: AnalysisItem[];
    /** the earlier run the flags about change were measured against (a run reference or a run id) */
    comparedWith?: string;
    /** why no earlier run was compared */
    compareNote?: string;
  };
}

/**
 * One problem (the findings of one report card that are new) that is on most pages or that the server causes. `owner` is who can
 * mend it as far as the findings show it, else `unknown`.
 */
export interface SiteWideEntry {
  groupKeys: string[];
  title: string;
  source: FindingSource;
  severity: Severity;
  gating: boolean;
  /** how many routes hold one of the new findings */
  pages: number;
  findings: number;
  /** the first of those routes; `moreRoutes` counts the others */
  routes: string[];
  moreRoutes: number;
  kind: 'every-page' | 'server';
  owner: 'hosting' | 'shared-layout' | 'third-party' | 'unknown';
}

/** One flagged item of the anomaly scan (D406): a place to look, never a finding. */
export interface AnalysisItem {
  /** `F1`, `F2`, ... as in `analysis/stats.json` */
  id: string;
  /** which rule flagged it, such as `outlier-transfer`; free text, so that a later kind still reads */
  kind: string;
  route: string;
  viewport: number;
  /** `METHOD path` of the call the item is about */
  endpoint?: string;
  /** what was measured, as one sentence */
  message: string;
}

export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};
