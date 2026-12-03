import { readFileSync } from 'node:fs';

/** First line of the smokejumper PR comment. `upsertPrComment` finds its own comment by it. */
export const COMMENT_MARKER = '<!-- smokejumper:report -->';

const DEFAULT_API_URL = 'https://api.github.com';
const PER_PAGE = 100;
/** 100 full pages (10,000 comments) end the scan, so a listing that never ends cannot loop forever. */
const MAX_PAGES = 100;
/** GitHub refuses comment bodies over 65,536 characters. */
const MAX_BODY_CHARS = 65_000;
const TRUNCATED_NOTE = '\n\n_(truncated)_';
const ERROR_BODY_CHARS = 300;
const REQUEST_TIMEOUT_MS = 30_000;
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

/** A GitHub API call that answered with a non-2xx status, or with a body of the wrong shape. */
export class GitHubError extends Error {
  readonly status: number;
  readonly method: string;
  /** Path and query below the API URL, for example `/repos/o/r/issues/7/comments?per_page=100&page=1`. */
  readonly path: string;
  /** The first 300 characters of the response body, token redacted. */
  readonly body: string;

  constructor(info: { status: number; method: string; path: string; body: string }, message?: string) {
    super(message ?? `GitHub API ${info.method} ${info.path} answered ${info.status}: ${info.body}`);
    this.name = 'GitHubError';
    this.status = info.status;
    this.method = info.method;
    this.path = info.path;
    this.body = info.body;
  }
}

export interface UpsertPrCommentOptions {
  token: string;
  /** `owner/name`. */
  repo: string;
  /** The pull request number (pull requests are issues to this API). */
  issueNumber: number;
  /** Markdown. The marker is prepended when missing; the body is capped at 65,000 characters. */
  body: string;
  /** Default `https://api.github.com`; GitHub Enterprise Server is `https://<host>/api/v3`. */
  apiUrl?: string;
  fetch?: typeof fetch;
}

type Method = 'GET' | 'POST' | 'PATCH';
interface ApiResult {
  status: number;
  value: unknown;
  snippet: string;
}

/**
 * Creates or updates the one smokejumper comment on a pull request: pages through the
 * issue comments, PATCHes the first one whose body contains `COMMENT_MARKER`, else POSTs.
 */
export async function upsertPrComment(opts: UpsertPrCommentOptions): Promise<{ action: 'created' | 'updated'; id: number }> {
  const { repo, issueNumber, token } = opts;
  if (!REPO_RE.test(repo) || repo.split('/').some((part) => part === '.' || part === '..')) {
    throw new Error(`upsertPrComment: repo must be "owner/name", got ${JSON.stringify(repo)}`);
  }
  if (!Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
    throw new Error(`upsertPrComment: issueNumber must be a positive integer, got ${String(issueNumber)}`);
  }
  if (token === '') throw new Error('upsertPrComment: token is empty (set GITHUB_TOKEN)');

  const request = createRequester(token, opts.apiUrl ?? DEFAULT_API_URL, opts.fetch ?? ((input, init) => fetch(input, init)));
  const body = prepareBody(opts.body);

  const existing = await findMarkerComment(request, repo, issueNumber);
  if (existing !== null) {
    await request('PATCH', `/repos/${repo}/issues/comments/${existing}`, { body });
    return { action: 'updated', id: existing };
  }
  const path = `/repos/${repo}/issues/${issueNumber}/comments`;
  const created = await request('POST', path, { body });
  const id = (created.value as { id?: unknown } | null)?.id;
  if (typeof id !== 'number') {
    throw new GitHubError(
      { status: created.status, method: 'POST', path, body: created.snippet },
      `GitHub API POST ${path} answered ${created.status} without a numeric comment id: ${created.snippet}`,
    );
  }
  return { action: 'created', id };
}

type Requester = (method: Method, path: string, payload?: unknown) => Promise<ApiResult>;

async function findMarkerComment(request: Requester, repo: string, issueNumber: number): Promise<number | null> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const path = `/repos/${repo}/issues/${issueNumber}/comments?per_page=${PER_PAGE}&page=${page}`;
    const res = await request('GET', path);
    if (!Array.isArray(res.value)) {
      throw new GitHubError(
        { status: res.status, method: 'GET', path, body: res.snippet },
        `GitHub API GET ${path} answered ${res.status} with a body that is not a JSON array: ${res.snippet}`,
      );
    }
    for (const comment of res.value as Array<{ id?: unknown; body?: unknown } | null>) {
      if (typeof comment?.id === 'number' && typeof comment.body === 'string' && comment.body.includes(COMMENT_MARKER)) {
        return comment.id;
      }
    }
    if (res.value.length < PER_PAGE) break;
  }
  return null;
}

function createRequester(token: string, apiUrl: string, fetchImpl: typeof fetch): Requester {
  const base = apiUrl.replace(/\/+$/, '');
  const redact = (text: string): string => text.split(token).join('[redacted]');
  return async (method, path, payload) => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'smokejumper',
    };
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    let text: string;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      text = await res.text();
    } catch (e) {
      // No `cause`: the original error is dropped so nothing it carries can leak the token.
      const err = e as { message?: unknown; cause?: { code?: unknown } };
      const code = typeof err.cause?.code === 'string' ? ` (${err.cause.code})` : '';
      throw new Error(redact(`GitHub API ${method} ${path} failed: ${String(err.message ?? e)}${code}`));
    }
    const snippet = redact(text).slice(0, ERROR_BODY_CHARS);
    if (!res.ok) throw new GitHubError({ status: res.status, method, path, body: snippet });
    let value: unknown;
    try {
      value = text === '' ? null : JSON.parse(text);
    } catch {
      value = undefined;
    }
    return { status: res.status, value, snippet };
  };
}

/** Adds the marker when missing and caps the body at 65,000 characters, cut at a line boundary. */
function prepareBody(body: string): string {
  const text = body.includes(COMMENT_MARKER) ? body : `${COMMENT_MARKER}\n${body}`;
  if (text.length <= MAX_BODY_CHARS) return text;
  const room = MAX_BODY_CHARS - TRUNCATED_NOTE.length;
  const lineEnd = text.lastIndexOf('\n', room);
  const kept = text.slice(0, lineEnd > 0 ? lineEnd : room);
  // A marker that sat past the cut is gone: put one back on top (the second pass always keeps it).
  return kept.includes(COMMENT_MARKER) ? `${kept}${TRUNCATED_NOTE}` : prepareBody(`${COMMENT_MARKER}\n${kept}`);
}

/**
 * The repository and pull request of a GitHub Actions run: `GITHUB_REPOSITORY`, and
 * `pull_request.number` (or `issue.number`) from the event JSON at `GITHUB_EVENT_PATH`.
 * Null when either is absent; throws when the event file cannot be read or parsed.
 */
export function readPullRequestContext(env: NodeJS.ProcessEnv): { repo: string; issueNumber: number } | null {
  const repo = env.GITHUB_REPOSITORY;
  const eventPath = env.GITHUB_EVENT_PATH;
  if (!repo || !eventPath) return null;
  let event: unknown;
  try {
    event = JSON.parse(readFileSync(eventPath, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read the GitHub event file ${eventPath} (GITHUB_EVENT_PATH): ${(e as Error).message}`);
  }
  const ev = event as { pull_request?: { number?: unknown } | null; issue?: { number?: unknown } | null } | null;
  const n = ev?.pull_request?.number ?? ev?.issue?.number;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? { repo, issueNumber: n } : null;
}
