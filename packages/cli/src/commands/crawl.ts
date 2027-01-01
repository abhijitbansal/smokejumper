import { resolve } from 'node:path';
import type { Command } from 'commander';
import { assertSignInEnv } from '@smokejumper/core';
import { applyEnvHeaders, loadSpecs, resolveConfig, sayingWhy, shownName, type ResolvedConfig, type Screen, type Spec } from '@smokejumper/spec';
import { needsWithheld, withheldInReport } from '../ci/withheld';
import { errorText } from '../error-text';
import { collectExclude, EXCLUDE_OPTION, excludeProblem, exclusionOf } from '../exclude';
import { givenFlags, type GivenFlag } from '../given-flags';
import type { Io } from '../io';
import { loadProjectConfig } from '../project-config';
import { parseViewports, SCREEN_PARTS, screensOfParts, type ScreenPart } from '../screen-flag';
import { redactTyped } from '../text';
import { onlyChecks, reportOnly, type CiJob } from './ci-run';
import { stateCoversOrigin } from './crawl-auth';
import { redirectsAuthProblem } from './redirects-auth';
import { DEFAULT_LOG_KEEP } from '../log/dir';
import { addConfigSecrets, withSession, type Session } from '../session';
import { runNameFrom, runUser } from './run-name';
import { darkAsked, executeAndReport, type ExecuteArgs, type GlobalOptions } from './shared';

export interface CrawlOptions extends GlobalOptions {
  maxPages?: string;
  viewports?: string;
  devServer?: boolean;
  /** run Lighthouse on each route after the checks (also `lighthouse.enabled` in the config) */
  lighthouse?: boolean;
  json?: boolean;
  project?: boolean;
  /** file the run under `<runsDir>/<name>/` (also SMOKEJUMPER_RUN_ID) */
  runId?: string;
  /** a key of the config's `auth`: crawl every page with that saved sign-in (D322) */
  auth?: string;
  /** path globs of pages to leave out, added to the config's `exclude` and `crawl.exclude` (repeatable, D412) */
  exclude?: string[];
  /** crawl the pages robots.txt disallows too, for this run (D439) */
  ignoreRobots?: boolean;
  /** set by `smokejumper ci` only (D680) */
  ciJob?: CiJob;
}

/** `crawl.robots`: `auto` obeys robots.txt only for a site that is not the config's `baseURL` (none, with no config). */
function obeysRobots(config: ResolvedConfig, options: CrawlOptions, own: boolean): boolean {
  if (options.ignoreRobots === true || config.crawl.robots === 'ignore') return false;
  return config.crawl.robots === 'respect' || !own;
}

function usageError(io: Io, message: string): number {
  io.err(`error: ${message}\n`);
  return 2;
}

/**
 * Prints the line that says a crawl is signed in and returns the auth name its plan carries. For a URL on another origin
 * (`--project`) it first asks whether the state holds anything for that host; when it holds nothing the pages are
 * requested without it, the line says so, and the plan carries no name. A state file that cannot be read here is not
 * judged: the run fails later as a spec's missing state file does.
 */
async function signInFor(name: string | undefined, found: ResolvedConfig | null, start: URL, io: Io): Promise<string | undefined> {
  const entry = name !== undefined && found !== null && Object.hasOwn(found.auth, name) ? found.auth[name] : undefined;
  if (name === undefined || found === null || entry === undefined) return undefined;
  if (new URL(found.baseURL).origin !== start.origin && (await stateCoversOrigin(resolve(found.root, entry.storageState), start)) === false) {
    io.err(`crawl: the saved sign-in "${name}" has no cookies for ${start.origin}; pages there are requested without it\n`);
    return undefined;
  }
  assertSignInEnv(found, [name], io.env);
  io.err(`crawling signed in as "${name}"\n`);
  return name;
}

/** The sign-in of the crawl, or the names of those it could use. */
function signInsOf(auth: string | undefined, config: ResolvedConfig): { auth?: string; signIns?: string[] } {
  if (auth !== undefined) return { auth };
  const signIns = Object.keys(config.auth);
  return signIns.length > 0 ? { signIns } : {};
}

/** The URL to crawl from; an exit code when it is no http(s) URL. */
function startUrlOf(url: string, io: Io): URL | number {
  try {
    const start = new URL(url);
    if (start.protocol !== 'http:' && start.protocol !== 'https:') throw new Error('protocol');
    return start;
  } catch {
    return usageError(io, `"${redactTyped(url)}" is not an http(s) URL`);
  }
}

