import type { ImpactSummary, RunConfig, RunGit } from '@smokejumper/core';
import type { ResolvedConfig } from '@smokejumper/spec';
import type { GivenFlag } from '../given-flags';
import { credentialSecrets, knownSecrets } from '../log/secrets';
import type { GitRead } from './git';
import { scrubberFor, type Scrub } from './known-secrets';
import { runConfigOf, type RunScope } from './run-config';

export interface RunSetupInput {
  config: ResolvedConfig;
  /** a crawl of another site: it stores no git and only the rows that its tables mark as behaviour */
  anonymous?: boolean | undefined;
  /** a crawl with no config file: it stores the defaults, and no git (the folder is not its project) */
  noConfig?: boolean | undefined;
  flags?: readonly GivenFlag[] | undefined;
  env: Readonly<Record<string, string | undefined>>;
  /** what `readRunGit` read, or null when it was not asked to */
  gitRead: GitRead | null;
  /** the diff of `--changed`: it names the changed files, which a known secret may be in */
  impact?: ImpactSummary | undefined;
  /** false when the command makes no model client whatever the flags say (`callsModelOf`); absent: `--no-model` among the flags decides */
  callsModel?: boolean | undefined;
}

/**
 * Whether the run makes a model client, and so reads the key: only a run does (a crawl builds none, and `baseline`, over the specs or
 * with `--crawl`, turns the model off before it runs), and not with `--no-model`.
 */
export function callsModelOf(run: { mode: 'run' | 'crawl'; opts: { model?: boolean | undefined } }): boolean {
  return run.mode === 'run' && run.opts.model !== false;
}

/** What the run records of its own setup, for `buildReport` to redact and cut (v0.4 design, section 3). */
export interface RunSetup {
  config: RunConfig;
  /** absent when git was not read, null when it was read and nothing is known: the same two cases as `ReportMeta.git` */
  git?: RunGit | null;
  /** the impact of `--changed` with the known secrets taken out of its file names, and absent when there was none */
  impact?: ImpactSummary;
  /** the known secrets of the session and the home folder, for the other free text of the report that comes from the command line (`--base`) */
  scrub: Scrub;
  /** the known secrets only, for the address of the run: a home folder such as `/app` is part of an address, and is never replaced in it (F11) */
  scrubSecrets: Scrub;
}

/** The home directory of the user as the environment names it (`HOME`, `USERPROFILE`), never the operating system's. */
const homesOf = (env: Readonly<Record<string, string | undefined>>): string[] => [env.HOME, env.USERPROFILE].filter((home): home is string => home !== undefined && home !== '');

/**
 * The scrubber for the texts a run saves from its pages (the address and failure of a request log entry, the page text): the values
 * that are secrets (`credentialSecrets`: the headers whose name says so, the password, the model key), replaced one by one as plain
 * text. Not the home folder: the run id already holds the user name on purpose (D409), and a page names `/app` or `/root` in its own
 * paths. A request log is cut and masked by shape where it is recorded; this takes out what no shape knows, such as a header value
 * that a page puts in an address.
 */
export const savedTextScrubberOf = (config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): Scrub => scrubberFor(credentialSecrets(config, env));

/** `savedTextScrubberOf` that also writes the home folder as `~`: for the words of an error, which may name a path (D424). */
export const faultScrubberOf = (config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): Scrub => scrubberFor(credentialSecrets(config, env), homesOf(env));

export function scopeOf(input: Pick<RunSetupInput, 'anonymous' | 'noConfig'>): RunScope {
  if (input.anonymous === true) return 'elsewhere';
  return input.noConfig === true ? 'none' : 'project';
}

/**
 * The setup of a run as the report stores it: the config, the flags and the environment names (`runConfigOf`), and the git state with
 * every known secret taken out of the branch name and the names of the files. The known secrets are those of the config the run used
 * (`knownSecrets`: the values of the headers, the password and the model key, the headers of `SMOKEJUMPER_HEADERS` too). A crawl of
 * another site has the project's headers left out of that config, and stores nothing that came from them.
 */
export function runSetupOf(input: RunSetupInput): RunSetup {
  const secrets = knownSecrets(input.config, input.env);
  const homes = homesOf(input.env);
  const scrub = scrubberFor(secrets, homes);
  const config = runConfigOf({
    config: input.config,
    scope: scopeOf(input),
    flags: input.flags ?? [],
    env: input.env,
    secrets,
    homes,
    ...(input.callsModel === undefined ? {} : { callsModel: input.callsModel }),
  });
  return {
    config,
    ...(input.gitRead === null ? {} : { git: input.gitRead.git === null ? null : scrubbedGit(input.gitRead.git, scrub) }),
    ...(input.impact === undefined ? {} : { impact: scrubbedImpact(input.impact, scrub) }),
    scrub,
    scrubSecrets: scrubberFor(secrets),
  };
}

/**
 * The impact with the known secrets taken out of the free text that names a file: the changed files, the ignored ones, the files
 * of an escalation and what a reason says. The ids, the rules and the routes are not touched: they are words a schema holds.
 */
function scrubbedImpact(impact: ImpactSummary, scrub: Scrub): ImpactSummary {
  return {
    ...impact,
    reason: Object.fromEntries(Object.entries(impact.reason).map(([id, files]) => [id, files.map(scrub)])),
    escalations: impact.escalations.map((e) => ({ ...e, file: scrub(e.file), detail: scrub(e.detail) })),
    changedFiles: impact.changedFiles.map((c) => ({ ...c, path: scrub(c.path) })),
    ignoredFiles: impact.ignoredFiles.map(scrub),
    warnings: impact.warnings.map(scrub),
  };
}

function scrubbedGit(git: RunGit, scrub: Scrub): RunGit {
  return {
    ...git,
    branch: git.branch === null ? null : scrub(git.branch),
    ...(git.files === undefined ? {} : { files: git.files.map((file) => ({ ...file, path: scrub(file.path) })) }),
  };
}
