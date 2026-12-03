import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Command } from 'commander';
import { ReportSchema, type Report } from '@smokejumper/core';
import { GitHubError, readPullRequestContext, upsertPrComment } from '@smokejumper/report';
// MERGE: switch to `import { renderMarkdown } from '@smokejumper/report'` once its index exports it.
import { renderMarkdown } from '../../../report/src/markdown';
import type { Io } from '../io';
import type { GlobalOptions } from './shared';

export interface CommentOptions extends GlobalOptions {
  report?: string;
  repo?: string;
  pr?: string;
  /** Test seam: the fetch the GitHub API calls use (default: the global fetch). */
  fetch?: typeof fetch;
}

// The same rule upsertPrComment applies; checked here first so the error names the input.
const REPO = /^[\w.-]+\/[\w.-]+$/;
const isRepo = (repo: string): boolean => REPO.test(repo) && !repo.split('/').some((part) => part === '.' || part === '..');

const HINTS: Partial<Record<number, string>> = {
  401: 'GitHub rejected the token; check GITHUB_TOKEN',
  403: 'the token needs the pull-requests: write permission; on a pull request from a fork it is read-only',
  404: 'check --repo and --pr; GitHub also answers 404 when the token cannot see the repository',
};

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

/**
 * `smokejumper comment --report <report.json> [--repo <owner/name>] [--pr <n>]`: renders the
 * report as the PR Markdown (linking the Actions run when GITHUB_SERVER_URL, GITHUB_REPOSITORY
 * and GITHUB_RUN_ID are set) and creates or updates the one smokejumper comment on the pull
 * request. The repository and number come from the flags, else from GITHUB_REPOSITORY and the
 * GITHUB_EVENT_PATH event; the token from GITHUB_TOKEN, the API from GITHUB_API_URL when set.
 * Prints `created|updated comment <id>`. Exit 0, or 2 on bad input or a GitHub error.
 */
export async function runComment(options: CommentOptions, io: Io): Promise<number> {
  const fail = (message: string, hint?: string): number => {
    io.err(`error: ${message}\n`);
    if (hint !== undefined) io.err(`hint: ${hint}\n`);
    return 2;
  };
  if (options.report === undefined || options.report === '') return fail('missing --report <report.json>');
  if (options.pr !== undefined && !/^[1-9]\d*$/.test(options.pr)) return fail(`--pr must be a positive integer (got "${options.pr}")`);
  if (options.repo !== undefined && !isRepo(options.repo)) return fail(`--repo must be owner/name (got "${options.repo}")`);

  const file = resolve(io.cwd, options.cwd ?? '.', options.report);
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
  const report = parsed.data as Report;
  const runUrl = runUrlFrom(io.env);
  const body = renderMarkdown(report, runUrl === undefined ? {} : { runUrl });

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

  const token = io.env.GITHUB_TOKEN;
  if (!token) return fail('GITHUB_TOKEN is not set; the comment needs a token with the pull-requests: write permission');

  try {
    const result = await upsertPrComment({
      token,
      repo,
      issueNumber,
      body,
      ...(io.env.GITHUB_API_URL ? { apiUrl: io.env.GITHUB_API_URL } : {}),
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    });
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
    .requiredOption('--report <file>', 'the report.json of a run')
    .option('--repo <owner/name>', 'repository (default: GITHUB_REPOSITORY)')
    .option('--pr <n>', 'pull request number (default: the GITHUB_EVENT_PATH event)')
    .action(async (_opts: CommentOptions, cmd: Command) => {
      setCode(await runComment(cmd.optsWithGlobals<CommentOptions>(), io));
    });
}
