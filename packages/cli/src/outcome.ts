import type { Report } from '@smokejumper/core';
import type { Io } from './io';
import type { Given } from './next-steps/types';

/** The verdict a run prints: exit 0 PASS, exit 1 FAIL, any other INCOMPLETE. */
export type Verdict = 'PASS' | 'FAIL' | 'INCOMPLETE';

/**
 * What a command did, as a next-step hint needs it (design section 2, `next-steps/`). One member per command, so a rule is
 * typed to its command. Every field has a default (`EMPTY_FACTS`): a command that stops early
 * leaves the rest as it was, so a failed outcome is as complete as a successful one.
 */
export interface InitFacts {
  /** a config file was written by this command */
  configCreated: boolean;
  /** a config file of any name was already in the folder */
  configExisted: boolean;
  framework: string | null;
  /** the address the config points at (a new starter's, or the existing config's baseURL), for a hint that names a crawl */
  startURL: string | null;
  /** nothing was written because a config above the folder is the one commands use here */
  configAbove: boolean;
  /** the workflow of `--ci` is there and the config says how the app starts, so `ci` can be tried here */
  ciReady: boolean;
}

export interface AuthFacts {
  sub: 'from-chrome' | 'login';
  /** the key of the config's `auth` that was asked for */
  name: string | null;
  /** a storage state file was written */
  saved: boolean;
  /** how many specs of the project use this sign-in (`auth: <name>`); null when a spec could not be read. `run` is offered after a sign-in only when there is one */
  specs: number | null;
}

/** The result of a run, a crawl or a baseline that got as far as a report: what the report itself says. */
export interface RunReportFacts {
  /** null: no report was made (a usage error, no config, an unreachable site) */
  verdict: Verdict | null;
  findings: number;
  gating: number;
  warnings: number;
  /** spec drafts the run wrote for new routes */
  drafts: number;
  /** routes of the diff that no spec covers */
  newRoutes: string[];
  /** `<name>/<id>` or `<id>` of the run folder */
  runRef: string | null;
  reportPath: string | null;
  /** how many specs the project holds; null when they were not read (a failure before, a crawl of another site) */
  specs: number | null;
  /** a crawl of a site that is not the project's own */
  anonymous: boolean;
}

/** What a next-step hint also needs of a run: how it was made and how it compares with the one before. Set beside `RunReportFacts`. */
export interface RunHintFacts {
  /** `run` or `crawl`: what the command ran (a `baseline` runs one or the other) */
  via: 'run' | 'crawl';
  /** the address the run was made against: the page a crawl started at (user info and query are dropped when a hint prints it), else the origin; null before one was known */
  url: string | null;
  /** the origin that a `--project` crawl visited when it is not the origin of the config's `baseURL`, which `run`, `plan` and `baseline` read: a hint for them names it with `--base-url` or offers no command; else null */
  crawledOrigin: string | null;
  /** an earlier run of the same group, or of the same command and address, is on disk */
  earlierRun: boolean;
  /** problems new, fixed or failing only now since that run; 0 with no earlier run or when the tool's version differs */
  changedSince: number;
  /** page passes skipped because the time budget ran out */
  skippedPasses: number;
  /** the report says a budget (time or model spend) ran out */
  budgetExhausted: boolean;
  /** findings the baseline file holds out of the gate in this run */
  baselined: number;
  /** flows that did not run (the report's `flows.skipped`): for want of a model or of a budget, so `--no-model` may leave them without actions */
  flowsSkipped: number;
}

export type RunFacts = RunReportFacts & RunHintFacts;

export interface BaselineFacts extends RunFacts {
  /** entries in the baseline file after the command; null when it wrote none */
  entries: number | null;
}

export interface ImpactFacts {
  affected: number | null;
  newRoutes: number;
  /** how many of the new routes have a parameter in the path (`/products/[id]`): no page can be drafted from the pattern */
  newDynamic: number;
  escalated: boolean;
}

export interface RoutesFacts {
  routes: number | null;
  withoutSpec: number | null;
}

export interface ReportFacts {
  /** the run's report was opened in the browser, not only printed */
  opened: boolean;
  reportPath: string | null;
}

export interface RunsFacts {
  runs: number | null;
  /** the latest run has an earlier run to compare with (`compare` with no argument would work) */
  comparable: boolean;
  /** `<name>/<id>` or `<id>` of the run `report` with no argument opens (the latest one that has a report.html); null: `report` would find none */
  latestReport: string | null;
  /** run folders that were listed with a warning because their report.json or plan pack could not be read */
  unreadable: number;
}

export interface LogsFacts {
  sub: 'list' | 'show';
  logs: number | null;
}

export interface ReviewFacts {
  mode: 'pack' | 'ingest' | 'check' | 'not-run';
  /** `<name>/<id>` or `<id>` of the run reviewed */
  runRef: string | null;
  /** how many spec edits an accepted ingest left as proposals; 0 otherwise */
  specUpdates: number;
}