/** The screen parts and the page cap that `--viewports` and `--max-pages` give, or undefined for a flag not given; an exit code for a bad value. */
function crawlFlagValues(options: CrawlOptions, io: Io): { viewportParts: ScreenPart[] | undefined; maxPagesFlag: number | undefined } | number {
  let viewportParts: ScreenPart[] | undefined;
  if (options.viewports !== undefined) {
    const parsed = parseViewports(options.viewports);
    if (!parsed) return usageError(io, `--viewports must be ${SCREEN_PARTS} (got "${options.viewports}")`);
    viewportParts = parsed;
  }
  let maxPagesFlag: number | undefined;
  if (options.maxPages !== undefined) {
    if (!/^\d+$/.test(options.maxPages) || Number(options.maxPages) < 1 || Number(options.maxPages) > 1000) {
      return usageError(io, `--max-pages must be a whole number from 1 to 1000, the same limit as crawl.maxPages in the config (got "${options.maxPages}")`);
    }
    maxPagesFlag = Number(options.maxPages);
  }
  return { viewportParts, maxPagesFlag };
}

/** The screens `--viewports` names, with the names of the project; undefined without the flag, an exit code for a name or a pair that cannot be used. */
function flagScreens(parts: ScreenPart[] | undefined, found: ResolvedConfig | null, io: Io): Screen[] | undefined | number {
  if (parts === undefined) return undefined;
  const screens = screensOfParts(parts, found?.screens ?? []);
  return 'problem' in screens ? usageError(io, `--viewports: ${screens.problem}`) : screens;
}

/** The exit code for an `--auth` the crawl may not use (an unknown name, or another site's crawl), or null. */
function authRefusal(options: CrawlOptions, found: ResolvedConfig | null, foreign: boolean, start: URL, io: Io): number | null {
  if (options.auth !== undefined && !Object.hasOwn(found?.auth ?? {}, options.auth)) {
    const names = Object.keys(found?.auth ?? {}).map(shownName);
    return usageError(io, sayingWhy(`--auth "${redactTyped(options.auth)}": unknown auth; ${names.length > 0 ? `accepted: ${names.join(', ')}` : 'no auth is configured'}`));
  }
  if (foreign && options.auth !== undefined) {
    return usageError(
      io,
      `--auth is refused: ${start.origin} is not the origin of baseURL (${new URL((found as ResolvedConfig).baseURL).origin}), and a saved sign-in is only sent to its own site; pass --project if this URL is the project's own app`,
    );
  }
  return null;
}

/** The config the crawl runs with: the project's for its own origin, a bare one for another site, with the headers of this run. */
function crawlConfig(found: ResolvedConfig | null, start: URL, foreign: boolean, cwd: string, io: Io): ResolvedConfig {
  // The project's http options (D154) and app version (D347) are for its own origin: an anonymous crawl takes none of them. Headers given
  // for this run in SMOKEJUMPER_HEADERS are the owner's word for the URL being crawled and always apply.
  return applyEnvHeaders(
    found
      ? { ...found, baseURL: start.origin, ...(foreign ? { auth: {}, http: {}, apiOrigins: [], app: {} } : {}) }
      : resolveConfig({ baseURL: start.origin }, cwd, null),
    io.env,
  );
}

/** The specs of the project, which a crawl of its own site is judged by; an invalid one is a warning. */
async function readSpecs(config: ResolvedConfig, io: Io): Promise<Spec[]> {
  const loaded = await loadSpecs(resolve(config.root, config.specsDir), config.root);
  for (const err of loaded.errors) io.err(`warning: ignoring spec: ${errorText(err.message)}\n`);
  for (const spec of loaded.specs) {
    const redirects = redirectsAuthProblem(spec, Object.keys(config.auth));
    if (redirects !== null) io.err(`warning: ${errorText(redirects)}\n`);
  }
  return loaded.specs;
}

/**
 * Validates the flags, reads the config and specs, and returns what to execute, or an exit code. With a `session` (the command's run
 * log, whose `io` the caller passes as `io`) the secrets of the config are kept out of the log as soon as the config is read.
 */
