import type { Report } from '@smokejumper/core';
import type { Io } from './io';

/** The verdict a run prints: exit 0 PASS, exit 1 FAIL, any other INCOMPLETE. */
export type Verdict = 'PASS' | 'FAIL' | 'INCOMPLETE';

/**
 * What a command did, as a next-step hint would need it (design section 2). One member per command, so a hint is a
 * `switch` over `command`. Nothing prints from it yet. Every field has a default (`EMPTY_FACTS`): a command that stops early
 * leaves the rest as it was, so a failed outcome is as complete as a successful one.
 */
export interface InitFacts {
  /** a config file was written by this command */
  configCreated: boolean;
  /** a config file of any name was already in the folder */
  configExisted: boolean;
  framework: string | null;
  /** the address the starter config points at, for a hint that names a crawl */
  startURL: string | null;
}

export interface AuthFacts {
  sub: 'from-chrome' | 'login';
  /** the key of the config's `auth` that was asked for */
  name: string | null;
  /** a storage state file was written */
  saved: boolean;
}

/** The result of a run, a crawl or a baseline that got as far as a report. */
export interface RunFacts {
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

export interface BaselineFacts extends RunFacts {
  /** entries in the baseline file after the command; null when it wrote none */
  entries: number | null;
}

export interface ImpactFacts {
  affected: number | null;
  newRoutes: number;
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
}

export interface LogsFacts {
  sub: 'list' | 'show';
  logs: number | null;
}

export interface ReviewFacts {
  mode: 'pack' | 'ingest' | 'not-run';
  /** `<name>/<id>` or `<id>` of the run reviewed */
  runRef: string | null;
}

export interface AnalyzeFacts {
  mode: 'pack' | 'print' | 'ingest';
  runRef: string | null;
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

export interface SkillsFacts {
  sub: 'install' | 'status';
  /** installed or updated copies (install), or copies that are not current (status) */
  changed: number;
}

export interface FactsByCommand {
  init: InitFacts;
  auth: AuthFacts;
  crawl: RunFacts;
  impact: ImpactFacts;
  routes: RoutesFacts;
  run: RunFacts;
  baseline: BaselineFacts;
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
  'init', 'auth', 'crawl', 'impact', 'routes', 'run', 'baseline', 'report', 'runs', 'logs', 'review', 'analyze', 'compare', 'history', 'plan', 'spec', 'comment', 'skills',
];

/**
 * The outcome of one command line: its exit code, whether a config was found (null: the command never looked for one), and the
 * facts of its member.
 */
export type Outcome = {
  [K in CommandName]: { command: K; code: number; hasConfig: boolean | null } & FactsByCommand[K];
}[CommandName];

const EMPTY_RUN: RunFacts = { verdict: null, findings: 0, gating: 0, warnings: 0, drafts: 0, newRoutes: [], runRef: null, reportPath: null, specs: null, anonymous: false };

/** The facts of a command that did nothing yet. Each use takes a copy: `newRoutes` is the only array. */
export const EMPTY_FACTS: { [K in CommandName]: FactsByCommand[K] } = {
  init: { configCreated: false, configExisted: false, framework: null, startURL: null },
  auth: { sub: 'from-chrome', name: null, saved: false },
  crawl: EMPTY_RUN,
  impact: { affected: null, newRoutes: 0, escalated: false },
  routes: { routes: null, withoutSpec: null },
  run: EMPTY_RUN,
  baseline: { ...EMPTY_RUN, entries: null },
  report: { opened: false, reportPath: null },
  runs: { runs: null },
  logs: { sub: 'list', logs: null },
  review: { mode: 'pack', runRef: null },
  analyze: { mode: 'pack', runRef: null },
  compare: { runRef: null, withRef: null, persisted: false },
  history: { runs: null, route: false },
  plan: { mode: 'draft', drafted: 0 },
  spec: { sub: 'proposals', proposals: null, accepted: false },
  comment: { action: null },
  skills: { sub: 'install', changed: 0 },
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
  /** what a command with a run log sets, so the log records each config file at the moment it is used (`found`: where the helper found it) */
  onConfigFile?: (file: string, found: 'cwd' | 'above' | 'flag') => void;
  /** set when the command has ended, by `runCli` */
  outcome: Outcome | undefined;
}

export function newInvocation(): Invocation {
  return { facts: {}, configFound: null, configLoads: 0, configAnnounced: [], configWarned: [], outcome: undefined };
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
export function runFactsOf(report: Report, where: { runRef: string; reportPath: string; specs: number | null; anonymous: boolean }): RunFacts {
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