export interface AnalyzeFacts {
  mode: 'pack' | 'print' | 'ingest';
  runRef: string | null;
}

export interface IgnoreFacts {
  /** entries of `smokejumper/ignore.json` after the command; null when it was not read */
  entries: number | null;
}

export interface CompareFacts {
  /** the newer run of the two, `<name>/<id>` or `<id>` */
  runRef: string | null;
  /** the older run, the one the newer is compared with */
  withRef: string | null;
  /** the choice was written to `compare.json` (a run outside the runs directory is drawn once and not kept) */
  persisted: boolean;
}

export interface HistoryFacts {
  /** runs in the list; null when none was made */
  runs: number | null;
  /** `--route` was given */
  route: boolean;
}

export interface PlanFacts {
  mode: 'draft' | 'pack' | 'refresh' | 'ingest';
  /** spec files written by a draft or an ingest; a pack and a refresh pack write none */
  drafted: number;
  /** drafts whose flows are waiting in `spec-proposals.json` for the user's yes */
  proposals: number;
}

export interface SpecFacts {
  sub: 'proposals' | 'accept';
  proposals: number | null;
  accepted: boolean;
}

export interface CommentFacts {
  /** `created` or `updated`, from the GitHub answer */
  action: string | null;
}

export interface CiFacts {
  /** how many runs wrote a report; null with `--print` and before one was tried */
  runs: number | null;
}

export interface SkillsFacts {
  sub: 'install' | 'status';
  /** installed or updated copies (install), or copies that `status` found not current and that `install` can fix or skip (an obsolete file is neither) */
  changed: number;
  /** status: copies of the project that are not installed (`skills install` writes them) */
  missing: number;
  /** status: copies of the project that are older than this version and not edited (`skills install` updates them) */
  outdated: number;
  /** status: copies, in the project or in the home folder, that differ from the bundled ones in a way that is not just older (`skills install` leaves them, `--force` replaces them) */
  edited: number;
  /** status: copies in the home folder that are older and not edited (`skills install --global` updates them) */
  outdatedHome: number;
  /** status: copies of the project that are there (current, older or edited) */
  installed: number;
  /** status: the same for the home folder. `skills install` is not offered to a project that holds none while the home folder does: that is a choice, not a gap */
  installedHome: number;
  /** status: the one agent whose copies the project holds, when the other has none: `missing` leaves the other out, and the install is offered for this one only (R16); null for both or none */
  agentOnly: 'claude' | 'agents' | null;
}

export interface FactsByCommand {
  init: InitFacts;
  auth: AuthFacts;
  crawl: RunFacts;
  impact: ImpactFacts;
  routes: RoutesFacts;
  run: RunFacts;
  ci: CiFacts;
  baseline: BaselineFacts;
  ignore: IgnoreFacts;
  report: ReportFacts;
  runs: RunsFacts;
  logs: LogsFacts;
  review: ReviewFacts;
  analyze: AnalyzeFacts;
  compare: CompareFacts;
  history: HistoryFacts;
  plan: PlanFacts;
  spec: SpecFacts;
  comment: CommentFacts;
  skills: SkillsFacts;
}

export type CommandName = keyof FactsByCommand;

/** The commands in the order `buildProgram` registers them. */
export const COMMAND_NAMES: readonly CommandName[] = [
  'init', 'auth', 'crawl', 'impact', 'routes', 'run', 'ci', 'baseline', 'ignore', 'report', 'runs', 'logs', 'review', 'analyze', 'compare', 'history', 'plan', 'spec', 'comment', 'skills',
];

/**
 * The outcome of one command line: its exit code, whether a config was found (null: the command never looked for one), and the
 * facts of its member.
 */
export type Outcome = {
  [K in CommandName]: { command: K; code: number; hasConfig: boolean | null } & FactsByCommand[K];
}[CommandName];

const emptyRun = (via: RunFacts['via']): RunFacts => ({
  verdict: null, findings: 0, gating: 0, warnings: 0, drafts: 0, newRoutes: [], runRef: null, reportPath: null, specs: null, anonymous: false,
  via, url: null, crawledOrigin: null, earlierRun: false, changedSince: 0, skippedPasses: 0, budgetExhausted: false, baselined: 0, flowsSkipped: 0,
});

