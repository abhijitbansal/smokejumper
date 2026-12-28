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
/** Statuses that mean "try again shortly": rate limited, or a gateway or the service unavailable. */
const RETRY_STATUSES = new Set([429, 502, 503, 504]);
const MAX_RETRIES = 2;
const RETRY_BASE_MS = 1000;
const RETRY_AFTER_MAX_MS = 30_000;
/** Who wrote the comments of the Actions `GITHUB_TOKEN`; that token may not call `GET /user`. */
const ACTIONS_BOT_LOGIN = 'github-actions[bot]';
const LOOPBACK_HOST_RE = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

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
  /** Markdown. The marker is put at its start when missing there; the body is capped at 65,000 characters. */
  body: string;
  /** Default `https://api.github.com`; GitHub Enterprise Server is `https://<host>/api/v3`. Must be https:, or http: on a loopback host. */
  apiUrl?: string;
  fetch?: typeof fetch;
  /** Test seam: the pause before a retry (default: a timer). */
  sleep?: (ms: number) => Promise<void>;
}

type Method = 'GET' | 'POST' | 'PATCH';
interface ApiResult {
  status: number;
  value: unknown;
  snippet: string;
}

/**
 * Creates or updates the one smokejumper comment on a pull request: pages through the
 * issue comments, PATCHes the first one that starts with `COMMENT_MARKER` and was written
 * by the token's own login, else POSTs. A comment that merely quotes the marker, or that
 * someone else wrote, is never edited.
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
  const apiUrl = opts.apiUrl ?? DEFAULT_API_URL;
  assertSafeApiUrl(apiUrl);

  const request = createRequester(
    token,
    apiUrl,
    opts.fetch ?? ((input, init) => fetch(input, init)),
    opts.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
  );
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

/** The token travels in every request: refuse a URL that would send it in the clear. */
function assertSafeApiUrl(apiUrl: string): void {
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    throw new Error('upsertPrComment: apiUrl must be an https: URL (http: only for localhost, 127.x.x.x or [::1]); the value is not a URL');
  }
  if (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOST_RE.test(url.hostname))) return;
  // protocol and host only: the rest of the URL may carry credentials
  throw new Error(
    `upsertPrComment: apiUrl must be an https: URL (http: only for localhost, 127.x.x.x or [::1]), got ${url.protocol}//${url.host}`,
  );
}

/** The login that wrote this token's comments: `GET /user` for a personal token, else the Actions bot. */
async function ownLogin(request: Requester): Promise<string> {
  try {
    const login = ((await request('GET', '/user')).value as { login?: unknown } | null)?.login;
    if (typeof login === 'string' && login !== '') return login;
  } catch (e) {
    // Only a 403 is an installation token (refused by GET /user): its comments are the Actions bot's. Any other failure
    // (401, 404, 429, a 5xx left after the retries) says nothing about whose token this is: falling back would miss the
    // user's own comment and post a duplicate.
    if (!(e instanceof GitHubError && e.status === 403)) throw e;
  }
  return ACTIONS_BOT_LOGIN;
}

async function findMarkerComment(request: Requester, repo: string, issueNumber: number): Promise<number | null> {
  let login: string | undefined;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const path = `/repos/${repo}/issues/${issueNumber}/comments?per_page=${PER_PAGE}&page=${page}`;
    const res = await request('GET', path);
    if (!Array.isArray(res.value)) {
      throw new GitHubError(
        { status: res.status, method: 'GET', path, body: res.snippet },
        `GitHub API GET ${path} answered ${res.status} with a body that is not a JSON array: ${res.snippet}`,
      );
    }
    for (const comment of res.value as Array<{ id?: unknown; body?: unknown; user?: { login?: unknown } | null } | null>) {
      if (typeof comment?.id !== 'number' || typeof comment.body !== 'string' || !comment.body.startsWith(COMMENT_MARKER)) continue;
      const author = comment.user?.login;
      if (typeof author !== 'string') continue;
      login ??= await ownLogin(request);
      if (author.toLowerCase() === login.toLowerCase()) return comment.id;
    }
    if (res.value.length < PER_PAGE) break;
  }
  return null;
}

