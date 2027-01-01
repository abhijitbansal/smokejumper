import { writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { chromium, request as pwRequest, type Browser } from 'playwright';
import {
  Budget,
  createFlowExecutor,
  createJudge,
  createLlmLogger,
  createModelClient,
  createOpenAICompatibleProvider,
  type ModelClient,
} from '@smokejumper/ai';
import {
  apiContextOptions,
  buildReport,
  ciNote,
  createAuthStates,
  countPhrase,
  countRun,
  createRunDir,
  DEFAULT_EXCLUDES,
  addressHasUserInfo,
  executeRun,
  hasHttpAccess,
  InfraError,
  isDestructivePath,
  RunInterruptedError,
  carryOverEntries,
  readBaseline,
  redactText,
  writeBaseline,
  silentLogger,
  pageLimitSentence,
  leftOutPaths,
  wasRefused,
  type AuthStates,
  type Baseline,
  type FlowExecutor,
  type ImpactSummary,
  type ReportDraft,
  type Judge,
  type Logger,
  type Report,
  type RunCi,
  type RunOutcome,
  type RunPlan,
  type SpecTarget,
  type ReportMeta,
} from '@smokejumper/core';
import { chosenRun, renderJson, renderJunit, renderMarkdown, withSendNote, type ReportExtras } from '@smokejumper/report';
import { renderHtml } from '../report-page';
import { appVersionFromEnv, assertConfigAppVersion, resolveAppVersion } from '../provenance/app-version';
import { dirtyWarning, readRunGit, type GitRead } from '../provenance/git';
import { runAskedOf } from '../provenance/run-asked';
import { callsModelOf, runSetupOf, savedTextScrubberOf, faultScrubberOf } from '../provenance/run-setup';
import { storedAddress } from '../provenance/shown';
import { draftInOwnBrowser, NOT_STARTED } from './drafts';
import { scrubFound } from '../report-scrub';
import { signedInKey, watchSignIn } from '../screens-note';
import { postedSpecsDir, type SpecsFolder } from '../specs-folder';
import { excludedSentence, leftOutRoute, queryExcludedSentence, type Exclusion } from '../exclude';
import { buildReportExtras, readRunReads } from './report-extras';
import { runIgnores, unusedIgnoreLine, type RunIgnores } from '../ignoring';
import { checksOfRun } from './checks-on';
import { runUser } from './run-name';
import { scanRun } from './run-scan';
import { shareName } from './run-files';
import { shareCopyOf } from './share-copy';
import { ConfigError, matchesExcludeGlobs, resolveSpecUrl, SpecError, type ColorScheme, type HttpOptions, type ResolvedConfig, type Screen, type Spec } from '@smokejumper/spec';
import { cliVersion } from '../version';
import type { GivenFlag } from '../given-flags';
import type { Io } from '../io';
import { runFactsOf, setOutcome } from '../outcome';
import { DEFAULT_LOG_KEEP } from '../log/dir';
import { findingEvents } from '../log/events';
import type { Session } from '../session';
import {
  CDP_PORT_ENV,
  cdpPortFromEnv,
  lighthouseTargets,
  loadLighthouse,
  requestKey,
  runLighthouse,
  SKIP_ADDRESS,
  SKIP_HTTP,
  SKIP_NO_PORT,
  SKIP_REFUSED,
  type LighthouseRun,
} from '../lighthouse';
import { incompleteReasons } from '../incomplete';
import { compareText } from '../compare/line';
import { nextLines } from '../next-steps/print';
import { runHintFacts, runNextSteps } from './run-hints';
import { maskedCi } from '../ci/withheld';
import { errorText, warnLine } from '../error-text';
import { launchFault } from '../browser-error';
import { firstLine, plainLine } from '../text';
import { renderSummaryBox } from '../ui/summary-box';
import { anomalyLine, summary } from './summary';

export interface GlobalOptions {
  config?: string;
  cwd?: string;
  quiet?: boolean;
  verbose?: boolean;
}

const NETWORK_ERROR_CODE = /\b(E[A-Z]{3,}[A-Z0-9_]*|ERR_[A-Z0-9_]+)\b/;

/**
 * Any HTTP answer counts as reachable. It sends the config's `http` options like a page pass does (D154): a protected
 * preview may drop a request that lacks the bypass header. Redirects are not followed, so nothing leaves the origin.
 * Only the first line of a Playwright error is used: its call log lists the request headers.
 */
export async function checkReachable(url: string, http?: HttpOptions): Promise<void> {
  const api = await pwRequest.newContext(apiContextOptions(http, new URL(url).origin));
  try {
    await api.get(url, { timeout: 10_000, maxRedirects: 0, failOnStatusCode: false });
  } catch (e) {
    const line = firstLine((e as Error).message);
    throw new InfraError(`cannot reach ${url}: ${NETWORK_ERROR_CODE.exec(line)?.[1] ?? line}`);
  } finally {
    await api.dispose();
  }
}

/**
 * The URL the reachability check asks for. A run that sends `http.headers` or `http.credentials`, or whose address holds a
 * user or password (D455), never requests a logout or delete path or an excluded one (D304), and the check would send them to
 * a start URL that admission refuses afterwards:
 * the origin's root answers instead, and admission then refuses the start with its own message. A page that `exclude` names
 * is not asked for either, with or without access (D412): the root, or else a page of the run (`pages`), answers for it.
 * When all of them are left out, the root is asked.
 */
export function reachableTarget(url: string, config: ResolvedConfig, leftOut: readonly string[] = [], pages: readonly string[] = []): string {
  const { origin } = new URL(url);
  const sends = hasHttpAccess(config.http) || [url, config.baseURL].some(addressHasUserInfo);
  const skipped = (path: string): boolean => sends && (isDestructivePath(path) || matchesExcludeGlobs([...DEFAULT_EXCLUDES, ...config.crawl.exclude], path));
  const mayAsk = (candidate: string): boolean => {
    const at = new URL(candidate);
    return at.origin === origin && !matchesExcludeGlobs(leftOut, at.pathname) && !skipped(at.pathname);
  };
  if (mayAsk(url)) return url;
  return [`${origin}/`, ...pages].find(mayAsk) ?? `${origin}/`;
}

/** A free loopback port: bind port 0, read it, close. Another process could take it before Chromium does; the launch then fails and says so. */
function freeLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolvePort(port));
    });
  });
}

/** The codes of a failed connection that may be printed. */
const CONNECT_CODE = /\b(ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|ENOENT|ETIMEDOUT)\b/;
const HTTP_STATUS = / ([1-5]\d\d) [A-Z]/;

