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
}
interface Call {
  method: string;
  url: URL;
  headers: Headers;
  body: { body?: string } | undefined;
}

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

/**
 * A stateful stand-in for the GitHub issue comments API. It serves the three
 * routes upsertPrComment uses under `base` (the apiUrl path, '' for
 * api.github.com) and records every call.
 */
function fakeGitHub(
  opts: {
    comments?: Comment[];
    base?: string;
    fail?: { method: string; status: number; body: string };
  } = {},
) {
  const comments: Comment[] = (opts.comments ?? []).map((c) => ({ ...c }));
  const calls: Call[] = [];
  const base = opts.base ?? '';
  let nextId = 9000;
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { body?: string }) : undefined;
    calls.push({ method, url, headers: new Headers(init?.headers), body });
    if (opts.fail && opts.fail.method === method) return new Response(opts.fail.body, { status: opts.fail.status });
    if (!url.pathname.startsWith(`${base}/`)) return json(404, { message: 'Not Found' });
    const path = url.pathname.slice(base.length);
    const list = /^\/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.exec(path);
    const one = /^\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(path);
    if (list && method === 'GET') {
      const perPage = Number(url.searchParams.get('per_page') ?? '30');
      const page = Number(url.searchParams.get('page') ?? '1');
      return json(200, comments.slice((page - 1) * perPage, page * perPage));
    }
    if (list && method === 'POST') {
      const created = { id: nextId++, body: body?.body ?? '' };
      comments.push(created);
      return json(201, created);
    }
    if (one && method === 'PATCH') {
      const target = comments.find((c) => c.id === Number(one[1]));
      if (!target) return json(404, { message: 'Not Found' });
      target.body = body?.body ?? '';
      return json(200, target);
    }
    return json(404, { message: 'Not Found' });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls, comments };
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
    const comments = [...plain(100), { id: 555, body: report('FAIL') }, ...plain(3, 200)];
    const gh = fakeGitHub({ comments });
    const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('PASS'), fetch: gh.fetch });
    expect(result).toEqual({ action: 'updated', id: 555 });
    expect(requests(gh.calls)).toEqual([
      'GET /repos/octo/shop/issues/7/comments?per_page=100&page=1',
      'GET /repos/octo/shop/issues/7/comments?per_page=100&page=2',
      'PATCH /repos/octo/shop/issues/comments/555',
    ]);
    expect(gh.calls[2]?.body).toEqual({ body: report('PASS') });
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
    expect(marked).toEqual([{ id: 9000, body: report('PASS') }]);
    expect(gh.comments).toHaveLength(3);
  });

  it('updates only the first of two marker comments', async () => {
    const gh = fakeGitHub({ comments: [{ id: 1, body: 'hi' }, { id: 2, body: report('old') }, { id: 3, body: report('older') }] });
    const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
    expect(result).toEqual({ action: 'updated', id: 2 });
    expect(gh.comments.map((c) => c.body)).toEqual(['hi', report('new'), report('older')]);
  });

  it('matches the marker anywhere in a comment body', async () => {
    const gh = fakeGitHub({ comments: [{ id: 4, body: `note above\n${report('old')}` }] });
    const result = await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
    expect(result).toEqual({ action: 'updated', id: 4 });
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
    const gh = fakeGitHub({ comments: [{ id: 3, body: report('old') }] });
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('new'), fetch: gh.fetch });
    expect(gh.calls).toHaveLength(2);
    for (const call of gh.calls) {
      expect(call.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
      expect(call.headers.get('accept')).toBe('application/vnd.github+json');
      expect(call.headers.get('x-github-api-version')).toBe('2022-11-28');
      expect(call.headers.get('user-agent')).toBe('smokejumper');
    }
    expect(gh.calls[1]?.headers.get('content-type')).toBe('application/json');
  });

  it('defaults apiUrl to https://api.github.com', async () => {
    const gh = fakeGitHub();
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: report('x'), fetch: gh.fetch });
    expect(gh.calls.map((c) => c.url.origin)).toEqual(['https://api.github.com', 'https://api.github.com']);
  });

  it('honours an apiUrl with a path, such as GitHub Enterprise Server', async () => {
    const gh = fakeGitHub({ base: '/api/v3', comments: [{ id: 8, body: report('old') }] });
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
      'https://ghe.example.com/api/v3/repos/octo/shop/issues/comments/8',
    ]);
  });

  it('prepends the marker and a newline when the body lacks it', async () => {
    const gh = fakeGitHub({ comments: [{ id: 5, body: report('old') }] });
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: '## smokejumper PASS', fetch: gh.fetch });
    expect(gh.calls[1]?.body).toEqual({ body: `${COMMENT_MARKER}\n## smokejumper PASS` });
  });

  it('keeps a body that already has the marker as it is', async () => {
    const gh = fakeGitHub();
    const body = `intro\n${COMMENT_MARKER}\nrest`;
    await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body, fetch: gh.fetch });
    expect(gh.calls[1]?.body).toEqual({ body });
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
    const err = (await upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: 'x', fetch: gh.fetch }).catch(
      (e: unknown) => e,
    )) as GitHubError;
    expect(err).toBeInstanceOf(GitHubError);
    expect(err.body.length).toBeLessThanOrEqual(300);
    expect(err.body).toContain('proxy says: Authorization: Bearer [redacted]');
    expect(`${String(err)} ${err.stack ?? ''} ${JSON.stringify(err)}`).not.toContain(TOKEN);
  });

  it('throws GitHubError when the create or the update is refused', async () => {
    const post = fakeGitHub({ fail: { method: 'POST', status: 422, body: '{"message":"Validation Failed"}' } });
    await expect(
      upsertPrComment({ token: TOKEN, repo: REPO, issueNumber: 7, body: 'x', fetch: post.fetch }),
    ).rejects.toMatchObject({ name: 'GitHubError', status: 422, method: 'POST', path: '/repos/octo/shop/issues/7/comments' });

    const patch = fakeGitHub({ comments: [{ id: 6, body: report('old') }], fail: { method: 'PATCH', status: 404, body: 'gone' } });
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
