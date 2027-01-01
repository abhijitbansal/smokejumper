// `smokejumper ci` (D676, D680): one CI job from the config. It starts or serves the app, runs the specs, a crawl or both by the code
// that `run` and `crawl` use, tells GitHub the result and always stops the app. A workflow, and a person who wants to know what the
// workflow will say, call the same command.
import { readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import type { Command } from 'commander';
import { assertSignInEnv, checkedAnyPage, type Report } from '@smokejumper/core';
import { applyEnvHeaders, loadSpecs, type ResolvedConfig } from '@smokejumper/spec';
import { openApp } from '../ci/app';
import { KEY_ENV, appEnv, runEnv } from '../ci/env';
import { withoutJobCommands, writeGitHubFiles, writeGitHubFolders, type CiExit, type CiResult, type CiRunResult } from '../ci/github';
import { ciSettings, type CiFlags, type CiSettings } from '../ci/settings';
import { exclusionOf, leaveOutSpecs } from '../exclude';
import { needsWithheld, withheldOf, withheldWords, type Withheld } from '../ci/withheld';
import { errorText } from '../error-text';
import { givenFlags, type GivenFlag } from '../given-flags';
import type { Io } from '../io';
import { knownSecrets } from '../log/secrets';
import { newInvocation, setOutcome, type Invocation } from '../outcome';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import { scrubberFor } from '../provenance/known-secrets';
import { jsonText, plainLine, redactTyped } from '../text';
import { checkList, isError, type CiJob } from './ci-run';
import { runCrawl } from './crawl';
import { stateCoversOrigin } from './crawl-auth';
import { reportSpecProblems, runRun } from './run';
import { guarded, type GlobalOptions } from './shared';

export interface CiOptions extends GlobalOptions, CiFlags {
  print?: boolean;
  json?: boolean;
}

interface Job {
  config: ResolvedConfig;
  settings: CiSettings;
  /** the sign-ins that are left out, because GitHub gives this job no secrets */
  withheld?: Withheld;
  /** the sign-ins that the job is sure to use */
  signIns: string[];
}

/** The order in which one result of two hides the other: a broken setup, then a failure, then a run that did not complete. */
const WORST_FIRST = [2, 1, 3, 0] as const;

/** The exit code of a job with these runs. None is a job that tested nothing. */
export function worstExit(codes: readonly number[]): CiExit {
  if (codes.length === 0) return 2;
  return WORST_FIRST.find((code) => codes.includes(code)) ?? 2;
}

/**
 * The exit code of the job. Without the gate findings and an incomplete run do not count. A broken setup always does, and so does a
 * run that checked no page (`looked` is false), or a job that tests nothing would be green.
 */
export function jobExit(verdict: CiExit, gate: boolean, looked: boolean): CiExit {
  if (gate || verdict === 0) return verdict;
  return verdict === 2 || !looked ? 2 : 0;
}

const isFolder = async (path: string): Promise<boolean> => (await stat(path).catch(() => null))?.isDirectory() ?? false;
const isFile = async (path: string): Promise<boolean> => (await stat(path).catch(() => null))?.isFile() ?? false;

/** Reads the config and the specs once and settles what the job does; an exit code when it cannot be done. */
async function jobOf(options: CiOptions, io: Io): Promise<Job | number> {
  // quiet: each run says itself which config it reads
  const { cwd, config, search } = await loadProjectConfig(io, { ...options, quiet: true, needed: true });
  if (config === null) {
    io.err(`error: ${noConfigMessage(cwd, 'init', search)}\n`);
    return 2;
  }
  const folder = join(config.root, config.specsDir);
  const loaded = await loadSpecs(folder, config.root);
  // a spec that cannot be read is never a reason to crawl instead; a crawl that was asked for warns about it itself
  if ((options.test ?? config.ci.test) !== 'crawl' && reportSpecProblems({ quiet: true }, loaded, io)) return 2;
  const settings = ciSettings(options, config, loaded.specs, await isFolder(folder));
  if (isError(settings)) {
    io.err(`error: ${errorText(settings.error)}\n`);
    return 2;
  }
  const used = [...loaded.specs.flatMap((spec) => spec.frontmatter.auth ?? []), ...(settings.test === 'specs' || config.crawl.auth === undefined ? [] : [config.crawl.auth])];
  const withheld = (await withheldOf(config, used, io.env)) ?? undefined;
  const exclusion = exclusionOf(config, undefined);
  const specs = exclusion === undefined ? loaded.specs : leaveOutSpecs(loaded.specs, exclusion, settings.url).specs;
  const narrows = settings.scope === 'changed' && Boolean(options.base ?? io.env.GITHUB_BASE_REF);
  const ofSpecs = settings.test === 'crawl' || narrows ? [] : specs.flatMap((spec) => spec.frontmatter.auth ?? []);
  const ofCrawl = settings.test === 'specs' ? [] : [config.crawl.auth].filter((name) => name !== undefined);
  // a name that the config does not have is an error of the run, which says where it stands
  const signIns = [...ofCrawl, ...ofSpecs].filter((name) => Object.hasOwn(config.auth, name) && !withheld?.signIns.includes(name));
  if (withheld === undefined) return { config, settings, signIns };
  // beside a crawl, specs of which none can run are no broken part of the job. With a diff the run says itself that it tested nothing
  const onlyCrawl = settings.test === 'both' && !narrows && specs.length > 0 && specs.every((spec) => needsWithheld(withheld, spec));
  return { config, settings: onlyCrawl ? { ...settings, test: 'crawl', why: 'every spec needs a sign-in, so only the crawl runs' } : settings, withheld, signIns };
}

function appWords({ app }: CiSettings): string {
  if (app.kind === 'start') return `started with: ${plainLine(app.command)}`;
  return app.kind === 'serve' ? `served from ${plainLine(app.folder)}` : 'has to run already';
}

/** What `--print` shows: each setting with its source. The start command is printed as it is written, never with the value of a variable. */
function printSettings({ config, settings }: Job, json: boolean, io: Io): void {
  // the config may put the value of a variable into the address
  const url = plainLine(redactTyped(scrubberFor(knownSecrets(config, io.env))(settings.url)));
  if (json) return io.out(`${jsonText({ config: config.file, ...settings, url })}\n`);
  const { from, folders } = settings;
  const rows: Array<[string, string, string?]> = [
    ['config', plainLine(config.file ?? '')],
    ['test', `${settings.test} (${settings.why})`, from.test],
    ['gate', settings.gate ? 'on' : 'off (report only)', from.gate],
    ['app', appWords(settings), from.app],
    ['url', url, from.url],
    ['wait', `${settings.waitSeconds} s`, from.waitSeconds],
    ['checks', settings.checks, from.checks],
    ['scope', settings.scope, from.scope],
    ['ai', aiWords(settings), from.ai],
    ['specs', plainLine(folders.specs)],
    ['runs', plainLine(folders.runs)],
    ['cache', plainLine(folders.cache)],
  ];
  io.out(rows.map(([name, value, source]) => `${name.padEnd(7)} ${withoutJobCommands(value)}${source === undefined ? '' : `  [${source}]`}\n`).join(''));
}

const callsNoModel = ({ ai, test }: Job['settings']): boolean => ai === 'on' && test === 'crawl';

function aiWords(settings: Job['settings']): string {
  if (callsNoModel(settings)) return 'on, but a crawl calls no model';
  return settings.ai === 'on' && !settings.judge ? 'on, without the judge' : settings.ai;
}

/** The headers of the wait: those of the config and of the environment, and the basic auth of a protected preview. */
function waitHeaders({ http }: ResolvedConfig): Record<string, string> {
  const { credentials } = http;
  const basic: Record<string, string> = credentials === undefined ? {} : { authorization: `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}` };
  return { ...basic, ...http.headers };
}

interface OneRun {
  mode: CiRunResult['mode'];
  exitCode: number;
  /** it passed, or its report has a page that was checked */
  looked: boolean;
  run?: CiRunResult;
}

const looksAtPages = async (report: string): Promise<boolean> => checkedAnyPage(JSON.parse(await readFile(report, 'utf8')) as Report);

/** Does one run with facts of its own: with those of the command, a second run would overwrite where the first one is. Its secrets stay shared, so that a later line cannot quote one. */
async function oneRun(mode: CiRunResult['mode'], io: Io, start: (io: Io) => Promise<number>, beside?: CiRunResult): Promise<OneRun> {
  const invocation: Invocation = { ...newInvocation(), secrets: io.invocation?.secrets ?? [], ...(beside === undefined ? {} : { beside: basename(beside.dir) }) };
  const exitCode = await start({ ...io, invocation });
  const { runFolder } = invocation;
  const none = { mode, exitCode, looked: exitCode === 0 };
  if (runFolder === undefined) return none;
  const report = join(runFolder.runDir, 'report.json');
  // a run that stopped early has a partial report, or none when that could not be written either; its summary is written last
  if (!(await isFile(report)) || !(await isFile(join(runFolder.runDir, 'summary.md')))) return none;
  return { mode, exitCode, looked: exitCode === 0 || (await looksAtPages(report)), run: { mode, id: runFolder.runRef, dir: runFolder.runDir, report, exitCode, signedIn: invocation.usedSignIn === true } };
}

/** The flags of `ci` that `run` has too, for the setup that the report of the run stores. */
const RUN_FLAGS: ReadonlySet<string> = new Set(['--base-url', '--base', '--scope', '--checks', '--ai', '--no-judge']);
/** Those that a crawl obeys. */
const CRAWL_FLAGS: ReadonlySet<string> = new Set(['--base-url', '--checks']);

async function runTests({ settings, withheld }: Job, options: CiOptions, io: Io, flags: readonly GivenFlag[]): Promise<CiResult> {
  const checks = checkList(settings.checks);
  if (isError(checks) || checks === undefined) throw new Error(`checks that were settled are refused: ${settings.checks}`);
  const ciJob: CiJob = { gate: settings.gate, checks, ...(withheld === undefined ? {} : { withheld }) };
  const { config, cwd, quiet, verbose } = options;
  const shared = { ...(config === undefined ? {} : { config }), ...(cwd === undefined ? {} : { cwd }), ...(quiet ? { quiet } : {}), ...(verbose ? { verbose } : {}), ciJob };
  const done: OneRun[] = [];
  if (settings.test !== 'crawl') {
    const run = {
      ...shared, ci: true, baseUrl: settings.url, scope: settings.scope, checks: settings.checks, ai: settings.ai,
      ...(options.base === undefined ? {} : { base: options.base }), ...(settings.judge ? {} : { judge: false }),
    };
    done.push(await oneRun('run', io, (own) => runRun(run, own, flags.filter((f) => RUN_FLAGS.has(f.flag)))));
  }
  if (settings.test !== 'specs') done.push(await oneRun('crawl', io, (own) => runCrawl(settings.url, { ...shared, project: true }, own, flags.filter((f) => CRAWL_FLAGS.has(f.flag))), done[0]?.run));
  const verdict = worstExit(done.map((d) => d.exitCode));
  const blind = done.filter((d) => !d.looked);
  const exitCode = jobExit(verdict, settings.gate, blind.length === 0);
  // a broken setup has said what is wrong
  if (exitCode === 2 && verdict !== 2) for (const { mode } of blind) io.err(`error: the ${mode === 'crawl' ? 'crawl' : 'run of the specs'} checked no page, so this job fails although ci.gate is false\n`);
  return { exitCode, verdict, test: settings.test, runs: done.flatMap((d) => (d.run === undefined ? [] : [d.run])) };
}

/**
 * Why the crawl of this job would go on signed out, or null. `crawl` says it in one line and goes on, which is right for a person who
 * looks at another site; a job would be green for checking less. A new runner has no such file: the script signs in there.
 */
async function lostSignIn({ config, settings, withheld }: Job): Promise<string | null> {
  const name = settings.test === 'specs' ? undefined : config.crawl.auth;
  if (name === undefined || !Object.hasOwn(config.auth, name) || withheld?.signIns.includes(name)) return null;
  const { storageState, setup } = config.auth[name] as ResolvedConfig['auth'][string];
  const { origin } = new URL(settings.url);
  if (new URL(config.baseURL).origin === origin || (await stateCoversOrigin(resolve(config.root, storageState), new URL(settings.url))) !== false) return null;
  const next = setup === undefined ? 'Save the sign-in for this address' : 'Delete the file, and its script signs in again';
  return `the saved sign-in "${name}" (${storageState}) holds nothing for ${origin}, so the crawl would not be signed in. ${next}`;
}

const NOTHING_TESTED: CiResult = { exitCode: 2, verdict: 2, test: null, runs: [] };

/** Brings the app up, runs the tests and stops the app, whatever happens in between. */
async function testApp(job: Job, options: CiOptions, io: Io, flags: readonly GivenFlag[]): Promise<CiResult> {
  const { config, settings } = job;
  const say = (line: string): void => {
    if (!options.quiet) io.err(`ci: ${line}\n`);
  };
  const env = runEnv(io.env, config);
  const withHeaders = applyEnvHeaders(config, env);
  say(withoutJobCommands(`${settings.why}; the app ${appWords(settings)}`));
  // also with `--quiet`: it is the reason when nothing could be tested
  if (job.withheld !== undefined) io.err(`ci: ${withoutJobCommands(plainLine(withheldWords(job.withheld)))}\n`);
  if (callsNoModel(settings)) say('ci.ai is on, but a crawl calls no model: AI works on approved specs');
  // before the app starts: it gets these variables too and may be the first to fail without one
  assertSignInEnv(config, job.signIns, io.env);
  const lost = await lostSignIn(job);
  if (lost !== null) {
    io.err(`error: ${errorText(lost)}\n`);
    return { ...NOTHING_TESTED, test: settings.test };
  }
  const app = await openApp({
    plan: settings.app, url: settings.url, waitSeconds: settings.waitSeconds, headers: waitHeaders(withHeaders), cwd: config.root, env: appEnv(io.env, config),
    ...(config.http.ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
    mask: scrubberFor([...knownSecrets(config, env), ...[io.env[KEY_ENV], io.env.GITHUB_TOKEN, io.env.GH_TOKEN].filter((secret) => secret !== undefined && secret !== '') as string[]]),
    // what the app printed is the reason of an error, so `--quiet` keeps it
    say: (line) => io.err(`  ${line}\n`),
  });
  if ('error' in app) {
    io.err(`error: ${errorText(app.error)}\n`);
    return { ...NOTHING_TESTED, test: settings.test };
  }
  try {
    return await runTests(job, options, { ...io, env }, flags);
  } finally {
    await app.stop();
  }
}

const lastLine = ({ exitCode, verdict }: CiResult): string => {
  if (exitCode !== 0) return `failed (exit ${exitCode})`;
  if (verdict === 3) return 'report only: a run that did not complete does not fail this job';
  return verdict === 0 ? 'passed' : 'report only: findings do not fail this job';
};

export async function runCi(options: CiOptions, io: Io, flags: readonly GivenFlag[] = []): Promise<number> {
  let result = NOTHING_TESTED;
  const code = await guarded(io, options, async () => {
    const job = await jobOf(options, io);
    if (typeof job === 'number') return job;
    // also before a run: a folder that GitHub cannot take is said before anything is tested
    await writeGitHubFolders(job.settings.folders, io.env, Object.entries(job.config.auth).map(([name, { storageState }]) => ({ name, path: resolve(job.config.root, storageState) })));
    if (options.print) {
      printSettings(job, options.json === true, io);
      return 0;
    }
    result = { ...NOTHING_TESTED, test: job.settings.test };
    result = await testApp(job, options, io, flags);
    setOutcome(io, 'ci', { runs: result.runs.length });
    return result.exitCode;
  });
  if (options.print) return code;
  const written = await guarded(io, options, async () => {
    await writeGitHubFiles(result, io.env);
    return code;
  });
  if (written !== code) result = { ...result, exitCode: 2 };
  if (options.json) io.out(`${jsonText(result)}\n`);
  io.err(`smokejumper ci: ${lastLine(result)}\n`);
  return result.exitCode;
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('ci')
    .description('run a whole CI job as the ci block of the config says: start the app, run the specs or a crawl, stop the app')
    .option('--print', 'show the settings and where each comes from, and do nothing else')
    .option('--json', 'print the result, or with --print the settings, as one JSON object on stdout')
    .option('--test <auto|specs|crawl|both>', 'what to run (wins over ci.test)')
    .option('--gate <on|off>', 'off: findings do not fail the job (wins over ci.gate)')
    .option('--checks <list>', 'all, or check ids joined by commas (wins over ci.checks)')
    .option('--scope <changed|all>', 'the specs the diff affects, or every spec (wins over ci.scope)')
    .option('--base <ref>', 'the git ref the change is compared with (default: the base branch of the pull request)')
    .option('--ai <off|on>', 'whether a model is called (wins over ci.ai)')
    .option('--no-judge', 'skip the advisory judge')
    .option('--start <command>', 'the command that starts the app (wins over ci.app)')
    .option('--serve <folder>', 'a folder of ready pages to serve (wins over ci.app)')
    .option('--base-url <url>', 'the address to test (wins over ci.app.url and baseURL)')
    .option('--wait <seconds>', 'how long the app may take to answer (wins over ci.app.waitSeconds)')
    .action(async (_opts: CiOptions, cmd: Command) => {
      setCode(await runCi(cmd.optsWithGlobals<CiOptions>(), io, givenFlags(cmd)));
    });
}