/** The pause before retry number `attempt` (0 for the first): `Retry-After` seconds when sent, capped; else 1 s, then 2 s. */
function retryDelayMs(res: Response, attempt: number): number {
  const seconds = Number(res.headers.get('retry-after') ?? '');
  const sent = res.headers.get('retry-after') !== null && Number.isFinite(seconds) && seconds >= 0;
  return sent ? Math.min(seconds * 1000, RETRY_AFTER_MAX_MS) : RETRY_BASE_MS * 2 ** attempt;
}

function createRequester(token: string, apiUrl: string, fetchImpl: typeof fetch, sleep: (ms: number) => Promise<void>): Requester {
  const base = apiUrl.replace(/\/+$/, '');
  const redact = (text: string): string => text.split(token).join('[redacted]');

  async function exchange(method: Method, path: string, payload: unknown): Promise<{ res: Response; text: string }> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'smokejumper',
    };
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    try {
      const res = await fetchImpl(`${base}${path}`, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { res, text: await res.text() };
    } catch (e) {
      // No `cause`: the original error is dropped so nothing it carries can leak the token.
      const err = e as { message?: unknown; cause?: { code?: unknown } };
      const code = typeof err.cause?.code === 'string' ? ` (${err.cause.code})` : '';
      throw new Error(redact(`GitHub API ${method} ${path} failed: ${String(err.message ?? e)}${code}`));
    }
  }

  return async (method, path, payload) => {
    let attempt = 0;
    let answer = await exchange(method, path, payload);
    while (RETRY_STATUSES.has(answer.res.status) && attempt < MAX_RETRIES) {
      await sleep(retryDelayMs(answer.res, attempt));
      attempt++;
      answer = await exchange(method, path, payload);
    }
    const { res, text } = answer;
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

/**
 * Puts the marker at the start (the only place the next run looks for it) and caps the
 * body at 65,000 characters, cut at a line boundary. The cut never reaches the marker.
 */
function prepareBody(body: string): string {
  const text = body.startsWith(COMMENT_MARKER) ? body : `${COMMENT_MARKER}\n${body}`;
  if (text.length <= MAX_BODY_CHARS) return text;
  const room = MAX_BODY_CHARS - TRUNCATED_NOTE.length;
  const lineEnd = text.lastIndexOf('\n', room);
  return `${text.slice(0, lineEnd > 0 ? lineEnd : room)}${TRUNCATED_NOTE}`;
}

/**
 * The repository and pull request of a GitHub Actions run: `GITHUB_REPOSITORY`, and
 * `pull_request.number` (or `issue.number`) from the event JSON at `GITHUB_EVENT_PATH`.
 * `head` is the last commit of the pull request, when the event names one. Null when either is absent; throws when the event file cannot be read or parsed.
 */
export function readPullRequestContext(env: NodeJS.ProcessEnv): { repo: string; issueNumber: number; head?: string } | null {
  const repo = env.GITHUB_REPOSITORY;
  const eventPath = env.GITHUB_EVENT_PATH;
  if (!repo || !eventPath) return null;
  let event: unknown;
  try {
    event = JSON.parse(readFileSync(eventPath, 'utf8'));
  } catch (e) {
    throw new Error(`cannot read the GitHub event file ${eventPath} (GITHUB_EVENT_PATH): ${(e as Error).message}`);
  }
  const ev = event as { pull_request?: { number?: unknown; head?: { sha?: unknown } | null } | null; issue?: { number?: unknown } | null } | null;
  const n = ev?.pull_request?.number ?? ev?.issue?.number;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) return null;
  const head = ev?.pull_request?.head?.sha;
  return { repo, issueNumber: n, ...(typeof head === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) ? { head } : {}) };
}
