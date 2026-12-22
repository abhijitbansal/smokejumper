import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COMMENT_MARKER, GitHubError, readPullRequestContext, upsertPrComment } from '../src/github';

const TOKEN = 'ghs_fakeTokenValue123456';
const REPO = 'octo/shop';

interface Comment {
  id: number;
  body: string;
  user?: { login: string };
}
/** The author of every comment the action's GITHUB_TOKEN writes. */
const BOT = { login: 'github-actions[bot]' };
interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: { body?: string } | undefined;
}

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

interface FakeGitHubOptions {
  comments?: Comment[];
  base?: string;
  login?: string;
  /** `GET /user` answers this status instead of 403 (or 200 with `login`). */
  userStatus?: number;
  fail?: { method: string; status: number; body: string };
  transient?: { method: string; statuses: number[]; headers?: Record<string, string> };
}

/** The comments the fake holds and the id the next one gets. */
interface CommentStore {
  comments: Comment[];
  nextId: number;
}

/** The routes of the comments API under `base`: `GET /user`, then the list, create and update of issue comments. */
function serveComments(store: CommentStore, opts: FakeGitHubOptions, base: string, method: string, url: URL, body: { body?: string } | undefined): Response {
  if (!url.pathname.startsWith(`${base}/`)) return json(404, { message: 'Not Found' });
  const path = url.pathname.slice(base.length);
  if (path === '/user' && method === 'GET') {
    if (opts.userStatus !== undefined) return json(opts.userStatus, { message: 'user lookup failed' });
    return opts.login === undefined ? json(403, { message: 'Resource not accessible by integration' }) : json(200, { login: opts.login });
  }
  const list = /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.exec(path);
  const one = /^\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(path);
  if (list && method === 'GET') {
    const perPage = Number(url.searchParams.get('per_page') ?? '30');
    const page = Number(url.searchParams.get('page') ?? '1');
    return json(200, store.comments.slice((page - 1) * perPage, page * perPage));
  }
  if (list && method === 'POST') {
    const created = { id: store.nextId++, body: body?.body ?? '', user: { login: opts.login ?? BOT.login } };
    store.comments.push(created);
    return json(201, created);
  }
  if (one && method === 'PATCH') {
    const target = store.comments.find((c) => c.id === Number(one[1]));
    if (!target) return json(404, { message: 'Not Found' });
    target.body = body?.body ?? '';
    return json(200, target);
  }
  return json(404, { message: 'Not Found' });
}

/**
 * A stateful stand-in for the GitHub issue comments API. It serves the routes
 * upsertPrComment uses under `base` (the apiUrl path, '' for api.github.com) and
 * records every call. `GET /user` answers 403 like an Actions installation token
 * does, unless `login` names the user a personal access token belongs to; comments
 * it creates are authored by `login` or else by `github-actions[bot]`.
 * `transient` answers the first matching calls with the given statuses, in order.
 */
function fakeGitHub(opts: FakeGitHubOptions = {}) {
  const store: CommentStore = { comments: (opts.comments ?? []).map((c) => ({ ...c })), nextId: 9000 };
  const calls: Call[] = [];
  const base = opts.base ?? '';
  const transient = opts.transient === undefined ? undefined : { ...opts.transient, statuses: [...opts.transient.statuses] };
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { body?: string }) : undefined;
    calls.push({ method, url, headers: new Headers(init?.headers), body });
    if (opts.fail && opts.fail.method === method) return new Response(opts.fail.body, { status: opts.fail.status });
    if (transient && transient.method === method && transient.statuses.length > 0) {
      return new Response('try later', { status: transient.statuses.shift() as number, headers: transient.headers ?? {} });
    }
    return serveComments(store, opts, base, method, url, body);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls, comments: store.comments };
}

function plain(n: number, from = 1): Comment[] {
  return Array.from({ length: n }, (_, i) => ({ id: from + i, body: `comment ${from + i}` }));
}

function requests(calls: Call[]): string[] {
  return calls.map((c) => `${c.method} ${c.url.pathname}${c.url.search}`);
}

const report = (headline: string) => `${COMMENT_MARKER}\n## smokejumper ${headline}\n`;