export async function prepareCrawl(url: string, options: CrawlOptions, io: Io, session?: Session, flags?: readonly GivenFlag[]): Promise<ExecuteArgs | number> {
  const named = runNameFrom(options, io.env);
  if ('error' in named) return usageError(io, named.error);
  const start = startUrlOf(url, io);
  if (typeof start === 'number') return start;
  const values = crawlFlagValues(options, io);
  if (typeof values === 'number') return values;
  const { viewportParts, maxPagesFlag } = values;
  const badExclude = excludeProblem(options.exclude);
  if (badExclude !== null) return usageError(io, badExclude);

  const { cwd, config: found } = await loadProjectConfig(io, options);
  // a crawl with no config has only what the environment holds; the project's values stay out of the log even for another site's crawl
  addConfigSecrets(session, found ?? resolveConfig({ baseURL: start.origin }, cwd, null), io.env);
  // a crawl of a site that is not the project's own must never sign in with, or be judged by, the project's state (D152)
  const foreign = found !== null && new URL(found.baseURL).origin !== start.origin && options.project !== true;
  // `logs.keep` is the project's own: a crawl of another site and a crawl with no config use the default (once, so 0 never drops a start that 200 would keep)
  session?.log.setKeep(found !== null && !foreign ? found.logs.keep : DEFAULT_LOG_KEEP);
  // the user's name in the log's own file name, unless the project's `runIdHost` is off (it applies to a crawl of another site too: it is about who runs it)
  session?.setRunUser(runUser(found ?? { runIdHost: true }, io.env));
  const refused = authRefusal(options, found, foreign, start, io);
  if (refused !== null) return refused;
  const screens = flagScreens(viewportParts, found, io);
  if (typeof screens === 'number') return screens;
  const unusedCrawlAuth = foreign && found.crawl.auth !== undefined ? ` (crawl.auth "${found.crawl.auth}" is not used)` : '';
  const notice = `crawl: ${start.origin} is not this project's baseURL; running anonymously${unusedCrawlAuth}`;
  if (foreign) io.err(`${notice}\n`);
  const { ciJob } = options;
  const wanted = foreign ? undefined : (options.auth ?? found?.crawl.auth);
  const isWithheld = wanted !== undefined && ciJob?.withheld?.signIns.includes(wanted) === true;
  const crawlAuth = isWithheld ? undefined : await signInFor(wanted, found, start, io);
  const config = onlyChecks(crawlConfig(found, start, foreign, cwd, io), ciJob?.checks ?? 'all');
  const known = found && !foreign ? await readSpecs(config, io) : [];
  // a finding on a page with a draft spec does not gate, so in CI a draft would hide what is wrong with its page (D678)
  const specs = ciJob === undefined ? known : known.filter((s) => s.frontmatter.status === 'approved');
  const withheldSpecs = specs.filter((spec) => needsWithheld(ciJob?.withheld, spec));
  const exclusion = exclusionOf(config, options.exclude, { crawl: true, anonymous: foreign });

  return {
    io,
    opts: options,
    config,
    mode: 'crawl',
    ...(named.name !== undefined ? { runName: named.name } : {}),
    baseURL: start.origin,
    reachableURL: url,
    specs,
    targets: [],
    // the config's origin, whenever the crawl is of another one (with `--project` too): `baseline` names it in its refusal, a hint names the crawled one
    ...(found !== null && new URL(found.baseURL).origin !== start.origin ? { projectOrigin: new URL(found.baseURL).origin } : {}),
    ...(foreign && found ? { anonymous: true, notices: [notice] } : {}),
    ...(found === null ? { noConfig: true } : {}),
    // a crawl never calls a model, whatever `ci.ai` says
    ...(ciJob === undefined ? {} : { ci: { ai: 'off' as const, ...reportOnly(ciJob), ...withheldInReport(ciJob.withheld, withheldSpecs, isWithheld ? wanted : undefined) } }),
    crawl: {
      startURL: url,
      maxPages: maxPagesFlag ?? config.crawl.maxPages,
      excludes: [...config.crawl.exclude, ...(exclusion?.globs ?? [])],
      viewports: (screens ?? config.screens).map((s) => s.width),
      ...darkAsked(config.colorSchemes),
      ...signInsOf(crawlAuth, config),
      ...(isWithheld || withheldSpecs.length > 0 ? { withheld: { crawl: isWithheld, specs: withheldSpecs, all: specs } } : {}),
      ...(obeysRobots(config, options, found !== null && !foreign) ? { obeyRobots: true } : {}),
    },
    ...(screens ? { screens } : {}),
    ...(exclusion ? { exclusion } : {}),
    ...(session ? { session } : {}),
    ...(flags ? { flags } : {}),
  };
}

export async function runCrawl(url: string, options: CrawlOptions, io: Io, flags?: readonly GivenFlag[]): Promise<number> {
  return withSession(
    io,
    options,
    'crawl',
    async (session) => {
      const prepared = await prepareCrawl(url, options, session.io, session, flags);
      return typeof prepared === 'number' ? prepared : executeAndReport(prepared);
    },
    flags === undefined ? {} : { given: flags },
  );
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('crawl')
    .description('crawl a site (same origin) and run the code checks; no specs needed')
    .argument('<url>', 'start URL')
    .option('--max-pages <n>', 'stop after this many pages (default 50)')
    .option('--viewports <w,w>', 'screen sizes, comma-separated: widths or names such as phone, macbook-16 (default: the config\'s viewports)')
    .option('--dev-server', 'the target is a dev server: duplicate requests do not gate, the perf audits that measure the build are skipped, and the security check does not ask for a CSP or HSTS, a slow page or request only warns')
    .option('--lighthouse', 'run Lighthouse on each route after the checks; needs the lighthouse package; never gates')
    .option('--json', 'print report.json on stdout')
    .option('--project', "use the project's specs, auth and baseline even when the URL is not the config baseURL")
    .option('--auth <name>', "use this saved sign-in (a key of the config's auth) for every page")
    .option('--ignore-robots', 'crawl the pages that robots.txt leaves out too')
    .option('--run-id <name>', 'file this run under <runsDir>/<name>/, a named group of runs (also SMOKEJUMPER_RUN_ID)')
    .option(...EXCLUDE_OPTION, collectExclude)
    .action(async (url: string, _opts: CrawlOptions, cmd: Command) => {
      setCode(await runCrawl(url, cmd.optsWithGlobals<CrawlOptions>(), io, givenFlags(cmd)));
    });
}
