import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Command } from 'commander';
import { redactDeep, ReportSchema, RUN_ID_PATTERN, type Report } from '@smokejumper/core';
import { chosenRun, GitHubError, PART_HEADING, partOfReport, readPullRequestContext, renderMarkdown, renderTwoRuns, upsertPrComment, type CompareExtras, type ComparedRun, type JobPart, type MarkdownOptions } from '@smokejumper/report';
import { ConfigError } from '@smokejumper/spec';
import { resolveChoice } from '../compare/choice';
import { buildCompareExtras, scanFor } from '../compare/extras';
import { errorText } from '../error-text';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { loadProjectConfig, type ProjectConfig } from '../project-config';
import { postedSpecsDir } from '../specs-folder';
import type { RunPlace } from './report-previous';
import type { GlobalOptions } from './shared';

export interface CommentOptions extends GlobalOptions {
  /** the report.json of a run, or of the two runs of one job */
  report?: string | string[];
  /** the part of a job with both that wrote no report */
  missing?: string;
  repo?: string;
  pr?: string;
  /** Test seam: the fetch the GitHub API calls use (default: the global fetch). */
  fetch?: typeof fetch;
  /** Test seam: what compares the run in a folder with the runs beside it (default: `compareBeside`). */
  compare?: typeof compareBeside;
}

// The same rule upsertPrComment applies; checked here first so the error names the input.
const REPO = /^[\w.-]+\/[\w.-]+$/;
const isRepo = (repo: string): boolean => REPO.test(repo) && !repo.split('/').some((part) => part === '.' || part === '..');

const HINTS: Partial<Record<number, string>> = {
  401: 'GitHub rejected the token; check GITHUB_TOKEN',
  403: 'the token needs the pull-requests: write permission; on a pull request from a fork it is read-only',
  404: 'check --repo and --pr; GitHub also answers 404 when the token cannot see the repository',
};

const OUTSIDE = 'the path is outside the report directory';
const NOT_A_FILE = 'the path is not a regular file';

const errno = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code;