/**
 * What is said of a failed `chromium.connect`. Playwright quotes the address in its error, and a remote browser's address
 * often holds the account or a token, in shapes that redaction cannot all find: only a code or a status is kept (P23).
 */
function connectReason(message: string): string {
  const first = firstLine(message);
  const known = CONNECT_CODE.exec(first)?.[1] ?? HTTP_STATUS.exec(first)?.[1];
  return known ?? (/Timeout \d+ms exceeded/.test(first) ? 'timed out' : 'no reason that can be shown');
}

/**
 * The browser of a run. With `wantCdpPort` (Lighthouse is on) Lighthouse must be able to attach to it: a browser the run
 * launches listens on a loopback DevTools port picked here, and a browser it connects to (`SMOKEJUMPER_BROWSER_WS`) is
 * given its port by `SMOKEJUMPER_BROWSER_CDP_PORT`, whose absence is `cdpPort: null`. No port is opened without it.
 */
export async function launchRunBrowser(io: Io, wantCdpPort: boolean): Promise<{ browser: Browser; cdpPort: number | null }> {
  const ws = io.env.SMOKEJUMPER_BROWSER_WS;
  // a bad port is a config error (exit 2), never "could not start the browser"
  const cdpPort = wantCdpPort ? (ws ? cdpPortFromEnv(io.env[CDP_PORT_ENV]) : await freeLoopbackPort()) : null;
  try {
    const browser = ws
      ? await chromium.connect(ws)
      : await chromium.launch({ headless: true, ...(cdpPort !== null ? { args: [`--remote-debugging-port=${cdpPort}`] } : {}) });
    return { browser, cdpPort };
  } catch (e) {
    const { message } = e as Error;
    throw new InfraError(
      ws
        ? `could not start the browser: could not connect to SMOKEJUMPER_BROWSER_WS (${connectReason(message)})`
        : `could not start the browser: ${launchFault(message)}`,
    );
  }
}

export async function launchBrowser(io: Io): Promise<Browser> {
  return (await launchRunBrowser(io, false)).browser;
}

/**
 * Every line goes through `redactText`: a pass warning or a progress line streams out while the run works, before
 * `buildReport` redacts the report, and it may quote a page URL with a token or user info (D178).
 * With `rich` (the terminal layout) `info` prints nothing: each of its texts has a `RunEvent` the session draws, or, for
 * Lighthouse, a line `addLighthouse` prints itself. `warn`, `debug` and `error` are the same.
 */
export function logger(io: Io, opts: GlobalOptions, rich = false): Logger {
  return {
    debug: (m) => opts.verbose && io.err(`debug: ${errorText(m)}\n`),
    info: (m) => !opts.quiet && !rich && io.err(`${errorText(m)}\n`),
    warn: (m) => warnLine(io, m),
    error: (m) => io.err(`error: ${errorText(m)}\n`),
  };
}

/** The logger of a run: silent with `--quiet`, and in the terminal layout (`session.mode.layout`) without the `info` lines the session draws itself. */
export function runLogger(io: Io, opts: GlobalOptions, session?: Pick<Session, 'mode'>): Logger {
  return opts.quiet ? silentLogger : logger(io, opts, session?.mode.layout === 'rich');
}

/**
 * Lighthouse's progress line for a page. The terminal layout has no `info` line: this one goes through the session's stream,
 * dim like the area's running lines. Elsewhere it is the logger's `info` line, as before.
 */
export function lighthouseProgress(session: Pick<Session, 'mode' | 'style' | 'io'> | undefined, log: Logger, route: string): void {
  if (session !== undefined && session.mode.layout === 'rich') {
    session.io.err(`${session.style.tone('dim', `lighthouse: ${errorText(route)}`)}\n`);
    return;
  }
  log.info(`lighthouse: ${route}`);
}

