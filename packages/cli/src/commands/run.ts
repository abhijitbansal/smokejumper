import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Command } from 'commander';
import { computeImpact } from '@smokejumper/impact';
import {
  applyEnvHeaders,
  loadSpecs,
  matchesPathGlobs,
  matchesRouteGlobs,
  sayingWhy,
  shownName,
  type Framework,
  type ResolvedConfig,
} from '@smokejumper/spec';
import { assertSignInEnv, type ImpactSummary, type SpecTarget } from '@smokejumper/core';
import { needsWithheld, withheldInReport } from '../ci/withheld';
import { collectExclude, everySpecLeftOut, EXCLUDE_OPTION, excludeProblem, exclusionOf, leaveOutSpecs, type Exclusion } from '../exclude';
import { givenFlags, type GivenFlag } from '../given-flags';
import type { Io } from '../io';
import { startedAs } from '../next-steps/launcher';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import { errorText, specWarningText, warnLine } from '../error-text';
import { plainLine, redactTyped } from '../text';
import { useConfig, withSession, type Session } from '../session';
import { redirectsAuthProblem } from './redirects-auth';
import { runNameFrom } from './run-name';
import { darkAsked, executeAndReport, type ExecuteArgs, type GlobalOptions } from './shared';
import { ciRunOf, type CiJob } from './ci-run';
import { collectTag, selectByTags } from './spec-tags';