/** `<GITHUB_SERVER_URL>/<GITHUB_REPOSITORY>/actions/runs/<GITHUB_RUN_ID>`, when all three are set and well formed. */
function runUrlFrom(env: Io['env']): string | undefined {
  const server = env.GITHUB_SERVER_URL;
  const repo = env.GITHUB_REPOSITORY;
  const id = env.GITHUB_RUN_ID;
  if (!server || !repo || !id || !/^\d+$/.test(id) || !isRepo(repo)) return undefined;
  try {
    const url = new URL(`${server.replace(/\/+$/, '')}/${repo}/actions/runs/${id}`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** A draft spec is a few KB; anything larger is not one, and is not read whole into memory. */
const MAX_DRAFT_BYTES = 262_144;

/** Where `file` lies against `root`: the directory itself, below it, or elsewhere. */
function placeOf(root: string, file: string): 'root' | 'inside' | 'outside' {
  const rel = relative(root, file);
  if (rel === '') return 'root';
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? 'outside' : 'inside';
}

/**
 * The text of each draft spec the report lists, by its `drafts[].file`, read from the report's
 * directory. The report is untrusted input, so a path that leaves that directory (`..`, an absolute
 * path, or a symlink that points out of it) is never read. A draft that cannot be read is skipped
 * with a warning: the comment still names the new route, only without the draft's text.
 */
async function readDraftTexts(report: Report, reportDir: string, io: Io): Promise<Record<string, string>> {
  const texts: Record<string, string> = {};
  const skip = (route: string, file: string, why: string): void => io.err(`warning: skipped the draft for ${errorText(route)} (${errorText(file)}): ${errorText(why)}\n`);
  for (const draft of report.drafts ?? []) {
    const target = resolve(reportDir, draft.file);
    const lexical = placeOf(reportDir, target);
    if (lexical !== 'inside') {
      skip(draft.route, draft.file, lexical === 'root' ? NOT_A_FILE : OUTSIDE);
      continue;
    }
    try {
      const real = await realpath(target);
      const place = placeOf(await realpath(reportDir), real);
      if (place !== 'inside') {
        skip(draft.route, draft.file, place === 'root' ? NOT_A_FILE : OUTSIDE);
        continue;
      }
      const info = await stat(real);
      if (!info.isFile()) {
        skip(draft.route, draft.file, NOT_A_FILE);
        continue;
      }
      if (info.size > MAX_DRAFT_BYTES) {
        skip(draft.route, draft.file, `the file is larger than ${MAX_DRAFT_BYTES} bytes`);
        continue;
      }
      texts[draft.file] = await readFile(real, 'utf8');
    } catch (e) {
      skip(draft.route, draft.file, `cannot read it: ${errno(e) ?? (e as Error).message}`);
    }
  }
  return texts;
}

type Fail = (message: string, hint?: string) => number;

/** The report in `file`, checked against the schema and redacted; an exit code when it cannot be read or is not a report. */
async function readReportFile(file: string, fail: Fail): Promise<Report | number> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    return fail(`cannot read ${file}: ${errno(e) ?? (e as Error).message}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (e) {
    return fail(`${file} is not JSON: ${(e as Error).message}`);
  }
  const parsed = ReportSchema.safeParse(data);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined || issue.path.length === 0 ? '(top level)' : issue.path.map(String).join('.');
    return fail(`${file} is not a smokejumper report (schemaVersion 1): ${where}: ${issue?.message ?? 'invalid'}`);
  }
  // the comment may be posted to a public pull request, and a report.json can be hand edited or older than a secret shape: what is rendered is redacted (m8, D373)
  return redactDeep(parsed.data as Report);
}

/**
 * The place of a run folder, from the folders alone: `<runsDir>/<id>`, or `<runsDir>/<name>/<id>` for a named run. The runs
 * directory is the one that holds `latest.txt`; the folder of a name holds one too, so the outer one decides.
 */
async function placeFromFolders(runDir: string): Promise<RunPlace> {
  const parent = dirname(runDir);
  const outer = dirname(parent);
  const named = await lstat(join(outer, 'latest.txt')).then((s) => s.isFile(), () => false);
  return { runsDir: named ? outer : parent, id: basename(runDir), name: named ? basename(parent) : null };
}

/**
 * The run in `runDir` compared with the earlier runs beside it, as the page of the report does it, without the request logs (what
 * was checked does not need them). The runs directory comes from the folders, not from the config: a run folder can be a download
 * from another project, and the config that stands here says nothing about it. `beside` is the other run of the same job, which is no earlier run.
 */
export async function compareBeside(report: Report, runDir: string, beside?: string): Promise<CompareExtras> {
  const place = { ...(await placeFromFolders(runDir)), ...(beside === undefined ? {} : { beside }) };
  const scan = await scanFor(place, report);
  const chosen = await resolveChoice({ runsDir: place.runsDir, runDir, now: { runId: report.run.id }, scan, warn: () => undefined });
  return buildCompareExtras({ report, place, stats: null, scan, chosen });
}

/**
 * The comparison the page of this report opens on, redacted, for the summary to say what the run checked less (D419). Only for the
 * `report.json` of a folder named like a run; undefined for any other file and for whatever cannot be read, so that the comment is
 * posted either way and nothing is printed about it.
 */
async function comparisonOf(report: Report, file: string, beside: string | undefined, options: CommentOptions): Promise<ComparedRun | undefined> {
  const runDir = dirname(file);
  if (basename(file) !== 'report.json' || !RUN_ID_PATTERN.test(basename(runDir))) return undefined;
  try {
    const chosen = chosenRun(await (options.compare ?? compareBeside)(report, runDir, beside));
    return chosen === undefined ? undefined : redactDeep(chosen);
  } catch {
    return undefined;
  }
}

type DraftOptions = { draftTexts: Record<string, string>; specsDir?: string | null };

/** The draft texts of the report and the specs folder, which the adopt line names; none when the report lists no draft. An exit code for a config that cannot be read. */
async function draftOptionsFor(report: Report, file: string, options: CommentOptions, io: Io, fail: Fail): Promise<DraftOptions | undefined | number> {
  // Drafts are the only reason to read the config here: the adopt line names its specs folder.
  if ((report.drafts ?? []).length === 0) return undefined;
  let config: ProjectConfig['config'];
  try {
    ({ config } = await loadProjectConfig(io, options));
  } catch (e) {
    if (e instanceof ConfigError) return fail(e.message);
    throw e;
  }
  return { draftTexts: await readDraftTexts(report, dirname(file), io), ...(config === null ? {} : { specsDir: postedSpecsDir({ config, env: io.env }) }) };
}

/** The last commit of the pull request when the run was made on GitHub's own merge of it, a commit nobody finds in the history. */
function pullCommitOf(report: Report, env: Io['env']): string | undefined {
  const commit = report.run.git?.commit;
  if (commit === undefined || commit !== env.GITHUB_SHA) return undefined;
  try {
    const head = readPullRequestContext(env)?.head;
    return head === commit ? undefined : head;
  } catch {
    return undefined; // `targetOf` tells of an event file that cannot be read
  }
}

/** The repository and the pull request number: the flags, else GITHUB_REPOSITORY and the event; an exit code when either is missing or wrong. */
function targetOf(options: CommentOptions, io: Io, fail: Fail): { repo: string; issueNumber: number } | number {
  let repo = options.repo;
  let repoFrom = '--repo';
  let issueNumber = options.pr === undefined ? undefined : Number(options.pr);
  if (issueNumber === undefined) {
    let context: ReturnType<typeof readPullRequestContext>;
    try {
      context = readPullRequestContext(io.env);
    } catch (e) {
      return fail((e as Error).message);
    }
    if (context !== null) issueNumber = context.issueNumber;
  }
  if (repo === undefined && io.env.GITHUB_REPOSITORY) {
    repo = io.env.GITHUB_REPOSITORY;
    repoFrom = 'GITHUB_REPOSITORY';
  }
  if (repo === undefined) return fail('no repository: pass --repo <owner/name> or set GITHUB_REPOSITORY');
  if (!isRepo(repo)) return fail(`${repoFrom} must be owner/name (got "${repo}")`);
  if (issueNumber === undefined) return fail('no pull request number: pass --pr <n>, or run on a pull_request event (GITHUB_EVENT_PATH)');
  return { repo, issueNumber };
}

/** The report in `path` with what its text needs beside it; an exit code when it cannot be read. `other` is the report of the other run of the job. */
async function readForComment(path: string, other: string | undefined, options: CommentOptions, io: Io, fail: Fail): Promise<{ report: Report; opts: MarkdownOptions } | number> {
  const file = resolve(io.cwd, options.cwd ?? '.', path);
  const report = await readReportFile(file, fail);
  if (typeof report === 'number') return report;
  const runUrl = runUrlFrom(io.env);
  const draftOptions = await draftOptionsFor(report, file, options, io, fail);
  if (typeof draftOptions === 'number') return draftOptions;
  const comparison = await comparisonOf(report, file, other === undefined ? undefined : basename(dirname(resolve(io.cwd, options.cwd ?? '.', other))), options);
  const pullCommit = pullCommitOf(report, io.env);
  return { report, opts: { ...(pullCommit === undefined ? {} : { pullCommit }), ...(runUrl === undefined ? {} : { runUrl }), ...draftOptions, ...(comparison === undefined ? {} : { comparison }) } };
}

/** The text of the comment: of one run, or of the specs and the crawl of a job. */
async function bodyOf(paths: readonly string[], options: CommentOptions, io: Io, fail: Fail): Promise<string | number> {
  const runs: Array<{ report: Report; opts: MarkdownOptions }> = [];
  for (const [i, path] of paths.entries()) {
    const run = await readForComment(path, paths[1 - i], options, io, fail);
    if (typeof run === 'number') return run;
    runs.push(run);
  }
  const [first] = runs;
  const missing = options.missing as JobPart | undefined;
  if (missing !== undefined && first !== undefined && partOfReport(first.report) === missing) return fail(`--missing says ${missing}, and ${paths[0]} is a run of the ${missing}`);
  if (missing !== undefined) return renderTwoRuns(runs, missing);
  return runs.length === 1 && first !== undefined ? renderMarkdown(first.report, first.opts) : renderTwoRuns(runs);
}

/**
 * `smokejumper comment --report <report.json> [--repo <owner/name>] [--pr <n>]`: renders the
 * report as the PR Markdown (linking the Actions run when GITHUB_SERVER_URL, GITHUB_REPOSITORY
 * and GITHUB_RUN_ID are set) and creates or updates the one smokejumper comment on the pull
 * request. The repository and number come from the flags, else from GITHUB_REPOSITORY and the
 * GITHUB_EVENT_PATH event; the token from GITHUB_TOKEN, the API from GITHUB_API_URL when set.
 * With `--report` twice, the specs and the crawl of one job share the comment. Prints `created|updated comment <id>`. Exit 0, or 2 on bad input or a GitHub error.
 */
export async function runComment(options: CommentOptions, io: Io): Promise<number> {
  // a message quotes the config, the report or GitHub's answer: one plain line with no credential (D424)
  const fail: Fail = (message, hint) => {
    io.err(`error: ${errorText(message)}\n`);
    if (hint !== undefined) io.err(`hint: ${errorText(hint)}\n`);
    return 2;
  };
  const paths = [options.report ?? []].flat();
  if (paths.length === 0 || paths.includes('')) return fail('missing --report <report.json>');
  if (paths.length > 2) return fail('--report can be given twice at most (the specs and the crawl of one job)');
  if (options.missing !== undefined && !Object.hasOwn(PART_HEADING, options.missing)) return fail(`--missing must be one of ${Object.keys(PART_HEADING).join(', ')} (got "${options.missing}")`);
  if (options.missing !== undefined && paths.length > 1) return fail('--missing goes with one --report: the part that is not missing');
  if (options.pr !== undefined && !/^[1-9]\d*$/.test(options.pr)) return fail(`--pr must be a positive integer (got "${options.pr}")`);
  if (options.repo !== undefined && !isRepo(options.repo)) return fail(`--repo must be owner/name (got "${options.repo}")`);

  const body = await bodyOf(paths, options, io, fail);
  if (typeof body === 'number') return body;

  const target = targetOf(options, io, fail);
  if (typeof target === 'number') return target;
  const token = io.env.GITHUB_TOKEN;
  if (!token) return fail('GITHUB_TOKEN is not set; the comment needs a token with the pull-requests: write permission');

  try {
    const result = await upsertPrComment({
      token,
      repo: target.repo,
      issueNumber: target.issueNumber,
      body,
      ...(io.env.GITHUB_API_URL ? { apiUrl: io.env.GITHUB_API_URL } : {}),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
    setOutcome(io, 'comment', { action: result.action });
    io.out(`${result.action} comment ${result.id}\n`);
    return 0;
  } catch (e) {
    if (e instanceof GitHubError) return fail(e.message, HINTS[e.status]);
    return fail((e as Error).message);
  }
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('comment')
    .description('create or update the smokejumper comment on a pull request from a report.json (token from GITHUB_TOKEN)')
    .requiredOption('--report <file>', 'the report.json of a run (give it twice for the specs and the crawl of one job)', (file: string, before: string[] = []) => [...before, file])
    .option('--missing <specs|crawl>', 'the part of a job with both that wrote no report: the comment says so')
    .option('--repo <owner/name>', 'repository (default: GITHUB_REPOSITORY)')
    .option('--pr <n>', 'pull request number (default: the GITHUB_EVENT_PATH event)')
    .action(async (_opts: CommentOptions, cmd: Command) => {
      setCode(await runComment(cmd.optsWithGlobals<CommentOptions>(), io));
    });
}