/** The facts of a command that did nothing yet. Each use takes a copy: `newRoutes` is the only array. */
export const EMPTY_FACTS: { [K in CommandName]: FactsByCommand[K] } = {
  init: { configCreated: false, configExisted: false, framework: null, startURL: null, configAbove: false, ciReady: false },
  auth: { sub: 'from-chrome', name: null, saved: false, specs: null },
  crawl: emptyRun('crawl'),
  impact: { affected: null, newRoutes: 0, newDynamic: 0, escalated: false },
  routes: { routes: null, withoutSpec: null },
  run: emptyRun('run'),
  ci: { runs: null },
  baseline: { ...emptyRun('run'), entries: null },
  ignore: { entries: null },
  report: { opened: false, reportPath: null },
  runs: { runs: null, comparable: false, latestReport: null, unreadable: 0 },
  logs: { sub: 'list', logs: null },
  review: { mode: 'pack', runRef: null, specUpdates: 0 },
  analyze: { mode: 'pack', runRef: null },
  compare: { runRef: null, withRef: null, persisted: false },
  history: { runs: null, route: false },
  plan: { mode: 'draft', drafted: 0, proposals: 0 },
  spec: { sub: 'proposals', proposals: null, accepted: false },
  comment: { action: null },
  skills: { sub: 'install', changed: 0, missing: 0, outdated: 0, edited: 0, outdatedHome: 0, installed: 0, installedHome: 0, agentOnly: null },
};

/**
 * What one command line (one `runCli` call) shares between the code that runs it: the facts commands set, whether a config was
 * found, the config files already announced, and, when the command ends, the outcome. It lives on `Io`, so the session's io
 * (`{ ...io, err }`) and every helper that is handed the io reach the same one. A test or `runCli` makes it with
 * `newInvocation()`; an `Io` with none is a command that nobody reads the outcome of.
 */
export interface Invocation {
  /** the facts set so far, by `setOutcome` */
  facts: Record<string, unknown>;
  /** null: no config was looked for; false: none was found; true: one was found */
  configFound: boolean | null;
  /** how many times the helper loaded a config in this command line (review and analyze load it twice) */
  configLoads: number;
  /** the config files the helper has told the user about, once each; the line `config: <path>` is printed where this is pushed to */
  configAnnounced: string[];
  /** the warnings about a config that was found and refused, already printed, so a command that loads twice warns once */
  configWarned: string[];
  /** the values of the loaded configs that stderr masks from then on (`credentialSecrets`), so that a later error cannot quote one */
  secrets: string[];
  /** what a command with a run log sets, so the log records each config file at the moment it is used (`found`: where the helper found it) */
  onConfigFile?: (file: string, found: 'cwd' | 'above' | 'flag') => void;
  /** set when the command has ended, by `runCli` */
  outcome: Outcome | undefined;
  /** what the person typed, set by `runCli` before the action runs */
  given?: Given;
  /** the folder of the run this command line made, set as soon as it exists: a run that stopped early leaves its partial report there */
  runFolder?: { runRef: string; runDir: string };
  /** the run opened pages with a saved sign-in of `auth`, also when it stopped early: its screens may show an account */
  usedSignIn?: boolean;
  /** the id of the run that the same `ci` job did before this one: no earlier run to compare with, and it may have been signed in */
  beside?: string;
  /** the command printed its next steps itself (a run, before `report:`), so `runCli` does not print them again */
  hintsShown: boolean;
}

export function newInvocation(): Invocation {
  return { facts: {}, configFound: null, configLoads: 0, configAnnounced: [], configWarned: [], secrets: [], outcome: undefined, hintsShown: false };
}

/** Reports what `command` did so far. Later calls add to or replace the fields of earlier ones; the command's exit code is not part of it. */
export function setOutcome<K extends CommandName>(io: Pick<Io, 'invocation'>, command: K, facts: Partial<FactsByCommand[K]>): void {
  void command;
  if (io.invocation !== undefined) Object.assign(io.invocation.facts, facts);
}

/** The outcome of `command` that ended with `code`: the defaults, then what the command set, then `sub` (the subcommand that ran). */
export function finishOutcome(invocation: Invocation, command: CommandName, code: number, sub?: string): Outcome {
  const base: Record<string, unknown> = { ...EMPTY_FACTS[command] };
  // the arrays of the defaults are shared by every outcome: each one gets its own
  for (const [key, value] of Object.entries(base)) if (Array.isArray(value)) base[key] = [...value];
  const facts = { ...base, ...invocation.facts, ...(sub !== undefined && 'sub' in base ? { sub } : {}) };
  return { command, code, hasConfig: invocation.configFound, ...facts } as Outcome;
}

/** What a run, a crawl or a baseline that got as far as a report tells a next-step hint. */
export function runFactsOf(report: Report, where: { runRef: string; reportPath: string; specs: number | null; anonymous: boolean }): RunReportFacts {
  const { exitCode, findings, gating } = report.summary;
  return {
    verdict: exitCode === 0 ? 'PASS' : exitCode === 1 ? 'FAIL' : 'INCOMPLETE',
    findings,
    gating,
    warnings: report.warnings.length,
    drafts: report.drafts?.length ?? 0,
    newRoutes: [...report.newRoutes],
    runRef: where.runRef,
    reportPath: where.reportPath,
    specs: where.specs,
    anonymous: where.anonymous,
  };
}