export interface RunOptions extends GlobalOptions {
  spec?: string;
  baseUrl?: string;
  devServer?: boolean;
  /** run Lighthouse on each route after the checks (also `lighthouse.enabled` in the config) */
  lighthouse?: boolean;
  json?: boolean;
  /** false with --no-model */
  model?: boolean;
  /** false with --no-judge */
  judge?: boolean;
  changed?: boolean;
  base?: string;
  head?: string;
  /** only the specs that carry one of these tags (repeatable, D334); with --spec, only the specs both select */
  tag?: string[];
  /** with --changed and --spec or --tag: exit 0 when the diff's affected specs are all left out by them */
  allowEmpty?: boolean;
  /** file the run under `<runsDir>/<name>/` (also SMOKEJUMPER_RUN_ID) */
  runId?: string;
  /** path globs of pages to leave out, added to the config's `exclude` (repeatable, D412) */
  exclude?: string[];
  /** run as the `ci` block of the config says (D610); `checks`, `scope` and `ai` win over it and need it */
  ci?: boolean;
  checks?: string;
  scope?: string;
  ai?: string;
  /** set by `smokejumper ci` only (D680) */
  ciJob?: CiJob;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What the impact map decided, on stderr before the run: the specs, each escalation with its file, each warning. */
export function printImpact(io: Io, impact: ImpactSummary, specCount: number, framework: Framework): void {
  const ids = impact.affected.length > 0 ? ` (${plainLine(impact.affected.join(', '))})` : '';
  io.err(`impact: ${impact.affected.length} of ${specCount} specs affected${ids}; framework ${framework}\n`);
  for (const e of impact.escalations) io.err(`impact: escalation ${e.rule}${e.file === '' ? '' : ` ${plainLine(e.file)}`}: ${plainLine(e.detail)}\n`);
  for (const w of impact.warnings) io.err(`warning: ${plainLine(w)}\n`);
}

type LoadedSpecs = Awaited<ReturnType<typeof loadSpecs>>;

/** `--base-url` when it is given (an http(s) URL, without its trailing slashes), else the base URL of the config; an exit code for a value that is no URL. */
function baseUrlFor(options: RunOptions, configured: string, io: Io): string | number {
  if (options.baseUrl === undefined) return configured;
  try {
    const u = new URL(options.baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
    return options.baseUrl.replace(/\/+$/, '');
  } catch {
    io.err(`error: --base-url "${plainLine(redactTyped(options.baseUrl))}" is not an http(s) URL\n`);
    return 2;
  }
}

/** The specs that `--spec` and `--tag` select, and that name an auth the config has; an exit code when none, or one that does not, is left. */
function selectSpecs(options: RunOptions, loaded: LoadedSpecs, config: ResolvedConfig, io: Io): LoadedSpecs['specs'] | number {
  let specs = loaded.specs;
  if (options.spec !== undefined) {
    const glob = options.spec;
    specs = specs.filter((s) => matchesPathGlobs([glob], s.id) || matchesPathGlobs([glob], s.relFile));
    if (specs.length === 0) {
      // the glob, the spec ids (file names) and the folder are outside text: one plain line (F13)
      io.err(
        `error: ${errorText(`--spec "${glob}" matches no spec. Spec ids: ${loaded.specs.map((s) => s.id).join(', ') || '(none found in ' + config.specsDir + ')'}`)}\n`,
      );
      return 2;
    }
  }
  // --tag (D334): each tag must match a spec of the project, and with --spec only the specs that both flags select run
  const tags = options.tag ?? [];
  if (tags.length > 0) {
    const tagged = selectByTags(loaded.specs, tags);
    if ('error' in tagged) {
      io.err(`error: ${errorText(tagged.error)}\n`);
      return 2;
    }
    const carrying = new Set(tagged.specs.map((s) => s.id));
    specs = specs.filter((s) => carrying.has(s.id));
    if (specs.length === 0) {
      const tagsNamed = tags.map((t) => `--tag "${t}"`).join(' ');
      io.err(`error: ${errorText(`${options.spec === undefined ? tagsNamed : `--spec "${options.spec}" and ${tagsNamed}`} select no spec together`)}\n`);
      return 2;
    }
  }
  // A project that has just run init has no spec. A plain run then has nothing to run, which is an error; the
  // pull request check (--changed) is told below, once the diff is known, whether a new page needs a draft.
  if (specs.length === 0 && !options.changed) {
    io.err(`error: ${errorText(`no specs found in ${config.specsDir}. Add spec files there (see the README).`)}\n`);
    return 2;
  }
  const authNames = Object.keys(config.auth);
  for (const s of specs) {
    const auth = s.frontmatter.auth;
    if (auth !== undefined && !authNames.includes(auth)) {
      // the file name, the auth name and the names of the config are outside text: one plain line (F13)
      io.err(`error: ${errorText(sayingWhy(`${s.relFile} uses auth "${auth}", which is not in config.auth. Accepted names: ${authNames.map(shownName).join(', ') || '(none configured)'}`))}\n`);
      return 2;
    }
    const redirects = redirectsAuthProblem(s, authNames);
    if (redirects !== null) {
      io.err(`error: ${errorText(redirects)}\n`);
      return 2;
    }
  }
  return specs;
}

/** Without the specs that `exclude` or `--exclude` leaves out; an exit code when that leaves none of those that were to run. */
function withoutExcluded(
  options: RunOptions,
  io: Io,
  exclusion: Exclusion,
  specs: LoadedSpecs['specs'],
  baseURL: string,
): { specs: LoadedSpecs['specs']; exclusion: Exclusion } | number {
  const left = leaveOutSpecs(specs, exclusion, baseURL);
  if (specs.length === 0 || left.specs.length > 0) return left;
  const line = everySpecLeftOut(exclusion.by, options.spec !== undefined);
  // the diff's affected specs are all left out: as with --spec and --tag, --allow-empty says an empty run is fine
  if (options.changed && options.allowEmpty) {
    if (!options.quiet) io.err(`impact: ${line}\n`);
    return 0;
  }
  io.err(`error: ${line}\n`);
  return 2;
}

/** A new route that is left out gets no draft and is not listed as one without a spec. */
function withoutExcludedRoutes(impact: ImpactSummary, globs: readonly string[]): ImpactSummary {
  const out = impact.newRoutes.filter((r) => matchesRouteGlobs(globs, r));
  if (out.length === 0) return impact;
  return {
    ...impact,
    newRoutes: impact.newRoutes.filter((r) => !out.includes(r)),
    warnings: [...impact.warnings, ...out.map((r) => `new route ${r} is left out by exclude; no draft`)],
  };
}

/** The diff affects specs and `--spec` or `--tag` leaves every one of them out: nothing would run, and a quiet PASS would read as "checked". Exit 2 unless the caller said an empty run is fine. */
function exitForUnselected(options: RunOptions, tags: readonly string[], impact: ImpactSummary, io: Io): number {
  const flags = [...(options.spec !== undefined ? [`--spec ${options.spec}`] : []), ...tags.map((t) => `--tag ${t}`)].join(' ');
  const line = `${plainLine(`impact: ${plural(impact.affected.length, 'spec')} affected, none selected by ${flags}`)}\n`;
  if (options.allowEmpty) {
    if (!options.quiet) io.err(line);
    return 0;
  }
  io.err(line);
  const both = options.spec !== undefined && tags.length > 0;
  const names = options.spec === undefined ? '--tag' : both ? '--spec and --tag' : '--spec';
  io.err(`error: nothing to run. Pass --allow-empty to exit 0 when the diff affects specs that ${names} ${both ? 'leave' : 'leaves'} out, or change ${both ? '--spec or --tag' : names}\n`);
  return 2;
}

/** What the diff from `base` (to `--head`, or the working tree) affects. */
function impactOf(options: RunOptions, base: string, config: ResolvedConfig, all: LoadedSpecs['specs']): Promise<ImpactSummary> {
  return computeImpact({
    projectRoot: config.root,
    base,
    head: options.head,
    specs: all,
    framework: config.framework,
    specsDir: config.specsDir,
    cacheDir: config.cache.dir,
    runsDir: config.runsDir,
    ignore: config.impact.ignore,
    global: config.impact.global,
    notComparedHint: 'run without --changed to test every spec',
  });
}

/** Says why the spec files cannot be used and returns true when one is invalid; the warnings of the others go to stderr unless `--quiet`. */
export function reportSpecProblems(options: Pick<RunOptions, 'quiet'>, loaded: LoadedSpecs, io: Io): boolean {
  if (loaded.errors.length > 0) {
    io.err(`error: ${loaded.errors.length} spec file(s) are invalid:\n`);
    for (const err of loaded.errors) io.err(`  ${errorText(err.message)}\n`);
    return true;
  }
  if (!options.quiet) for (const w of loaded.warnings) io.err(`warning: ${specWarningText(w)}\n`);
  return false;
}

/**
 * Without `--changed` the specs are as selected (and `--base`, `--head` and `--allow-empty` are refused). With it, only the specs the diff affects
 * run, and the diff goes with them as `changed`; an exit code when there is nothing to run or the flags do not fit.
 */
async function narrowToChange(
  options: RunOptions,
  io: Io,
  config: ResolvedConfig,
  all: LoadedSpecs['specs'],
  specs: LoadedSpecs['specs'],
  exclude: readonly string[],
): Promise<{ specs: LoadedSpecs['specs']; changed?: ExecuteArgs['changed'] } | number> {
  if (!options.changed) {
    if (options.base !== undefined || options.head !== undefined) {
      io.err('error: --base and --head only apply together with --changed\n');
      return 2;
    }
    if (options.allowEmpty) {
      io.err('error: --allow-empty only applies together with --changed\n');
      return 2;
    }
    return { specs };
  }
  const tags = options.tag ?? [];
  if (!options.base) {
    io.err('error: --changed needs --base <ref> (the git ref the change is compared with, such as origin/main)\n');
    return 2;
  }
  // --allow-empty excuses a --spec, --tag or exclude that leaves out every affected spec; without any it would do nothing, quietly
  if (options.allowEmpty && options.spec === undefined && tags.length === 0 && exclude.length === 0) {
    io.err('error: --allow-empty only applies together with --spec, --tag or an exclude\n');
    return 2;
  }
  const impact = withoutExcludedRoutes(await impactOf(options, options.base, config, all), exclude);
  // No spec and no new page in the diff: the check has nothing to do, and a failing first pull request would
  // only teach the user to switch it off. A new page falls through to the drafting path (a draft is not a gate).
  // Exit 0 stays (D159), but nothing was tested and the run says so, for a misnamed specsDir as for a fresh project (D180).
  if (all.length === 0 && impact.newRoutes.length === 0) {
    const why = (await isDirectory(resolve(config.root, config.specsDir))) ? 'the folder has no spec file' : 'the folder does not exist';
    warnLine(io, `no specs found in ${config.specsDir} (${why}): nothing was tested. If specsDir in the config names the wrong folder, correct it; otherwise draft specs with: ${await startedAs(io)} plan <url>`);
    io.err(`smokejumper PASS (exit 0) with a warning: nothing was tested, because there is no spec in ${errorText(config.specsDir)}\n`);
    return 0;
  }
  const affected = new Set(impact.affected);
  const selected = specs.filter((s) => affected.has(s.id));
  if (selected.length === 0 && (options.spec !== undefined || tags.length > 0) && impact.affected.length > 0) return exitForUnselected(options, tags, impact, io);
  if (!options.quiet) printImpact(io, impact, all.length, config.framework);
  return { specs: selected, changed: { base: options.base, ...(options.head ? { head: options.head } : {}), impact } };
}

/**
 * Validates the flags, reads the config and specs, and returns what to execute, or an exit code. With a `session` (the command's run
 * log, whose `io` the caller passes as `io`) the secrets of the config are kept out of the log as soon as the config is read.
 */
export async function prepareRun(typed: RunOptions, io: Io, session?: Session, flags?: readonly GivenFlag[]): Promise<ExecuteArgs | number> {
  const named = runNameFrom(typed, io.env);
  if ('error' in named) {
    io.err(`error: ${named.error}\n`);
    return 2;
  }
  const { cwd, config: loadedConfig, search } = await loadProjectConfig(io, { ...typed, needed: true });
  if (!loadedConfig) {
    io.err(`error: ${noConfigMessage(cwd, 'init', search)}\n`);
    return 2;
  }
  // before `applyEnvHeaders`, which throws on a malformed SMOKEJUMPER_HEADERS: that error line must not hold a secret either.
  // Also `logs.keep`: with 0 no exit from here on (a bad flag, an invalid spec) writes a log
  useConfig(session, loadedConfig, io.env);
  const found = applyEnvHeaders(loadedConfig, io.env);
  const badExclude = excludeProblem(typed.exclude);
  if (badExclude !== null) {
    io.err(`error: ${badExclude}\n`);
    return 2;
  }
  const baseURL = baseUrlFor(typed, found.baseURL, io);
  if (typeof baseURL === 'number') return baseURL;
  const made = ciRunOf(typed, { ...found, baseURL }, io);
  if (typeof made === 'number') return made;
  const { options, config } = made;

  const loaded = await loadSpecs(resolve(config.root, config.specsDir), config.root);
  if (reportSpecProblems(options, loaded, io)) return 2;

  const selected = selectSpecs(options, loaded, config, io);
  if (typeof selected === 'number') return selected;
  const exclusion = exclusionOf(config, options.exclude);
  const narrowed = await narrowToChange(options, io, config, loaded.specs, selected, exclusion?.globs ?? []);
  if (typeof narrowed === 'number') return narrowed;
  const { changed } = narrowed;
  const left = exclusion === undefined ? undefined : withoutExcluded(options, io, exclusion, narrowed.specs, baseURL);
  if (typeof left === 'number') return left;

  const wanted = left?.specs ?? narrowed.specs;
  const withheld = wanted.filter((spec) => needsWithheld(options.ciJob?.withheld, spec));
  // with a diff nothing is left to test, which the report says; without one the project was to be tested, and was not
  if (withheld.length > 0 && withheld.length === wanted.length && changed === undefined) {
    io.err('error: every spec needs a sign-in, and GitHub gives this pull request no secrets, so nothing could be tested\n');
    return 2;
  }
  const targets: SpecTarget[] = wanted.filter((spec) => !withheld.includes(spec)).map((spec) => ({
    spec,
    url: spec.frontmatter.url ?? spec.frontmatter.route,
    viewports: spec.frontmatter.viewports ?? config.screens.map((s) => s.width),
    ...darkAsked(spec.frontmatter.colorSchemes ?? config.colorSchemes),
    flowViewport: null,
  }));
  assertSignInEnv(config, targets.flatMap(({ spec }) => spec.frontmatter.auth ?? []), io.env);
  return {
    io,
    opts: options,
    config,
    mode: 'run',
    ...(named.name !== undefined ? { runName: named.name } : {}),
    baseURL,
    reachableURL: baseURL,
    specs: loaded.specs,
    targets,
    ...(left ? { exclusion: left.exclusion } : {}),
    ...(changed ? { changed } : {}),
    ...(made.ci ? { ci: { ...made.ci, ...withheldInReport(options.ciJob?.withheld, withheld) } } : {}),
    ...(options.spec !== undefined || options.tag !== undefined || changed ? { narrowed: true } : {}),
    ...(session ? { session } : {}),
    ...(flags ? { flags } : {}),
  };
}

export async function runRun(options: RunOptions, io: Io, flags?: readonly GivenFlag[]): Promise<number> {
  return withSession(
    io,
    options,
    'run',
    async (session) => {
      const prepared = await prepareRun(options, session.io, session, flags);
      return typeof prepared === 'number' ? prepared : executeAndReport(prepared);
    },
    flags === undefined ? {} : { given: flags },
  );
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('run')
    .description('run code checks, flows and the advisory judge for the specs in the config')
    .option('--spec <glob>', 'only specs whose id or file matches this glob')
    .option('--tag <tag>', 'only specs that carry this tag (repeat it for more: a spec with any of them runs; with --spec, a spec must match both)', collectTag)
    .option('--base-url <url>', 'override baseURL from the config')
    .option('--dev-server', 'the target is a dev server: duplicate requests do not gate, the perf audits that measure the build are skipped, and the security check does not ask for a CSP or HSTS, a slow page or request only warns')
    .option('--lighthouse', 'run Lighthouse on each route after the checks; needs the lighthouse package; never gates')
    .option('--json', 'print report.json on stdout')
    .option('--no-model', 'never call the model: flows replay from the cache and rules only, and the judge is skipped')
    .option('--no-judge', 'skip the advisory judge')
    .option('--changed', 'run only the specs the git diff affects (needs --base)')
    .option('--base <ref>', 'with --changed: the git ref the change is compared with')
    .option('--head <ref>', 'with --changed: the git ref with the change (default: HEAD plus the working tree)')
    .option('--allow-empty', 'with --changed and --spec, --tag or an exclude: exit 0, not 2, when they leave out every affected spec')
    .option('--run-id <name>', 'file this run under <runsDir>/<name>/, a named group of runs (also SMOKEJUMPER_RUN_ID)')
    .option(...EXCLUDE_OPTION, collectExclude)
    .option('--ci', 'run as the ci block of the config says: the specs the pull request affects, its checks, and a model only when it asks for one')
    .option('--scope <changed|all>', 'with --ci: the specs the diff affects, or every spec (wins over ci.scope)')
    .option('--checks <list>', 'with --ci: all, or check ids joined by commas (wins over ci.checks)')
    .option('--ai <off|on>', 'with --ci: whether a model is called (wins over ci.ai)')
    .action(async (_opts: RunOptions, cmd: Command) => {
      setCode(await runRun(cmd.optsWithGlobals<RunOptions>(), io, givenFlags(cmd)));
    });
}
