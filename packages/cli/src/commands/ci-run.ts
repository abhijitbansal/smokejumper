// What `run --ci` does with the `ci` block of the config (D610): it turns the block, with the flags that win over it, into the
// options and the config that the rest of `run` reads anyway: `--changed --base`, `checks.<id>.enabled` and `--no-model`.
import type { RunCi } from '@smokejumper/core';
import { CI_AI, CI_SCOPES, CONFIG_CHECK_IDS, type CiAi, type CiScope, type ConfigCheckId, type ResolvedConfig } from '@smokejumper/spec';
import { warnLine } from '../error-text';
import type { Withheld } from '../ci/withheld';
import type { Io } from '../io';
import { plainLine, redactTyped } from '../text';
import type { RunOptions } from './run';
import { modelAvailable } from './shared';

/** What `smokejumper ci` hands to the runs it starts (D680); no flag of `run` or `crawl` sets it. */
export interface CiJob {
  /** false: `ci.gate` is off, and the report says that its result does not count */
  gate: boolean;
  checks: 'all' | ConfigCheckId[];
  /** the sign-ins that GitHub gives this job no secrets for (0.10.0) */
  withheld?: Withheld;
}

/** What a report says of a run of a job that does not gate. */
export const reportOnly = (job: CiJob | undefined): Pick<RunCi, 'gate'> => (job?.gate === false ? { gate: false } : {});

export interface CiRun {
  options: RunOptions;
  config: ResolvedConfig;
  /** what the report says of this CI run; absent without `--ci` */
  ci?: RunCi;
}

/** The flags that only `--ci` reads, as they were typed and checked. */
interface CheckedFlags {
  checks?: 'all' | ConfigCheckId[];
  scope?: CiScope;
  ai?: CiAi;
}

export const typed = (value: string): string => `"${plainLine(redactTyped(value))}"`;

export function oneOf<T extends string>(flag: string, value: string | undefined, accepted: readonly T[]): T | undefined | { error: string } {
  if (value === undefined || (accepted as readonly string[]).includes(value)) return value as T | undefined;
  return { error: `${flag} ${typed(value)} is not accepted. Accepted: ${accepted.join(', ')}` };
}

export function checkList(value: string | undefined): CheckedFlags['checks'] | { error: string } {
  if (value === undefined || value === 'all') return value;
  const ids = value.split(',');
  if (ids.every((id) => (CONFIG_CHECK_IDS as readonly string[]).includes(id))) return ids as ConfigCheckId[];
  return { error: `--checks ${typed(value)} is not all or a list of check ids joined by commas. Accepted ids: ${CONFIG_CHECK_IDS.join(', ')}` };
}

export const isError = (value: unknown): value is { error: string } => typeof value === 'object' && value !== null && 'error' in value;

function flagsOf(options: RunOptions): CheckedFlags | { error: string } {
  const checks = checkList(options.checks);
  if (isError(checks)) return checks;
  const scope = oneOf('--scope', options.scope, CI_SCOPES);
  if (isError(scope)) return scope;
  const ai = oneOf('--ai', options.ai, CI_AI);
  if (isError(ai)) return ai;
  if (scope === 'all' && options.changed) return { error: '--scope all and --changed do not go together' };
  if (ai === 'on' && options.model === false) return { error: '--ai on and --no-model do not go together' };
  return { ...(checks === undefined ? {} : { checks }), ...(scope === undefined ? {} : { scope }), ...(ai === undefined ? {} : { ai }) };
}

/**
 * The diff the run is narrowed to. `changed` needs a ref: `--base`, else the base branch of the pull request. With neither,
 * every spec runs, which misses nothing, and a warning says so; a typed `--changed` keeps its own error. `GITHUB_BASE_REF`
 * is a branch name of the repository, and git gets it after `--end-of-options`, so it is never read as an option.
 */
function scopeOptions(options: RunOptions, scope: CiScope, io: Io): RunOptions {
  const { base, head, changed: typedChanged, ...rest } = options;
  if (scope === 'all') {
    if ((base !== undefined || head !== undefined) && !options.quiet) io.err('ci: scope is all, so --base and --head are not used\n');
    return rest;
  }
  const branch = io.env.GITHUB_BASE_REF;
  const from = base ?? (branch ? `origin/${branch}` : undefined);
  if (from === undefined && !typedChanged) {
    warnLine(io, 'ci: no base to compare with (give --base <ref>, or set GITHUB_BASE_REF), so every spec runs');
    return rest;
  }
  return { ...rest, changed: true, ...(from === undefined ? {} : { base: from }), ...(head === undefined ? {} : { head }) };
}

/** The config with every check that the list leaves out switched off, as `checks.<id>.enabled: false` does (D580). It only narrows. */
export function onlyChecks(config: ResolvedConfig, wanted: 'all' | ConfigCheckId[]): ResolvedConfig {
  if (wanted === 'all') return config;
  const checks = Object.fromEntries(
    CONFIG_CHECK_IDS.map((id) => [id, wanted.includes(id) ? config.checks[id] : { ...config.checks[id], enabled: false }]),
  ) as ResolvedConfig['checks'];
  return { ...config, checks };
}

/** The options and config of the run, or an exit code for flags that are refused. */
export function ciRunOf(options: RunOptions, config: ResolvedConfig, io: Io): CiRun | number {
  if (!options.ci) {
    if (options.checks === undefined && options.scope === undefined && options.ai === undefined) return { options, config };
    io.err('error: --checks, --scope and --ai only apply together with --ci\n');
    return 2;
  }
  const flags = flagsOf(options);
  if (isError(flags)) {
    io.err(`error: ${flags.error}\n`);
    return 2;
  }
  const scoped = scopeOptions(options, flags.scope ?? (options.changed ? 'changed' : config.ci.scope), io);
  const ai = flags.ai ?? (options.model === false ? 'off' : config.ci.ai);
  return {
    options: ai === 'off' ? { ...scoped, model: false } : scoped,
    config: onlyChecks(config, flags.checks ?? config.ci.checks),
    ci: { ai: ai === 'off' ? 'off' : modelAvailable(io, config, {}) ? 'on' : 'no-key', ...reportOnly(options.ciJob) },
  };
}