describe('upsertPrComment', () => {
  it('exports the marker the PR Markdown starts with', () => {
    expect(COMMENT_MARKER).toBe('<!-- smokejumper:report -->');
  });

  it('creates a comment when no comment carries the marker', async () => {
    const gh = fakeGitHub({ comments: [{ id: 1, body: 'LGTM' }, { id: 2, body: 'ship it' }] });
    const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('PASS'), fetch: gh.fetch });
    expect(result).toEqual({ action: 'created', id: 9000 });
    expect(requests(gh.calls)).toEqual([
      'GET /repos/octo/shop/issues/7/comments?per_page=100&page=1',
      'POST /repos/octo/shop/issues/7/comments',
    ]);
    expect(gh.calls[1]?.body).toEqual({ body: report('PASS') });
    expect(gh.comments.map((c) => c.id)).toEqual([1, 2, 9000]);
  });

  it('updates the marker comment found on page 2, after reading page 1', async () => {
    const comments = [...plain(100), { id: 555, body: report('FAIL'), user: BOT }, ...plain(3, 200)];
    const gh = fakeGitHub({ comments });
    const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('PASS'), fetch: gh.fetch });
    expect(result).toEqual({ action: 'updated', id: 555 });
    expect(requests(gh.calls)).toEqual([
      'GET /repos/octo/shop/issues/7/comments?per_page=100&page=1',
      'GET /repos/octo/shop/issues/7/comments?per_page=100&page=2',
      'GET /user',
      'PATCH /repos/octo/shop/issues/comments/555',
    ]);
    expect(gh.calls[3]?.body).toEqual({ body: report('PASS') });
    expect(gh.comments.find((c) => c.id === 555)?.body).toBe(report('PASS'));
    expect(gh.comments).toHaveLength(104);
  });

  it('leaves one marker comment after a create and an update in a row', async () => {
    const gh = fakeGitHub({ comments: plain(2) });
    const first = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('FAIL'), fetch: gh.fetch });
    const second = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('PASS'), fetch: gh.fetch });
    expect(first).toEqual({ action: 'created', id: 9000 });
    expect(second).toEqual({ action: 'updated', id: 9000 });
    const marked = gh.comments.filter((c) => c.body.includes(COMMENT_MARKER));
    expect(marked).toEqual([{ id: 9000, body: report('PASS'), user: BOT }]);
    expect(gh.comments).toHaveLength(3);
  });

  it('updates only the first of two marker comments', async () => {
    const gh = fakeGitHub({
      comments: [{ id: 1, body: 'hi' }, { id: 2, body: report('old'), user: BOT }, { id: 3, body: report('older'), user: BOT }],
    });
    const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
    expect(result).toEqual({ action: 'updated', id: 2 });
    expect(gh.comments.map((c) => c.body)).toEqual(['hi', report('new'), report('older')]);
  });

  describe('which comment is ours', () => {
    const human = { login: 'mallory' };

    it('skips a human comment that quotes the marker and updates the bot comment after it', async () => {
      const gh = fakeGitHub({
        comments: [
          { id: 1, body: `> ${COMMENT_MARKER}\n> ## smokejumper FAIL\nthis is wrong`, user: human },
          { id: 2, body: `note above\n${COMMENT_MARKER}`, user: human },
          { id: 3, body: report('old'), user: BOT },
        ],
      });
      const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
      expect(result).toEqual({ action: 'updated', id: 3 });
      expect(gh.comments.map((c) => c.body)).toEqual([
        `> ${COMMENT_MARKER}\n> ## smokejumper FAIL\nthis is wrong`,
        `note above\n${COMMENT_MARKER}`,
        report('new'),
      ]);
    });

    it('never edits a human comment that starts with the marker, and creates its own instead', async () => {
      const gh = fakeGitHub({ comments: [{ id: 1, body: report('pasted'), user: human }] });
      const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
      expect(result).toEqual({ action: 'created', id: 9000 });
      expect(gh.comments[0]).toEqual({ id: 1, body: report('pasted'), user: human });
      expect(requests(gh.calls).some((r) => r.startsWith('PATCH'))).toBe(false);
    });

    it('does not match a marker comment that carries no author', async () => {
      const gh = fakeGitHub({ comments: [{ id: 1, body: report('old') }] });
      const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
      expect(result).toEqual({ action: 'created', id: 9000 });
    });

    it('uses the login that GET /user names for a personal access token', async () => {
      const gh = fakeGitHub({
        login: 'octocat',
        comments: [{ id: 1, body: report('by the bot'), user: BOT }, { id: 2, body: report('mine'), user: { login: 'OctoCat' } }],
      });
      const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
      expect(result).toEqual({ action: 'updated', id: 2 });
      expect(requests(gh.calls)).toEqual([
        'GET /repos/octo/shop/issues/7/comments?per_page=100&page=1',
        'GET /user',
        'PATCH /repos/octo/shop/issues/comments/2',
      ]);
    });

    it('asks GET /user once however many comments carry the marker', async () => {
      const gh = fakeGitHub({
        comments: [{ id: 1, body: report('a'), user: human }, { id: 2, body: report('b'), user: human }, { id: 3, body: report('c'), user: BOT }],
      });
      await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
      expect(requests(gh.calls).filter((r) => r === 'GET /user')).toHaveLength(1);
    });

    // Only a 403 means "installation token": any other failure of GET /user must not turn into the bot's login, or a
    // personal token that hit one transient error would miss its own comment and post a second one.
    it.each([
      ['401, a rejected token', 401, 'GET /user'],
      ['404', 404, 'GET /user'],
      ['502 on every attempt, after the retries', 502, 'GET /user'],
    ])('rejects with a GitHubError and posts nothing when GET /user answers %s', async (_label, status) => {
      const gh = fakeGitHub({
        userStatus: status,
        comments: [{ id: 1, body: report('mine, by the user'), user: { login: 'octocat' } }, { id: 2, body: report('the bot'), user: BOT }],
      });
      const err = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch, sleep: async () => {} }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(GitHubError);
      expect(err).toMatchObject({ status, method: 'GET', path: '/user' });
      expect(requests(gh.calls).filter((r) => r.startsWith('POST') || r.startsWith('PATCH'))).toEqual([]);
      expect(gh.comments.map((c) => c.body)).toEqual([report('mine, by the user'), report('the bot')]);
    });

    it('still falls back to the Actions bot when GET /user answers 403, and updates its comment (control)', async () => {
      const gh = fakeGitHub({
        userStatus: 403,
        comments: [{ id: 1, body: report('mine, by the user'), user: { login: 'octocat' } }, { id: 2, body: report('the bot'), user: BOT }],
      });
      const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
      expect(result).toEqual({ action: 'updated', id: 2 });
      expect(gh.comments.map((c) => c.body)).toEqual([report('mine, by the user'), report('new')]);
    });
  });

  it('pages until a page returns fewer than 100 comments', async () => {
    const exact = fakeGitHub({ comments: plain(100) });
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('x'), fetch: exact.fetch });
    expect(requests(exact.calls).filter((r) => r.startsWith('GET'))).toEqual([
      'GET /repos/octo/shop/issues/7/comments?per_page=100&page=1',
      'GET /repos/octo/shop/issues/7/comments?per_page=100&page=2',
    ]);

    const short = fakeGitHub({ comments: plain(99) });
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('x'), fetch: short.fetch });
    expect(requests(short.calls).filter((r) => r.startsWith('GET'))).toHaveLength(1);

    const many = fakeGitHub({ comments: plain(250) });
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('x'), fetch: many.fetch });
    expect(requests(many.calls).filter((r) => r.startsWith('GET'))).toHaveLength(3);
  });

  it('stops paging after 100 full pages instead of looping forever', async () => {
    const calls: string[] = [];
    const endless = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if ((init?.method ?? 'GET') === 'GET') return json(200, plain(100));
      return json(201, { id: 42, body: 'x' });
    }) as typeof fetch;
    const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('x'), fetch: endless });
    expect(result).toEqual({ action: 'created', id: 42 });
    expect(calls.filter((c) => c.startsWith('GET'))).toHaveLength(100);
  });

  it('sends the GitHub headers on every call and a JSON body on writes', async () => {
    const gh = fakeGitHub({ comments: [{ id: 3, body: report('old'), user: BOT }] });
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
    expect(requests(gh.calls)).toEqual([
      'GET /repos/octo/shop/issues/7/comments?per_page=100&page=1',
      'GET /user',
      'PATCH /repos/octo/shop/issues/comments/3',
    ]);
    for (const call of gh.calls) {
      expect(call.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(call.headers.get('accept')).toBe('application/vnd.github+json');
      expect(call.headers.get('x-github-api-version')).toBe('2022-11-28');
      expect(call.headers.get('user-agent')).toBe('smokejumper');
    }
    expect(gh.calls[2]?.headers.get('content-type')).toBe('application/json');
  });

  it('defaults apiUrl to https://api.github.com', async () => {
    const gh = fakeGitHub();
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('x'), fetch: gh.fetch });
    expect(gh.calls.map((c) => c.url.origin)).toEqual(['https://api.github.com', 'https://api.github.com']);
  });

  it('honours an apiUrl with a path, such as GitHub Enterprise Server', async () => {
    const gh = fakeGitHub({ base: '/api/v3', comments: [{ id: 8, body: report('old'), user: BOT }] });
    const result = await upsertPrComment({
      token: TOKEN,
      repo: REPO,
      issueNumber: 7,
      body: report('new'),
      apiUrl: 'https://ghe.example.com/api/v3/',
      fetch: gh.fetch,
    });
    expect(result).toEqual({ action: 'updated', id: 8 });
    expect(gh.calls.map((c) => c.url.href)).toEqual([
      'https://ghe.example.com/api/v3/repos/octo/shop/issues/7/comments?per_page=100&page=1',
      'https://ghe.example.com/api/v3/user',
      'https://ghe.example.com/api/v3/repos/octo/shop/issues/comments/8',
    ]);
  });

  describe('apiUrl', () => {
    it.each([
      ['plain http on a public host', 'http://api.example.com'],
      ['http on a host that only starts like a loopback name', 'http://localhost.evil.example'],
      ['http on a host that only starts like a loopback address', 'http://127.0.0.1.evil.example'],
      ['another scheme', 'ftp://api.example.com'],
      ['a value that is not a URL', 'api.github.com'],
      ['an empty string', ''],
    ])('is refused before any request: %s', async (_name, apiUrl) => {
      const gh = fakeGitHub();
      await expect(
        upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: 'x', apiUrl, fetch: gh.fetch }),
      ).rejects.toThrow(/apiUrl must be an https: URL/);
      expect(gh.calls).toHaveLength(0);
    });

    it.each([
      ['localhost', 'http://localhost:8080/api/v3', 'localhost:8080'],
      ['127.0.0.1', 'http://127.0.0.1:4010', '127.0.0.1:4010'],
      ['[::1]', 'http://[::1]:4010', '[::1]:4010'],
      ['https', 'https://ghe.example.com/api/v3', 'ghe.example.com'],
    ])('is accepted for %s', async (_name, apiUrl, host) => {
      const gh = fakeGitHub({ base: new URL(apiUrl).pathname.replace(/\/$/, '') });
      await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: 'x', apiUrl, fetch: gh.fetch });
      expect(gh.calls.map((c) => c.url.host)).toEqual([host, host]);
    });

    it('the refusal names the scheme and host, never the token or a password in the URL', async () => {
      const gh = fakeGitHub();
      const err = (await upsertPrComment({
        token: TOKEN,
        repo: REPO,
        issueNumber: 7,
        body: 'x',
        apiUrl: `http://user:hunter2@api.example.com/${TOKEN}`,
        fetch: gh.fetch,
      }).catch((e: unknown) => e)) as Error;
      expect(err.message).toContain('http://api.example.com');
      expect(err.message).not.toContain(TOKEN);
      expect(err.message).not.toContain('hunter2');
    });
  });

  it('prepends the marker and a newline when the body lacks it', async () => {
    const gh = fakeGitHub({ comments: [{ id: 5, body: report('old'), user: BOT }] });
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: '## smokejumper PASS', fetch: gh.fetch });
    expect(gh.comments.find((c) => c.id === 5)?.body).toBe(`${COMMENT_MARKER}\n## smokejumper PASS`);
  });

  it('moves the marker to the start when a body only mentions it later, so the next run finds the comment', async () => {
    const gh = fakeGitHub();
    const body = `intro\n${COMMENT_MARKER}\nrest`;
    const first = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body, fetch: gh.fetch });
    expect(gh.comments[0]?.body).toBe(`${COMMENT_MARKER}\n${body}`);
    const second = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body, fetch: gh.fetch });
    expect(first).toEqual({ action: 'created', id: 9000 });
    expect(second).toEqual({ action: 'updated', id: 9000 });
    expect(gh.comments).toHaveLength(1);
  });

  it('keeps a body that already starts with the marker as it is', async () => {
    const gh = fakeGitHub();
    const body = `${COMMENT_MARKER}\nrest`;
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body, fetch: gh.fetch });
    expect(gh.comments[0]?.body).toBe(body);
  });

  describe('transient failures', () => {
    const sleeps: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      sleeps.push(ms);
    };
    const run = (gh: ReturnType<typeof fakeGitHub>) =>
      upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('x'), fetch: gh.fetch, sleep });
    beforeEach(() => {
      sleeps.length = 0;
    });

    it.each([429, 502, 503, 504])('retries a %i once and carries on', async (status) => {
      const gh = fakeGitHub({ transient: { method: 'GET', statuses: [status] } });
      const result = await run(gh);
      expect(result).toEqual({ action: 'created', id: 9000 });
      expect(requests(gh.calls)).toEqual([
        'GET /repos/octo/shop/issues/7/comments?per_page=100&page=1',
        'GET /repos/octo/shop/issues/7/comments?per_page=100&page=1',
        'POST /repos/octo/shop/issues/7/comments',
      ]);
      expect(sleeps).toEqual([1000]);
    });

    it('retries twice with a growing pause, then succeeds on the third attempt', async () => {
      const gh = fakeGitHub({ transient: { method: 'GET', statuses: [503, 503] } });
      await run(gh);
      expect(requests(gh.calls).filter((r) => r.startsWith('GET'))).toHaveLength(3);
      expect(sleeps).toEqual([1000, 2000]);
    });

    it('gives up after two retries and throws the last status', async () => {
      const gh = fakeGitHub({ transient: { method: 'GET', statuses: [503, 503, 503, 503] } });
      await expect(run(gh)).rejects.toMatchObject({ name: 'GitHubError', status: 503, method: 'GET', body: 'try later' });
      expect(gh.calls).toHaveLength(3);
      expect(sleeps).toEqual([1000, 2000]);
    });

    it.each([500, 403, 404, 422])('does not retry a %i', async (status) => {
      const gh = fakeGitHub({ transient: { method: 'GET', statuses: [status, status, status] } });
      await expect(run(gh)).rejects.toMatchObject({ name: 'GitHubError', status });
      expect(gh.calls).toHaveLength(1);
      expect(sleeps).toEqual([]);
    });

    it('waits as long as Retry-After says on a 429, capped at 30 seconds', async () => {
      const short = fakeGitHub({ transient: { method: 'GET', statuses: [429], headers: { 'retry-after': '3' } } });
      await run(short);
      expect(sleeps).toEqual([3000]);
      sleeps.length = 0;
      const long = fakeGitHub({ transient: { method: 'GET', statuses: [429], headers: { 'retry-after': '3600' } } });
      await run(long);
      expect(sleeps).toEqual([30_000]);
    });

    it('ignores a Retry-After that is not a number of seconds', async () => {
      const gh = fakeGitHub({ transient: { method: 'GET', statuses: [429], headers: { 'retry-after': 'tomorrow' } } });
      await run(gh);
      expect(sleeps).toEqual([1000]);
    });

    it('retries the write as well', async () => {
      const gh = fakeGitHub({ transient: { method: 'POST', statuses: [502] } });
      const result = await run(gh);
      expect(result).toEqual({ action: 'created', id: 9000 });
      expect(requests(gh.calls).filter((r) => r.startsWith('POST'))).toHaveLength(2);
    });
  });

  it('caps the body at 65,000 characters, cut at a line boundary', async () => {
    const line = `| row | ${'x'.repeat(90)} |`; // 100 characters
    const body = `${COMMENT_MARKER}\n${Array.from({ length: 1000 }, () => line).join('\n')}\n`;
    expect(body.length).toBeGreaterThan(100_000);
    const gh = fakeGitHub();
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body, fetch: gh.fetch });
    const sent = gh.calls[1]?.body?.body ?? '';
    expect(sent.length).toBeLessThanOrEqual(65_000);
    expect(sent.length).toBeGreaterThan(64_800);
    expect(sent.endsWith('\n\n_(truncated)_')).toBe(true);
    const kept = sent.slice(0, -'\n\n_(truncated)_'.length);
    expect(body.startsWith(kept)).toBe(true);
    expect(body[kept.length]).toBe('\n');
    expect(kept.endsWith(line)).toBe(true);
    expect(sent.startsWith(COMMENT_MARKER)).toBe(true);
  });

  it('sends a body of exactly 65,000 characters untouched and cuts one of 65,001', async () => {
    const fits = `${COMMENT_MARKER}\n${'y'.repeat(65_000 - COMMENT_MARKER.length - 1)}`;
    expect(fits.length).toBe(65_000);
    const gh = fakeGitHub();
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: fits, fetch: gh.fetch });
    expect(gh.calls[1]?.body?.body).toBe(fits);

    const over = `${fits}z`;
    const gh2 = fakeGitHub();
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: over, fetch: gh2.fetch });
    const sent = gh2.calls[1]?.body?.body ?? '';
    expect(sent).toBe(`${COMMENT_MARKER}\n\n_(truncated)_`);
  });

  it('keeps the marker when the only marker sits past the cut', async () => {
    const body = `${'a line of text\n'.repeat(5000)}${COMMENT_MARKER}\n`;
    const gh = fakeGitHub();
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body, fetch: gh.fetch });
    const sent = gh.calls[1]?.body?.body ?? '';
    expect(sent.length).toBeLessThanOrEqual(65_000);
    expect(sent.startsWith(`${COMMENT_MARKER}\na line of text\n`)).toBe(true);
    expect(sent.endsWith('\n\n_(truncated)_')).toBe(true);
  });

  it('rejects a repo that is not owner/name before any request', async () => {
    for (const repo of ['octo', 'octo/shop/extra', 'octo/', '/shop', 'octo shop/x', '../shop', 'octo/..', 'octo/.', '']) {
      const gh = fakeGitHub();
      await expect(upsertPrComment({ token: TOKEN, repo, issueNumber: 7, body: 'x', fetch: gh.fetch })).rejects.toThrow(
        `repo must be "owner/name", got ${JSON.stringify(repo)}`,
      );
      expect(gh.calls).toHaveLength(0);
    }
  });

  it('rejects an issue number that is not a positive integer before any request', async () => {
    for (const issueNumber of [0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const gh = fakeGitHub();
      await expect(upsertPrComment({ token: TOKEN, repo: REPO, issueNumber, body: 'x', fetch: gh.fetch })).rejects.toThrow(
        `issueNumber must be a positive integer, got ${issueNumber}`,
      );
      expect(gh.calls).toHaveLength(0);
    }
  });

  it('rejects an empty token before any request', async () => {
    const gh = fakeGitHub();
    await expect(upsertPrComment({ token: '', repo: REPO, issueNumber: 7, body: 'x', fetch: gh.fetch })).rejects.toThrow(
      'token is empty',
    );
    expect(gh.calls).toHaveLength(0);
  });

  it('throws GitHubError on a 403 with status, method, path and body, and never the token', async () => {
    const gh = fakeGitHub({
      fail: {
        method: 'GET',
        status: 403,
        body: JSON.stringify({ message: 'Resource not accessible by integration', documentation_url: 'https://docs.github.com/rest' }),
      },
    });
    const err = (await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: 'x', fetch: gh.fetch }).catch(
      (e: unknown) => e,
    )) as GitHubError;
    expect(err).toBeInstanceOf(GitHubError);
    expect(err.name).toBe('GitHubError');
    expect(err.status).toBe(403);
    expect(err.method).toBe('GET');
    expect(err.path).toBe('/repos/octo/shop/issues/7/comments?per_page=100&page=1');
    expect(err.message).toContain('403');
    expect(err.message).toContain('GET /repos/octo/shop/issues/7/comments?per_page=100&page=1');
    expect(err.message).toContain('Resource not accessible by integration');
    expect(`${String(err)} ${err.stack ?? ''} ${JSON.stringify(err)}`).not.toContain(TOKEN);
  });

  it('keeps only the first 300 characters of an error body and redacts an echoed token', async () => {
    const echoed = `proxy says: Authorization: Bearer ${TOKEN} ${'z'.repeat(1000)}`;
    const gh = fakeGitHub({ fail: { method: 'GET', status: 502, body: echoed } });
    // a 502 is retried twice; the error that is thrown is the last answer
    const err = (await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: 'x', fetch: gh.fetch, sleep: async () => {} }).catch(
      (e: unknown) => e,
    )) as GitHubError;
    expect(err).toBeInstanceOf(GitHubError);
    expect(gh.calls).toHaveLength(3);
    expect(err.body.length).toBeLessThanOrEqual(300);
    expect(err.body).toContain('proxy says: Authorization: Bearer [redacted]');
    expect(`${String(err)} ${err.stack ?? ''} ${JSON.stringify(err)}`).not.toContain(TOKEN);
  });

  it('throws GitHubError when the create or the update is refused', async () => {
    const post = fakeGitHub({ fail: { method: 'POST', status: 422, body: '{"message":"Validation Failed"}' } });
    await expect(
      upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: 'x', fetch: post.fetch }),
    ).rejects.toMatchObject({ name: 'GitHubError', status: 422, method: 'POST', path: '/repos/octo/shop/issues/7/comments' });

    const patch = fakeGitHub({ comments: [{ id: 6, body: report('old'), user: BOT }], fail: { method: 'PATCH', status: 404, body: 'gone' } });
    await expect(
      upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: 'x', fetch: patch.fetch }),
    ).rejects.toMatchObject({ name: 'GitHubError', status: 404, method: 'PATCH', path: '/repos/octo/shop/issues/comments/6' });
  });

  it('throws GitHubError when a listing is not a JSON array', async () => {
    const broken = (async () => new Response('<html>maintenance</html>', { status: 200 })) as typeof fetch;
    await expect(upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: 'x', fetch: broken })).rejects.toMatchObject({
      name: 'GitHubError',
      status: 200,
      method: 'GET',
      body: '<html>maintenance</html>',
    });
  });

  it('names the request when the network fails, without the token', async () => {
    const down = (async () => {
      throw new TypeError(`fetch failed for ${TOKEN}`, { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });
    }) as typeof fetch;
    const err = (await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: 'x', fetch: down }).catch(
      (e: unknown) => e,
    )) as Error;
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toContain('GET /repos/octo/shop/issues/7/comments?per_page=100&page=1');
    expect(err.message).toContain('ECONNREFUSED');
    expect(`${String(err)} ${err.stack ?? ''} ${JSON.stringify(err)}`).not.toContain(TOKEN);
  });
});