export interface ExecuteArgs {
  io: Io;
  opts: GlobalOptions & { json?: boolean; devServer?: boolean; model?: boolean; judge?: boolean; lighthouse?: boolean };
  config: ResolvedConfig;
  mode: 'crawl' | 'run';
  /** the command that made the run, when it is not `mode`: `baseline` is a `run` or a `crawl` of its own */
  command?: 'run' | 'crawl' | 'baseline';
  /** files the run under `<runsDir>/<runName>/` (`--run-id`); checked by `runNameFrom` */
  runName?: string;
  baseURL: string;
  reachableURL: string;
  specs: Spec[];
  targets: SpecTarget[];
  /** a crawl of a URL that is not the project's baseURL: it reads no baseline (specs and auth are already left out) */
  anonymous?: boolean;
  /** what `exclude`, `--exclude` and, in a crawl, `crawl.exclude` leave out (D412); absent when nothing tells the run to leave anything out */
  exclusion?: Exclusion;
  /** `--spec`, `--tag` or `--changed` picked a part of the specs: an ignore entry that matched nothing then says nothing */
  narrowed?: boolean;
  /** a crawl with no config file: `config.root` is the working directory, not a project, so its git state is not the run's (D346 (8)) */
  noConfig?: boolean;
  /** a crawl of another origin than the project's baseURL (also with `--project`): that origin, which the crawl is not of (`baseline` names it in its refusal) */
  projectOrigin?: string;
  /** sentences that go into the report's `warnings` (the run's own, after the model's): what the run left out, so a PASS is not read as the project's */
  notices?: string[];
  crawl?: RunPlan['crawl'];
  /** the screens `--viewports` named; absent, the run's are the config's */
  screens?: Screen[];
  /** set by `run --changed`: the diff's impact; with no affected spec the run needs no browser */
  changed?: { base: string; head?: string; impact: ImpactSummary };
  /** set by `run --ci` (D610); the report's `run.ci` */
  ci?: RunCi;
  /** the run log of the command (D344); `io` is then the session's io */
  session?: Session;
  /** the flags the user typed, not Commander's defaults; `opts` also holds what a command adds (`baseline` sets `model: false`) */
  flags?: readonly GivenFlag[];
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

interface Ai {
  client: ModelClient | null;
  flows: FlowExecutor;
  judge: Judge | null;
  /** save the judge's input when no model judges a spec, for the agent to judge; off exactly when the user said not to judge (D236) */
  captureJudgeInputs: boolean;
  warnings: string[];
}

export function modelAvailable(io: Io, config: ResolvedConfig, opts: { model?: boolean }): boolean {
  if (opts.model === false) return false;
  return Boolean(io.env[config.model.apiKeyEnv]) || LOOPBACK_HOSTS.has(new URL(config.model.baseURL).hostname);
}

/** What the no-model warning says follows from having no model, for a run; `plan` swaps it for its own consequence. */
export const NO_MODEL_RUN_CONSEQUENCE = 'flows replay from the action cache, and spec rules that need judgment are left to your coding agent';

/** The model client when there is a key, or a loopback endpoint; otherwise null and a warning. */
export function clientFromConfig(
  io: Io,
  config: ResolvedConfig,
  opts: { model?: boolean },
  llmLog: () => string,
): { client: ModelClient | null; warnings: string[] } {
  const warnings: string[] = [];
  if (opts.model === false) return { client: null, warnings };
  const key = io.env[config.model.apiKeyEnv];
  const loopback = LOOPBACK_HOSTS.has(new URL(config.model.baseURL).hostname);
  if (!key && !loopback) {
    warnings.push(`no model: ${config.model.apiKeyEnv} is not set, so the CLI calls no model: ${NO_MODEL_RUN_CONSEQUENCE}`);
    return { client: null, warnings };
  }
  const client = createModelClient({
    provider: createOpenAICompatibleProvider({ baseURL: config.model.baseURL, apiKey: key || 'not-needed' }),
    budget: new Budget({ maxUsd: config.budget.maxUsdPerRun, deadline: Date.now() + config.budget.maxMinutes * 60_000 }),
    // the log holds the page text that went to the model: the known secrets are taken out of the file, not out of the call
    logger: createLlmLogger(llmLog(), savedTextScrubberOf(config, io.env)),
    baseURL: config.model.baseURL,
    pricing: config.model.pricing,
  });
  return { client, warnings };
}

/** The model client, the flow executor and the judge. */
function buildAi(args: ExecuteArgs, runDir: string, log: Logger): Ai {
  const { io, opts, config } = args;
  const { client, warnings } = clientFromConfig(io, config, opts, () => join(runDir, 'llm.jsonl'));
  const flows = createFlowExecutor({ cacheDir: resolve(config.root, config.cache.dir), client, model: config.model.name, log, scrub: savedTextScrubberOf(config, io.env) });
  const wantsJudge = opts.judge !== false && config.model.judge !== 'off';
  const judge = client && wantsJudge ? createJudge({ client, model: config.model.name, instructions: config.review.instructions }) : null;
  return { client, flows, judge, captureJudgeInputs: wantsJudge, warnings };
}

export { summary, type SummaryOptions } from './summary';

/**
 * The findings of a spec with `status: draft` (also the default when `status` is absent, D19) never gate, so a project that
 * commits the specs `plan` wrote as they are gets a green run that tests nothing: the warning says so, with the counts.
 */
function draftSpecsWarning(specs: readonly Spec[]): string | null {
  const drafts = specs.filter((spec) => spec.frontmatter.status === 'draft').length;
  if (drafts === 0) return null;
  const total = `${drafts} of ${specs.length} ${specs.length === 1 ? 'spec' : 'specs'}`;
  return drafts === 1
    ? `${total} is status: draft, so its findings do not gate; set status: approved if it should`
    : `${total} are status: draft, so their findings do not gate; set status: approved on the ones that should`;
}

/**
 * Lighthouse on the pages of a finished run: each result goes on its page entry and every skip is a warning, never a
 * different exit code. It never throws, so a Lighthouse problem cannot cost the report of a run that has finished.
 * A run in which the site refused a page gets none: the site is not asked for its pages again (D451).
 */
export async function addLighthouse(input: {
  args: ExecuteArgs;
  run: LighthouseRun;
  blockedByHttp: boolean;
  cdpPort: number | null;
  runDir: string;
  deadline: number;
  log: Logger;
  outcome: RunOutcome;
}): Promise<RunOutcome> {
  const { args, outcome } = input;
  const { formFactor } = args.config.lighthouse;
  const targets = lighthouseTargets(outcome.pages, formFactor);
  // nothing loaded (a crashed run never gets here): nothing to measure and nothing to say
  if (targets.length === 0) return outcome;
  if (outcome.pages.some(wasRefused)) return { ...outcome, warnings: [...outcome.warnings, SKIP_REFUSED] };
  if (input.blockedByHttp) return { ...outcome, warnings: [...outcome.warnings, hasHttpAccess(args.config.http) ? SKIP_HTTP : SKIP_ADDRESS] };
  if (input.cdpPort === null) return { ...outcome, warnings: [...outcome.warnings, SKIP_NO_PORT] };
  try {
    const { byKey, warnings } = await runLighthouse({
      run: input.run,
      port: input.cdpPort,
      targets,
      formFactor,
      runDir: input.runDir,
      deadline: input.deadline,
      // a crawl signed in with `--auth` or `crawl.auth` visits every page signed in, whatever its spec says (D322)
      isSignedIn: (specId) =>
        args.crawl?.auth !== undefined || (specId !== undefined && args.specs.find((s) => s.id === specId)?.frontmatter.auth !== undefined),
      progress: (route) => lighthouseProgress(args.session, input.log, route),
    });
    const pages = outcome.pages.map((p) => {
      const summary = p.kind === 'page' ? byKey.get(requestKey(p.requestLog) ?? '') : undefined;
      return summary ? { ...p, lighthouse: summary } : p;
    });
    return { ...outcome, pages, warnings: [...outcome.warnings, ...warnings] };
  } catch (e) {
    return { ...outcome, warnings: [...outcome.warnings, `lighthouse: ${plainLine(firstLine((e as Error).message))}`] };
  }
}

/**
 * The `perf` part of the run plan. `gateBudgets` and `longRequests` are run options, not thresholds of an audit:
 * the plan keeps them apart from the thresholds.
 */
export function planPerf(perf: ResolvedConfig['perf']): NonNullable<RunPlan['perf']> {
  const { gateBudgets, longRequests, ...thresholds } = perf;
  return { thresholds, gateBudgets, longRequests };
}

/** The findings, the warnings and the result of a built report, to the run log (what the log may hold is `LogEvent`: no message, no evidence). */
export function logResult(session: Session, report: Report, runDir: string): void {
  for (const event of findingEvents(report)) session.log.event(event);
  for (const text of report.warnings) session.log.event({ event: 'warning', text });
  const { exitCode } = report.summary;
  session.log.event({
    event: 'result',
    verdict: exitCode === 0 ? 'PASS' : exitCode === 1 ? 'FAIL' : 'INCOMPLETE',
    exitCode,
    findings: report.summary.findings,
    gating: report.summary.gating,
    report: join(runDir, 'report.html'),
    ...(report.run.app ? { app: report.run.app } : {}),
  });
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The `colorSchemes` of a target or a crawl, only when dark is asked: a run of light alone is planned as it always was. */
export const darkAsked = (schemes: ColorScheme[]): { colorSchemes?: ColorScheme[] } => (schemes.includes('dark') ? { colorSchemes: schemes } : {});

/** What the banner says of the run's size: the specs of a `run`, the page limit and screen sizes of a `crawl`. */
export function bannerDetail(args: { mode: 'crawl' | 'run'; targets: readonly unknown[]; crawl?: { maxPages: number; viewports: readonly number[] } }): string {
  if (args.mode === 'run') return plural(args.targets.length, 'spec', 'specs');
  const { maxPages = 0, viewports = [] } = args.crawl ?? {};
  return `up to ${plural(maxPages, 'page', 'pages')} at ${plural(viewports.length, 'screen size', 'screen sizes')}`;
}

/** What the checks before the run decide. Nothing is written to the project until they have passed. */
interface RunSetup {
  cli: ExecuteArgs['opts'];
  log: Logger;
  /** the user's name, read once for this run: the run folder's id, the shareable copy's name and, for a run that ends before the folder, the log's name (D339, D409) */
  user: string | null;
  nothingToRun: boolean;
  lighthouse: LighthouseRun | null;
  blockedByHttp: boolean;
  ignores: RunIgnores;
  /** the baseline the findings are compared with, or null for a run that reads none or has no file */
  baseline: Baseline | null;
}

/** The run folder and what was read from git for it. */
interface RunFolder {
  gitRead: GitRead | null;
  runId: string;
  runRef: string;
  runDir: string;
}

/** What the page passes made: the outcome, the crash that cut them short, and the model parts that took part. */
interface Passes {
  outcome: RunOutcome;
  crash: { reason: unknown; message: string } | undefined;
  ai: Ai | null;
  /** whether a pass was handed a saved sign-in (`watchSignIn`) */
  openedSignIn: () => boolean;
}

/** The specs a run drafted for the new routes of its diff, with the texts the markdown report shows, and the model client that wrote them. */
interface Drafted {
  drafts: ReportDraft[];
  draftTexts: Record<string, string>;
  draftClient: ModelClient | null;
  /** new routes were to be drafted and no page of them was opened, for whatever reason */
  noPage?: boolean;
}

/**
 * The checks that can stop the command with nothing written: the config's warnings, the app version (D347), Lighthouse's package
 * and the reachability of the site. Lighthouse is imported before the reachability check and before any browser starts: a
 * missing package is an exit 2 up front. `baseline` records findings, which Lighthouse never makes, so it never runs it.
 */
async function checkRunSetup(args: ExecuteArgs, useBaseline: boolean): Promise<RunSetup> {
  const { io, opts: cli, config, session } = args;
  // a crawl of another site is not of this project: it keeps the default, whatever the project's config says
  session?.log.setKeep(args.anonymous === true ? DEFAULT_LOG_KEEP : config.logs.keep);
  const user = runUser(config, io.env);
  session?.setRunUser(user);
  const log = runLogger(io, cli, session);
  if (!cli.quiet) for (const w of config.warnings) warnLine(io, w);
  const nothingToRun = args.changed !== undefined && args.targets.length === 0;
  // a version the owner gave that cannot be stored is an exit 2 before any browser starts (D347)
  appVersionFromEnv(io.env);
  assertConfigAppVersion(config);
  const lighthouseOn = args.command !== 'baseline' && (cli.lighthouse === true || config.lighthouse.enabled);
  const lighthouse = lighthouseOn && !nothingToRun ? await loadLighthouse() : null;
  const pages = args.targets.map((t) => resolveSpecUrl(args.baseURL, t.url));
  // http.headers and http.credentials apply to every request of a context and cannot be limited to the app's origin in Lighthouse's
  // tab, and that tab has no logout guard for a password in an address (D455): known now, so no DevTools port is opened for a run
  // that skips Lighthouse anyway
  const blockedByHttp = hasHttpAccess(config.http) || [args.baseURL, args.reachableURL, ...pages].some(addressHasUserInfo);
  // an ignore file that cannot be used stops the command before a browser starts (D413)
  const ignores = await runIgnores(args);
  // the same for a baseline that cannot be read: found after the passes it would cost the report of the whole run
  const baseline = useBaseline ? await readBaseline(resolve(config.root, config.baseline.file)) : null;
  if (!nothingToRun) await checkReachable(reachableTarget(args.reachableURL, config, args.exclusion?.globs, pages), config.http);
  return { cli, log, user, nothingToRun, lighthouse, blockedByHttp, ignores, baseline };
}

/**
 * After the checks that can stop the command and before anything else is written: git is read (the run's own files are left out of
 * the count), the banner and the dirty warning are printed, and the run folder is made. A crawl of another site, and a crawl with
 * no config of its own, are not runs of this folder: its commit, its branch and its dirty count are not theirs, and the branch
 * name must not travel in a report about another site (D346 (8)). Git is not read for them.
 */
async function openRunFolder(args: ExecuteArgs, setup: RunSetup): Promise<RunFolder> {
  const { io, config, session } = args;
  const gitRead: GitRead | null =
    args.anonymous === true || args.noConfig === true ? null : await readRunGit(config.root, { env: io.env, ignore: [config.runsDir, config.cache.dir] });
  session?.banner({
    version: cliVersion(),
    command: args.command ?? args.mode,
    target: redactText(args.baseURL),
    detail: bannerDetail(args),
    git: gitRead?.git ?? null,
  });
  const dirty = dirtyWarning(gitRead?.git);
  if (dirty !== null && !setup.cli.quiet) io.err(`warning: ${dirty}\n`);

  const { runId, runRef, runDir } = await createRunDir(resolve(config.root, config.runsDir), args.runName, { user: setup.user, root: config.root });
  if (io.invocation !== undefined) io.invocation.runFolder = { runRef, runDir };
  if (session) {
    session.log.adopt(runId);
    session.log.event({
      event: 'run', runId, runRef, runDir, mode: args.mode, baseURL: args.baseURL, git: gitRead?.git ?? null,
      ...(gitRead?.reason ? { gitReason: gitRead.reason } : {}),
    });
  }
  return { gitRead, runId, runRef, runDir };
}

/** The plan of the page passes, from the config. */
function runPlanOf(args: ExecuteArgs, runDir: string, deadline: number): RunPlan {
  const { config, opts: cli } = args;
  return {
    mode: args.mode,
    baseURL: args.baseURL,
    targets: args.targets,
    ...(args.crawl ? { crawl: args.crawl } : {}),
    screens: args.screens ?? config.screens,
    specs: args.specs.filter((spec) => !args.crawl?.withheld?.specs.includes(spec)),
    excludes: [...config.crawl.exclude, ...(args.exclusion?.globs ?? [])],
    ...(args.exclusion?.globs.length ? { leftOut: args.exclusion.globs } : {}),
    excludeQuery: config.crawl.excludeQuery,
    concurrency: config.concurrency,
    loginPaths: config.loginPaths,
    http: config.http,
    apiOrigins: config.apiOrigins,
    capture: config.capture,
    perf: planPerf(config.perf),
    security: { rules: config.checks.security.rules },
    a11y: config.checks.a11y,
    devServer: cli.devServer === true,
    runDir,
    deadline,
  };
}

/**
 * The page passes, and Lighthouse after them in the browser they used. A job that threw (the browser disconnected) keeps what the
 * run measured: it is written as a report by the caller, which then reports the original error and exits 2. The area of the live
 * display is gone before the lines that follow the run (the summary, a partial report path).
 */
async function runPasses(args: ExecuteArgs, setup: RunSetup, folder: RunFolder): Promise<Passes> {
  const { io, config, session } = args;
  const launched = setup.nothingToRun ? null : await launchRunBrowser(io, setup.lighthouse !== null && !setup.blockedByHttp);
  const browser = launched?.browser ?? null;
  const signIn = browser ? watchSignIn(createAuthStates(config, { browser, baseURL: args.baseURL, env: io.env })) : undefined;
  const auth = signIn?.states;
  const ai = args.mode === 'run' && !setup.nothingToRun ? buildAi(args, folder.runDir, setup.log) : null;
  let outcome: RunOutcome;
  let crash: Passes['crash'];
  try {
    if (setup.nothingToRun || !browser) {
      outcome = { pages: [], findings: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: new Date().toISOString(), durationMs: 0, budgetExhausted: false };
    } else {
      // one deadline for the page passes and for Lighthouse after them
      const deadline = Date.now() + config.budget.maxMinutes * 60_000;
      const selected = checksOfRun(config, setup.cli.devServer === true);
      outcome = await executeRun({ ...runPlanOf(args, folder.runDir, deadline), checksOff: selected.off }, {
        checks: selected.checks,
        browser,
        ...(auth ? { auth } : {}),
        log: setup.log,
        ...(session ? { onEvent: session.onEvent } : {}),
        scrubSaved: savedTextScrubberOf(config, io.env),
        ...(ai ? { flows: ai.flows, ...(ai.judge ? { judge: ai.judge } : {}), ...(ai.captureJudgeInputs ? { captureJudgeInputs: true } : {}) } : {}),
      });
      if (selected.warning !== null) outcome.warnings.push(selected.warning);
      // after the checks and before the browser closes: Lighthouse attaches to the browser the run used
      if (setup.lighthouse && launched) {
        outcome = await addLighthouse({ args, run: setup.lighthouse, blockedByHttp: setup.blockedByHttp, cdpPort: launched.cdpPort, runDir: folder.runDir, deadline, log: setup.log, outcome });
      }
    }
  } catch (e) {
    // a job threw (the browser disconnected): keep what the run measured and write it as a report below
    if (!(e instanceof RunInterruptedError)) throw e;
    outcome = e.partial;
    crash = { reason: e.reason, message: firstLine(e.message) };
  } finally {
    // the area is gone before the lines that follow the run (the summary, a partial report path)
    session?.stopLive();
    if (io.invocation !== undefined) io.invocation.usedSignIn = signIn?.opened() === true;
    await browser?.close().catch(() => undefined); // a browser that already disconnected cannot close again
  }
  return { outcome, crash, ai, openedSignIn: signIn?.opened ?? (() => false) };
}

/** Whether the run was asked to sign in somewhere: what a crashed run that recorded no pass cannot deny. */
function hasSignInToUse(args: ExecuteArgs): boolean {
  const specs = args.mode === 'run' ? args.targets.map((t) => t.spec) : args.specs;
  return args.crawl?.auth !== undefined || specs.some((spec) => spec.frontmatter.auth !== undefined);
}

/** Drafts a spec for each new route of the diff that is not a dynamic one, in a browser of its own; a crash of the passes drafts none. */
async function draftForNewRoutes(args: ExecuteArgs, setup: RunSetup, folder: RunFolder, passes: Passes): Promise<Drafted> {
  const { io, config } = args;
  const none: Drafted = { drafts: [], draftTexts: {}, draftClient: null };
  if (passes.crash || !args.changed || args.mode !== 'run' || !args.changed.impact.newRoutes.some((r) => !/\[.+\]/.test(r))) return none;
  const made = clientFromConfig(io, config, setup.cli, () => join(folder.runDir, 'llm.jsonl'));
  const draftClient = passes.ai ? passes.ai.client : made.client;
  const result = await draftInOwnBrowser(() => launchBrowser(io), {
    routes: args.changed.impact.newRoutes, baseURL: args.baseURL, client: draftClient, runDir: folder.runDir, runRef: folder.runRef,
    scrub: savedTextScrubberOf(config, io.env),
    scrubFault: faultScrubberOf(config, io.env),
    // the budget of the run, counted from its start: a slow redirect chain cannot take more time than the run was given
    deadline: Date.parse(passes.outcome.startedAt) + config.budget.maxMinutes * 60_000,
    // a draft's page is not visited either when `--exclude` names it, or a redirect of it (D412)
    config: args.exclusion ? { ...config, exclude: args.exclusion.globs } : config,
  });
  passes.outcome.warnings.push(...result.warnings);
  return { drafts: result.drafts, draftTexts: result.texts, draftClient, noPage: result.browserFault !== undefined || result.noPageOpened === true };
}

/** The specs that judge this run's pages: those it runs, or in a crawl those that cover a page it visited. */
function coveringSpecs(args: ExecuteArgs, outcome: RunOutcome): Spec[] {
  if (args.mode === 'run') return args.targets.map((t) => t.spec);
  const visited = new Set(outcome.pages.map((page) => page.specId));
  return args.specs.filter((spec) => visited.has(spec.id));
}

/** The run's own warnings, after the model's: what the run left out, so a PASS is not read as the project's. */
function addRunWarnings(args: ExecuteArgs, passes: Passes): void {
  const { outcome, ai } = passes;
  const draftWarning = draftSpecsWarning(coveringSpecs(args, outcome));
  if (draftWarning !== null) outcome.warnings.push(draftWarning);
  if (ai) outcome.warnings.push(...ai.warnings);
  outcome.warnings.push(...(args.notices ?? []));
  if (ai?.client?.budget.exhausted) outcome.budgetExhausted = true;
}

/** What the report is told was left out (D412), known secrets taken out. */
function excludedOf(exclusion: Exclusion, scrub: (text: string) => string): NonNullable<ReportMeta['excluded']> {
  const { patterns, paths, patternCount } = exclusion;
  return { patterns: patterns.map(scrub), paths: paths.map(scrub), ...(patternCount !== undefined ? { patternCount } : {}) };
}

/** The report of the run: the app version is read, and everything the run and the CLI know goes into `buildReport`. */
async function makeReport(args: ExecuteArgs, setup: RunSetup, folder: RunFolder, passes: Passes, drafted: Drafted): Promise<Report> {
  const { io, config } = args;
  const { outcome, ai, crash } = passes;
  const app = await resolveAppVersion({
    env: io.env,
    config,
    baseURL: args.baseURL,
    ...(outcome.appVersion ? { page: outcome.appVersion } : {}),
    ...(args.anonymous === true ? { anonymous: true } : {}),
  });
  // the setup of the run (v0.4): the config, the flags and the git names by the allowlist, known secrets taken out first (provenance/run-setup.ts)
  const own = runSetupOf({ config, anonymous: args.anonymous, noConfig: args.noConfig, flags: args.flags, env: io.env, gitRead: folder.gitRead, impact: args.changed?.impact, callsModel: callsModelOf(args) });
  // what the specs asked for (D419); a crawl's own exclude is in its pass, a run's in `args.exclusion`
  const asked = runAskedOf(
    { specs: args.specs, targets: args.targets, mode: args.mode, excludes: args.crawl?.excludes ?? args.exclusion?.globs ?? [], baseURL: args.baseURL, scrub: own.scrub, anonymous: args.anonymous, noConfig: args.noConfig, withheld: args.crawl?.withheld?.specs },
    (text) => setup.log.warn(text),
  );
  const secrets = savedTextScrubberOf(config, io.env);
  const report = buildReport(
    outcome,
    {
      ...(asked === undefined ? {} : { asked }),
      toolVersion: cliVersion(),
      runId: folder.runId,
      runName: args.runName ?? null,
      mode: args.mode,
      command: args.command ?? args.mode,
      // origin and path only: a query may hold a token under a name no rule knows (S12)
      baseURL: storedAddress(args.baseURL, own.scrubSecrets),
      devServer: setup.cli.devServer === true,
      judge: ai?.judge ? 'advisory' : 'off',
      // what the run sent, read from the config it ran with (SMOKEJUMPER_HEADERS already applied): `review` and `plan` read this, not a later command's environment (D357)
      ...(hasHttpAccess(config.http) ? { httpAccess: true as const } : {}),
      // absent, not null, when git was not read: null says it was read and nothing is known
      ...(own.git !== undefined ? { git: own.git } : {}),
      ...(folder.gitRead?.reason ? { gitReason: folder.gitRead.reason } : {}),
      config: own.config,
      screens: args.screens ?? config.screens,
      ...(app !== null ? { app } : {}),
      modelCalls: (ai?.client ?? drafted.draftClient)?.calls ?? 0,
      costUsd: (ai?.client ?? drafted.draftClient)?.spentUsd ?? 0,
      ...(drafted.drafts.length > 0 ? { drafts: drafted.drafts } : {}),
      ...(args.changed ? { changed: { base: own.scrub(args.changed.base) }, impact: own.impact ?? args.changed.impact } : {}),
      ...(args.ci ? { ci: maskedCi(args.ci, own.scrub) } : {}),
      ...(crash ? { crash: crash.message } : {}),
      ...(args.exclusion ? { excluded: excludedOf(args.exclusion, own.scrub) } : {}),
      ...(args.anonymous === true ? { anonymous: true as const } : {}),
    },
    {
      baseline: setup.baseline,
      specs: args.specs,
      ...(setup.ignores.ignoring ? { ignore: { ...setup.ignores.ignoring, scrub: own.scrub } } : {}),
      mask: (built) => scrubFound(built, secrets),
    },
  );
  // what the run did, not what the config holds: the copy and the zip say from this whether they may show an account
  const signedIn = signedInKey(report, args.specs, { opened: passes.openedSignIn(), lostWithSignIn: crash !== undefined && hasSignInToUse(args) });
  // no page was checked and none of a new route was opened either: nothing passed (D424, D427)
  const summary = setup.nothingToRun && drafted.noPage ? { ...report.summary, exitCode: 3 as const } : report.summary;
  return { ...report, summary, run: { ...report.run, ...signedIn } };
}

/** The result of `buildRunReport`: the report, its folder, the shareable copy, the run's reference and the extras the page was drawn with. */
export interface RunReportResult {
  report: Report;
  runDir: string;
  shareablePath: string;
  /** `<name>/<id>` for a run filed under `--run-id`, else `<id>`: what `report` and `review` take */
  runRef: string;
  extras: ReportExtras;
  /** the paths the run itself left out (a redirect into an excluded page, a crawl's links), all of them: `report.run.excluded.paths` is cut */
  metLeftOut: readonly string[];
  /** the paths of `metLeftOut` that a redirect or a script took to a left-out page */
  metByRedirect: readonly string[];
}

/**
 * The error that stopped a run, with the known secrets out of what is printed of it (D424): its message, and its stack for
 * `--verbose`. The object stays the same, so `guarded` still knows its kind.
 */
function withoutSecrets(reason: unknown, scrub: (text: string) => string): unknown {
  if (!(reason instanceof Error)) return reason;
  const { stack } = reason;
  reason.message = scrub(reason.message);
  if (stack !== undefined) reason.stack = scrub(stack);
  return reason;
}

/**
 * The log, the page limit of a crawl, the anomaly scan, the request-log extras and the files. A crash writes the partial report and
 * throws the error that stopped the run, for the caller to report as exit 2.
 */
async function finishRun(args: ExecuteArgs, setup: RunSetup, folder: RunFolder, passes: Passes, drafted: Drafted, report: Report): Promise<RunReportResult> {
  const { io, config, session } = args;
  const { runDir } = folder;
  if (session) logResult(session, report, runDir);
  // a crawl cut short by its page limit says so and by how much (also one that stopped early, and `baseline --crawl`);
  // it reports and never asks (D309)
  const limit = report.run.crawl;
  if (limit && limit.moreFound > 0 && !setup.cli.quiet) io.err(`${pageLimitSentence(limit.maxPages, limit.moreFound)}\n`);
  // how much was left out on purpose, so that a PASS is not read as covering it (D412)
  for (const leftOut of [excludedSentence(report.run.excluded, args.exclusion?.by ?? ''), queryExcludedSentence(report.run.excluded)]) {
    if (leftOut !== undefined && !setup.cli.quiet) io.err(`${leftOut}\n`);
  }
  const stale = unusedIgnoreLine(setup.ignores.unused, report, { narrowed: args.narrowed, specs: args.specs.length });
  if (stale !== undefined && !setup.cli.quiet) io.err(`${stale}\n`);
  // the request logs are on disk by now; they are read once, for the anomaly scan and for the page
  const place = { runsDir: resolve(config.root, config.runsDir), id: folder.runId, name: args.runName ?? null, ...(io.invocation?.beside === undefined ? {} : { beside: io.invocation.beside }) };
  const reads = await readRunReads(runDir, report, place);
  // the report with what the scan flagged (D406): every file and `--json` are written from it. Neither step throws.
  const scanned = await scanRun(report, { runDir, place, ref: folder.runRef, reads, warn: (text) => setup.log.warn(text) });
  const extras = await buildReportExtras(runDir, scanned, { specs: args.specs, perf: config.perf, place, reads });
  // the caller reports the original error and exits 2
  if (passes.crash) {
    const reason = withoutSecrets(passes.crash.reason, savedTextScrubberOf(config, io.env));
    return failWithPartialReport(io, runDir, scanned, drafted.draftTexts, { config, env: io.env }, reason, extras, setup.user);
  }
  const warning = await writeReportFiles(runDir, scanned, drafted.draftTexts, { config, env: io.env }, extras, setup.user);
  if (warning !== undefined) setup.log.warn(warning);
  const metLeftOut = passes.outcome.excludedPaths ?? [];
  const metByRedirect = passes.outcome.leftOutByRedirect ?? [];
  return { report: scanned, runDir, shareablePath: join(runDir, shareName(scanned.run.id, setup.user)), runRef: folder.runRef, extras, metLeftOut, metByRedirect };
}

export async function buildRunReport(args: ExecuteArgs, opts: { useBaseline: boolean }): Promise<RunReportResult> {
  const setup = await checkRunSetup(args, opts.useBaseline);
  const folder = await openRunFolder(args, setup);
  const passes = await runPasses(args, setup, folder);
  const drafted = await draftForNewRoutes(args, setup, folder, passes);
  addRunWarnings(args, passes);
  const report = await makeReport(args, setup, folder, passes, drafted);
  return finishRun(args, setup, folder, passes, drafted, report);
}

/**
 * The files of a run directory: `report.json`, `report.html` (with the request-log summary of `extras`), `junit.xml`, `summary.md`
 * and, beside the page, the shareable copy `shareName(run id, user)` (D339): the same page holding its pictures and logs
 * (D416). `user` is the raw user name, or null for a copy with no name in it. Resolves to the warning of the copy, if any.
 */
export async function writeReportFiles(
  runDir: string,
  report: Report,
  draftTexts: Record<string, string>,
  specs: SpecsFolder,
  extras?: ReportExtras,
  user: string | null = null,
): Promise<string | undefined> {
  const json = renderJson(report);
  await writeFile(join(runDir, 'report.json'), json);
  const page = renderHtml(report, extras);
  const name = shareName(report.run.id, user);
  const copy = await shareCopyOf(runDir, page, report, json);
  await writeFile(join(runDir, 'report.html'), withSendNote(page, name, Buffer.byteLength(copy.html), copy.held > 0));
  await writeFile(join(runDir, name), copy.html);
  await writeFile(join(runDir, 'junit.xml'), renderJunit(report));
  const comparison = chosenRun(extras?.compare);
  await writeFile(join(runDir, 'summary.md'), renderMarkdown(report, { draftTexts, specsDir: postedSpecsDir(specs), ...(comparison === undefined ? {} : { comparison }) }));
  return copy.warning;
}

/**
 * Writes the report of a run that stopped early and throws the error that stopped it. A write that fails (a full
 * disk) is a warning: its error never replaces `reason`, which is what the user has to fix.
 */
export async function failWithPartialReport(
  io: Io,
  runDir: string,
  report: Report,
  draftTexts: Record<string, string>,
  specs: SpecsFolder,
  reason: unknown,
  extras?: ReportExtras,
  user: string | null = null,
): Promise<never> {
  try {
    const warning = await writeReportFiles(runDir, report, draftTexts, specs, extras, user);
    if (warning !== undefined) io.err(`warning: ${warning}\n`);
    io.err(`partial report (${countPhrase(countRun(report))} before the run stopped): ${join(runDir, 'report.html')}\n`);
  } catch (e) {
    warnLine(io, `could not write the partial report: ${firstLine(e instanceof Error ? e.message : String(e))}`);
  }
  throw reason;
}

/** Where a finished run is, and how many specs the project holds: a crawl reads none (`null`), as a crawl of another site is no project's. */
function factsWhere(args: ExecuteArgs, runDir: string, runRef: string): Parameters<typeof runFactsOf>[1] {
  // a crawl of the project's own app has read its specs too; another site's crawl, and a crawl with no config, has none to count
  const readSpecs = args.mode === 'run' || (args.anonymous !== true && args.noConfig !== true);
  return { runRef, reportPath: join(runDir, 'report.html'), specs: readSpecs ? args.specs.length : null, anonymous: args.anonymous === true };
}

export async function executeAndReport(args: ExecuteArgs): Promise<number> {
  const { report, runDir, shareablePath, runRef, extras } = await buildRunReport(args, { useBaseline: args.anonymous !== true });
  setOutcome(args.io, args.mode, { ...runFactsOf(report, factsWhere(args, runDir, runRef)), ...runHintFacts(args, report, extras) });
  // one line from the comparison the page was drawn with (no second scan); none with --quiet, with no earlier run, or when the tool's version differs
  const compare = args.opts.quiet ? undefined : compareText(extras.compare);
  // the next steps come before `report:`, which stays the last line (the installed skill reads it)
  const next = await runNextSteps(args, report.summary.exitCode);
  if (args.changed && args.targets.length === 0) {
    args.io.err(`${unaffectedVerdict(args.changed, report)}${nextLines(next).map((l) => `${l}\n`).join('')}report: ${join(runDir, 'report.html')}\n`);
  } else if (args.session?.mode.layout === 'rich') {
    // the box prints the plain `shareable copy:` line itself after the box (and not with --quiet, where the box does not run)
    const rows = args.io.stderrRows?.();
    const box = renderSummaryBox(
      {
        report, reportPath: join(runDir, 'report.html'), shareablePath, next,
        ...(rows === undefined ? {} : { rows }), ...(compare === undefined ? {} : { compare }), ...(args.opts.verbose ? { verbose: true } : {}),
      },
      args.session.style,
    );
    args.io.err(`${box.join('\n')}\n`);
  } else {
    args.io.err(summary(report, join(runDir, 'report.html'), { ...args.opts, shareablePath, next, ...(compare === undefined ? {} : { compare }) }));
  }
  if (args.opts.json) args.io.out(renderJson(report));
  return report.summary.exitCode;
}

/**
 * The verdict of a `--changed` run that affected no spec: PASS, or INCOMPLETE when no page of its new routes was opened,
 * with the warnings that say why (D424, D427).
 */
function unaffectedVerdict(changed: NonNullable<ExecuteArgs['changed']>, report: Report): string {
  const blind = report.summary.exitCode === 3;
  const cause = report.warnings.some((w) => w.includes(NOT_STARTED)) ? NOT_STARTED : 'no new route could be opened';
  const word = blind ? `INCOMPLETE (exit 3): no page was checked: ${cause};` : 'PASS (exit 0):';
  const routes = report.newRoutes.length > 0 ? `; ${report.newRoutes.length} new route(s) without a spec: ${report.newRoutes.map(plainLine).join(', ')}` : '';
  const why = blind ? report.warnings.filter((w) => /^no (draft|page) for /.test(w)).map((w) => `warning: ${plainLine(w)}\n`) : [];
  const ci = ciNote(report);
  const range = `${plainLine(changed.base)}...${plainLine(changed.head ?? 'HEAD')}`;
  const what = report.run.ci?.withheld === undefined ? `no specs affected by ${range}` : `nothing was tested: every spec affected by ${range} needs a sign-in`;
  return `smokejumper ${word} ${what}${routes}\n${why.join('')}${ci === null ? '' : `${plainLine(ci)}\n`}`;
}

const entries = (n: number): string => (n === 1 ? '1 entry' : `${n} entries`);

/**
 * Runs without the baseline and writes what it found: the entries of every route the run visited are
 * replaced, those of other routes stay, and `prune` drops them (D160). A run that did not complete writes
 * nothing and exits 3: a partial view would delete the entries of the pages it never reached. A run with a
 * gating `page` finding (a page that did not load or landed elsewhere) counts as not complete (D172).
 */
export async function recordBaseline(args: ExecuteArgs, options: { prune?: boolean } = {}): Promise<number> {
  // recording a baseline never spends model budget: flows replay from the cache and rules only
  args = { ...args, command: 'baseline', opts: { ...args.opts, model: false, judge: false } };
  const file = resolve(args.config.root, args.config.baseline.file);
  // read first, so a file that is not a baseline stops the command before a browser starts
  const existing = await readBaseline(file);
  const { report, runDir, runRef, extras, metLeftOut, metByRedirect } = await buildRunReport(args, { useBaseline: false });
  setOutcome(args.io, 'baseline', { ...runFactsOf(report, factsWhere(args, runDir, runRef)), ...runHintFacts(args, report, extras) });
  const reasons = incompleteReasons(report);
  if (reasons.length > 0) {
    args.io.err(`error: baseline not written: the run did not complete (${reasons.join('; ')}). The baseline file was not changed.\n`);
    return 3;
  }
  const visited = new Set(report.pages.map((p) => p.route));
  // a route that was left out on purpose is not gone: --prune keeps its entries (D412)
  const allLeftOut = args.exclusion === undefined ? [] : leftOutPaths(args.exclusion, metLeftOut, metByRedirect);
  const isLeftOut = leftOutRoute(args.exclusion, args.targets, allLeftOut, args.baseURL);
  const { kept, pruned } = carryOverEntries(existing, visited, options.prune === true, isLeftOut, report);
  // a `page` finding is never recorded (a draft spec's, which does not gate, included): it is not a known defect to live with
  const baseline = await writeBaseline(file, report.findings.filter((f) => f.status !== 'suppressed' && f.source !== 'page'), kept);
  const n = baseline.entries.length;
  setOutcome(args.io, 'baseline', { entries: n });
  args.io.err(`baseline: wrote ${n} finding${n === 1 ? '' : 's'} to ${file}\n`);
  const elsewhere = kept.filter((e) => !visited.has(e.route)).length;
  if (elsewhere > 0) args.io.err(`baseline: kept ${entries(elsewhere)} of routes this run did not visit\n`);
  if (kept.length > elsewhere) args.io.err(`baseline: kept ${entries(kept.length - elsewhere)} of a check or a color scheme that this run did not look at\n`);
  if (pruned > 0) args.io.err(`baseline: pruned ${entries(pruned)} of routes this run did not visit\n`);
  // baseline prints no summary, so the compare and anomalies lines are plain lines here, as in the summary of a run
  const compare = args.opts.quiet ? undefined : compareText(extras.compare);
  if (compare !== undefined) args.io.err(`compare: ${plainLine(compare)}\n`);
  const anomalies = args.opts.quiet ? undefined : anomalyLine(report);
  if (anomalies !== undefined) args.io.err(`${anomalies}\n`);
  return 0;
}

export async function guarded(io: Io, opts: GlobalOptions, fn: () => Promise<number>): Promise<number> {
  try {
    return await fn();
  } catch (e) {
    // an error message may quote a URL (`cannot reach http://user:pw@host`): a credential in it is not printed (D178)
    if (e instanceof InfraError || e instanceof ConfigError || (e instanceof Error && e.name === 'CacheError')) {
      io.err(`error: ${errorText(e.message)}\n`);
    } else if (e instanceof SpecError) {
      io.err(`error: ${errorText(e.message)}\n`);
    } else {
      io.err(`error: unexpected failure: ${errorText((e as Error).message)}\n`);
      // the stack keeps its lines; each one is plain
      if (opts.verbose) io.err(`${redactText((e as Error).stack ?? '').split('\n').map(plainLine).join('\n')}\n`);
    }
    return 2;
  }
}