describe('readPullRequestContext', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'smokejumper-gh-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function eventFile(value: unknown, raw?: string): string {
    const file = join(dir, 'event.json');
    writeFileSync(file, raw ?? JSON.stringify(value));
    return file;
  }

  it('reads the repo and the pull_request number', () => {
    const file = eventFile({ action: 'synchronize', number: 12, pull_request: { number: 12 } });
    expect(readPullRequestContext({ GITHUB_REPOSITORY: REPO, GITHUB_EVENT_PATH: file })).toEqual({ repo: REPO, issueNumber: 12 });
  });

  it('falls back to issue.number (issue_comment on a pull request)', () => {
    const file = eventFile({ action: 'created', issue: { number: 34, pull_request: { url: 'x' } } });
    expect(readPullRequestContext({ GITHUB_REPOSITORY: REPO, GITHUB_EVENT_PATH: file })).toEqual({ repo: REPO, issueNumber: 34 });
  });

  it('returns null when the event has no pull request or issue number', () => {
    const file = eventFile({ ref: 'refs/heads/main', after: 'abc' });
    expect(readPullRequestContext({ GITHUB_REPOSITORY: REPO, GITHUB_EVENT_PATH: file })).toBeNull();
    const bad = eventFile({ pull_request: { number: '12' } });
    expect(readPullRequestContext({ GITHUB_REPOSITORY: REPO, GITHUB_EVENT_PATH: bad })).toBeNull();
  });

  it('returns null when GITHUB_REPOSITORY or GITHUB_EVENT_PATH is absent', () => {
    const file = eventFile({ pull_request: { number: 12 } });
    expect(readPullRequestContext({ GITHUB_EVENT_PATH: file })).toBeNull();
    expect(readPullRequestContext({ GITHUB_REPOSITORY: REPO })).toBeNull();
    expect(readPullRequestContext({ GITHUB_REPOSITORY: '', GITHUB_EVENT_PATH: file })).toBeNull();
    expect(readPullRequestContext({})).toBeNull();
  });

  it('throws an error naming the file when the event file cannot be read or parsed', () => {
    const broken = eventFile(null, '{ not json');
    expect(() => readPullRequestContext({ GITHUB_REPOSITORY: REPO, GITHUB_EVENT_PATH: broken })).toThrow(broken);
    const missing = join(dir, 'missing.json');
    expect(() => readPullRequestContext({ GITHUB_REPOSITORY: REPO, GITHUB_EVENT_PATH: missing })).toThrow(missing);
  });
});
