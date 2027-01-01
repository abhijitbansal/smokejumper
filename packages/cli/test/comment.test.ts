import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { chosenRun, type CompareExtras, type ComparedRun, type CoverageDiff } from '@smokejumper/report';
import { parseSpec } from '@smokejumper/spec';
import { compareBeside, register, runComment, type CommentOptions } from '../src/commands/comment';
import { pageOf } from './analyze-fixture';
import { overflow, refOf, writeDays } from './compare-world';
import { fakeIo, programWith } from './fake-io';
import { configYaml } from './helpers';

const TOKEN = 'ghs_commentTestToken0123456789';
const MARKER = '<!-- smokejumper:report -->';

function sampleReport(gating = true): Report {
  return {
    schemaVersion: 1,
    tool: { name: 'smokejumper', version: '0.0.0' },
    run: { id: '20261203-120000-abcd', mode: 'run', startedAt: '2026-12-03T12:00:00.000Z', durationMs: 1000, baseURL: 'http://localhost:3100', devServer: false, judge: 'off' },
    summary: {
      exitCode: gating ? 1 : 0,
      pages: 1,
      findings: 1,
      gating: gating ? 1 : 0,
      new: 1,
      baseline: 0,
      suppressed: 0,
      flows: { passed: 0, healed: 0, failed: 0, skipped: 0 },
      judgments: { pass: 0, fail: 0, unsure: 0, skipped: 0 },
      modelCalls: 0,
      costUsd: 0,
      budgetExhausted: false,
    },
    pages: [{ route: '/cart', url: 'http://localhost:3100/cart', viewport: 375, kind: 'page', status: 200, durationMs: 900, metrics: {} }],
    findings: [
      {
        id: 'abc123def456',
        fingerprint: 'abc123def456'.padEnd(64, '0'),
        source: 'duplicate-requests',
        severity: 'medium',
        status: 'new',
        gating,
        route: '/cart',
        url: 'http://localhost:3100/cart',
        viewports: [375],
        message: 'GET /api/cart was sent twice within 1000 ms',
        request: { method: 'GET', url: 'http://localhost:3100/api/cart' },
        evidence: {},
      },
    ],
    flows: [],
    judgments: [],
    newRoutes: [],
    warnings: [],
  };
}

interface Comment {
  id: number;
  body: string;
  user?: { login: string };
}

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

/** A stateful stand-in for GitHub's issue comments API (list with paging, create, update), recording every call. */
function fakeGitHub(opts: { comments?: Comment[]; failWith?: { status: number; body: string } } = {}) {
  const comments = (opts.comments ?? []).map((c) => ({ ...c }));
  const calls: string[] = [];
  const auth: Array<string | null> = [];
  let nextId = 500;
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    calls.push(`${method} ${url.origin}${url.pathname}${url.search}`);
    auth.push(new Headers(init?.headers).get('authorization'));
    if (opts.failWith) return new Response(opts.failWith.body, { status: opts.failWith.status });
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { body: string }).body : '';
    // an Actions installation token is refused by GET /user with 403 (only that status falls back to the bot's login)
    if (url.pathname === '/user' && method === 'GET') return json(403, { message: 'Resource not accessible by integration' });
    const list = /\/repos\/[^/]+\/[^/]+\/issues\/\d+\/comments$/.test(url.pathname);
    const one = /\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(url.pathname);
    if (list && method === 'GET') {
      const perPage = Number(url.searchParams.get('per_page'));
      const page = Number(url.searchParams.get('page'));
      return json(200, comments.slice((page - 1) * perPage, page * perPage));
    }
    if (list && method === 'POST') {
      const created = { id: nextId++, body, user: { login: 'github-actions[bot]' } };
      comments.push(created);
      return json(201, created);
    }
    if (one && method === 'PATCH') {
      const target = comments.find((c) => c.id === Number(one[1]));
      if (!target) return json(404, { message: 'Not Found' });
      target.body = body;
      return json(200, target);
    }
    return json(404, { message: 'Not Found' });
  }) as typeof fetch;
  return { fetch: fetchImpl, calls, auth, comments };
}

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function workspace(files: { report?: string; event?: unknown } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'sj-comment-'));
  dirs.push(dir);
  await writeFile(join(dir, 'report.json'), files.report ?? JSON.stringify(sampleReport()));
  await writeFile(join(dir, 'event.json'), JSON.stringify(files.event ?? { action: 'synchronize', pull_request: { number: 7 } }));
  const env: Record<string, string> = { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: 'octo/shop', GITHUB_EVENT_PATH: join(dir, 'event.json') };
  return { dir, env };
}

async function comment(dir: string, options: CommentOptions, env: Record<string, string | undefined>) {
  const f = fakeIo(dir, env);
  const code = await runComment(options, f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const LIST_7 = 'GET https://api.github.com/repos/octo/shop/issues/7/comments?per_page=100&page=1';

describe('smokejumper comment', () => {
  it('creates the pull request comment from report.json and prints its id', async () => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub({ comments: [{ id: 1, body: 'LGTM' }] });
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, env);
    expect(r).toEqual({ code: 0, stdout: 'created comment 500\n', stderr: '' });
    expect(gh.calls).toEqual([LIST_7, 'POST https://api.github.com/repos/octo/shop/issues/7/comments']);
    expect(gh.auth).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
    const posted = gh.comments[1]?.body ?? '';
    expect(posted.startsWith(`${MARKER}\n## smokejumper: FAIL\n`)).toBe(true);
    expect(posted).toContain('\n| Must fix | medium | duplicate-requests | /cart | 375 | GET /api/cart was sent twice within 1000 ms | GET http://​localhost:3100/api/cart |\n');
  });

  it('updates its own comment on the next run, so the pull request keeps one smokejumper comment', async () => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub({ comments: [{ id: 1, body: 'LGTM' }] });
    expect((await comment(dir, { report: 'report.json', fetch: gh.fetch }, env)).stdout).toBe('created comment 500\n');
    await writeFile(join(dir, 'report.json'), JSON.stringify(sampleReport(false)));
    const second = await comment(dir, { report: 'report.json', fetch: gh.fetch }, env);
    expect(second).toEqual({ code: 0, stdout: 'updated comment 500\n', stderr: '' });
    expect(gh.calls.at(-1)).toBe('PATCH https://api.github.com/repos/octo/shop/issues/comments/500');
    const ours = gh.comments.filter((c) => c.body.includes(MARKER));
    expect(ours.map((c) => c.id)).toEqual([500]);
    expect(ours[0]?.body.split('\n')[1]).toBe('## smokejumper: PASS');
  });

  it('says why there is no AI review when the report records it, and nothing when it does not (D317)', async () => {
    const line = '<!-- smokejumper:review:start -->\nAI review (advisory): not run (declined)\n<!-- smokejumper:review:end -->';
    const withStatus = await workspace({ report: JSON.stringify({ ...sampleReport(), reviewStatus: { state: 'not-run', reason: 'declined', recordedAt: '2026-12-19T10:00:00.000Z' } }) });
    const gh = fakeGitHub();
    expect((await comment(withStatus.dir, { report: 'report.json', fetch: gh.fetch }, withStatus.env)).code).toBe(0);
    const posted = gh.comments[0]?.body ?? '';
    // right after the summary sentence, above the findings table
    expect(posted.indexOf(line)).toBeGreaterThan(posted.indexOf('0 suppressed).'));
    expect(posted.indexOf(line)).toBeLessThan(posted.indexOf('| Level |'));
    // control: a report with neither review nor status has no line
    const plain = await workspace();
    const gh2 = fakeGitHub();
    await comment(plain.dir, { report: 'report.json', fetch: gh2.fetch }, plain.env);
    expect(gh2.comments[0]?.body ?? '').not.toContain('AI review');
  });

  it('names the app version in the comment, and refuses a report whose version holds a backtick before any request (D347)', async () => {
    const withVersion = (version: string): string => JSON.stringify({ ...sampleReport(), run: { ...sampleReport().run, app: { version, source: 'package.json' } } });
    // control: a version that matches its pattern is in the body, in a code span
    const good = await workspace({ report: withVersion('1.4.2') });
    const ghGood = fakeGitHub();
    expect(await comment(good.dir, { report: 'report.json', fetch: ghGood.fetch }, good.env)).toEqual({ code: 0, stdout: 'created comment 500\n', stderr: '' });
    expect(ghGood.comments[0]?.body).toContain('\nApp version `1.4.2` (from package.json).\n');
    // the same file with a backtick and a link in the version is refused as an invalid report is: exit 2, no request, no body
    const bad = await workspace({ report: withVersion('1.4` [l](http://evil) @team') });
    const ghBad = fakeGitHub();
    const r = await comment(bad.dir, { report: 'report.json', fetch: ghBad.fetch }, bad.env);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr.startsWith(`error: ${join(bad.dir, 'report.json')} is not a smokejumper report (schemaVersion 1): run.app.version: `)).toBe(true);
    expect(ghBad.calls).toEqual([]);
    expect(ghBad.comments).toEqual([]);
  });

  // m8 of the re-review (a sibling of S1, D367): a report.json that was hand edited, or written before a secret shape existed, is posted to a pull request
  // that may be public. The comment is drawn from the redacted report, as the page of `review --ingest` is.
  it('posts a report whose finding holds a secret with the secret redacted (D373)', async () => {
    const planted = sampleReport();
    const finding = { ...planted.findings[0]!, message: 'GET /api/cart?token=sk9x-planted was sent twice', route: '/cart?token=sk9x-planted', urls: ['http://localhost:3100/cart?token=sk9x-planted'] };
    const { dir, env } = await workspace({ report: JSON.stringify({ ...planted, findings: [finding] }) });
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, env);
    expect(r).toEqual({ code: 0, stdout: 'created comment 500\n', stderr: '' });
    const body = gh.comments[0]?.body ?? '';
    // positive control: the finding is in the body, so the check below looks at the text that was posted
    expect(body).toContain('was sent twice');
    expect(body).toContain('token=REDACTED');
    expect(body).not.toContain('sk9x-planted');
  });

  it('lets --repo and --pr win over the environment', async () => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', repo: 'other/app', pr: '12', fetch: gh.fetch }, env);
    expect(r.code).toBe(0);
    expect(gh.calls[0]).toBe('GET https://api.github.com/repos/other/app/issues/12/comments?per_page=100&page=1');
  });

  it('takes the repository from GITHUB_REPOSITORY when only --pr is given and there is no event file', async () => {
    const { dir } = await workspace();
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', pr: '9', fetch: gh.fetch }, { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: 'octo/shop' });
    expect(r.code).toBe(0);
    expect(gh.calls[0]).toBe('GET https://api.github.com/repos/octo/shop/issues/9/comments?per_page=100&page=1');
  });

  // GitHub checks out a merge of the pull request with its base: a commit that nobody made and nobody finds in the history
  describe('of the merge commit of a pull request', () => {
    const MERGE = 'd53f444'.padEnd(40, '0');
    const HEAD = 'abc1234'.padEnd(40, '0');
    const base = sampleReport();
    const onCommit = (commit: string) => JSON.stringify({ ...base, run: { ...base.run, git: { commit, branch: null, dirty: false, changedFiles: 0 } } });
    const bodyOf = async (report: string, sha: unknown, githubSha: string) => {
      const { dir, env } = await workspace({ report, event: { pull_request: { number: 7, head: { sha } } } });
      const gh = fakeGitHub();
      expect((await comment(dir, { report: 'report.json', fetch: gh.fetch }, { ...env, GITHUB_SHA: githubSha })).code).toBe(0);
      return gh.comments[0]?.body;
    };

    it('names the last commit of the pull request, and says it was merged with the base', async () => {
      const body = await bodyOf(onCommit(MERGE), HEAD, MERGE);
      expect(body).toContain('\nCommit `abc1234`, merged with the base branch.\n');
      expect(body).not.toContain('d53f444');
    });

    it.each([
      ['the run was made on another commit', '1234567'.padEnd(40, '0'), HEAD, MERGE, '1234567'],
      ['the event holds no commit id', MERGE, '`x` [a](http://evil.example)', MERGE, 'd53f444'],
      ['the event holds none', MERGE, undefined, MERGE, 'd53f444'],
    ])('names the commit of the run when %s', async (_label, commit, sha, githubSha, shown) => {
      expect(await bodyOf(onCommit(commit), sha, githubSha)).toContain(`\nCommit \`${shown}\` (detached).\n`);
    });
  });

  it('resolves --report against --cwd and the working directory', async () => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub();
    const r = await comment(join(dir, '..'), { report: 'report.json', cwd: dir.split('/').at(-1) as string, fetch: gh.fetch }, env);
    expect(r).toEqual({ code: 0, stdout: 'created comment 500\n', stderr: '' });
  });

  it.each([
    ['all three set', { GITHUB_SERVER_URL: 'https://github.com', GITHUB_RUN_ID: '4242' }, 'https://github.com/octo/shop/actions/runs/4242'],
    ['a trailing slash on the server', { GITHUB_SERVER_URL: 'https://ghe.example.com/', GITHUB_RUN_ID: '7' }, 'https://ghe.example.com/octo/shop/actions/runs/7'],
  ])('links the Actions run in the comment: %s', async (_label, extra, link) => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub();
    expect((await comment(dir, { report: 'report.json', fetch: gh.fetch }, { ...env, ...extra })).code).toBe(0);
    expect(gh.comments[0]?.body).toContain(`\nFull report and screenshots, when the run was uploaded: [workflow run](<${link}>)\n`);
  });

  it.each([
    ['no GITHUB_RUN_ID', { GITHUB_SERVER_URL: 'https://github.com' }],
    ['no GITHUB_SERVER_URL', { GITHUB_RUN_ID: '4242' }],
    ['a run id that is not a number', { GITHUB_SERVER_URL: 'https://github.com', GITHUB_RUN_ID: '42; rm -rf' }],
    ['a server that is not http(s)', { GITHUB_SERVER_URL: 'javascript:alert(1)//', GITHUB_RUN_ID: '1' }],
  ])('posts the comment without a run link when it cannot build one: %s', async (_label, extra) => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub();
    expect(await comment(dir, { report: 'report.json', fetch: gh.fetch }, { ...env, ...extra })).toEqual({ code: 0, stdout: 'created comment 500\n', stderr: '' });
    const posted = gh.comments[0]?.body ?? '';
    expect(posted.startsWith(`${MARKER}\n## smokejumper: FAIL\n`)).toBe(true);
    expect(posted).not.toContain('workflow run');
  });

  it('sends the API calls to GITHUB_API_URL on GitHub Enterprise Server', async () => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, { ...env, GITHUB_API_URL: 'https://ghe.example.com/api/v3' });
    expect(r.code).toBe(0);
    expect(gh.calls).toEqual([
      'GET https://ghe.example.com/api/v3/repos/octo/shop/issues/7/comments?per_page=100&page=1',
      'POST https://ghe.example.com/api/v3/repos/octo/shop/issues/7/comments',
    ]);
  });

  it('exits 2 before any request when GITHUB_API_URL would send the token over plain http to a non-loopback host', async () => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, { ...env, GITHUB_API_URL: 'http://ghe.example.com/api/v3' });
    expect(r).toEqual({
      code: 2,
      stdout: '',
      stderr: 'error: upsertPrComment: apiUrl must be an https: URL (http: only for localhost, 127.x.x.x or [::1]), got http://ghe.example.com\n',
    });
    expect(gh.calls).toEqual([]);
  });

  it('accepts a report.json that starts with a byte order mark', async () => {
    const { dir, env } = await workspace({ report: `\uFEFF${JSON.stringify(sampleReport())}` });
    const gh = fakeGitHub();
    expect(await comment(dir, { report: 'report.json', fetch: gh.fetch }, env)).toEqual({ code: 0, stdout: 'created comment 500\n', stderr: '' });
    expect(gh.comments[0]?.body.startsWith(`${MARKER}\n## smokejumper: FAIL\n`)).toBe(true);
  });

  it.each([undefined, ''])('exits 2 naming GITHUB_TOKEN when it is %j, before any request', async (token) => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, { ...env, GITHUB_TOKEN: token });
    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: GITHUB_TOKEN is not set; the comment needs a token with the pull-requests: write permission\n' });
    expect(gh.calls).toEqual([]);
  });

  it.each([
    [401, '{"message":"Bad credentials"}', 'hint: GitHub rejected the token; check GITHUB_TOKEN\n'],
    [403, '{"message":"Resource not accessible by integration"}', 'hint: the token needs the pull-requests: write permission; on a pull request from a fork it is read-only\n'],
    [404, '{"message":"Not Found"}', 'hint: check --repo and --pr; GitHub also answers 404 when the token cannot see the repository\n'],
    // 500, not 502: a 502 is retried twice with a pause (covered in packages/report/test/github.test.ts)
    [500, 'internal error', ''],
  ])('exits 2 when GitHub answers %i, with its message, a hint where one helps, and never the token', async (status, body, hint) => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub({ failWith: { status, body } });
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, env);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`error: GitHub API GET /repos/octo/shop/issues/7/comments?per_page=100&page=1 answered ${status}: ${body}\n${hint}`);
    expect(r.stderr).not.toContain(TOKEN);
  });

  it('exits 2 when the network fails, naming the request', async () => {
    const { dir, env } = await workspace();
    const down = (async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) });
    }) as typeof fetch;
    const r = await comment(dir, { report: 'report.json', fetch: down }, env);
    expect(r).toEqual({
      code: 2,
      stdout: '',
      stderr: 'error: GitHub API GET /repos/octo/shop/issues/7/comments?per_page=100&page=1 failed: fetch failed (ECONNREFUSED)\n',
    });
  });

  it('exits 2 without --report, before any request', async () => {
    const { dir, env } = await workspace();
    const gh = fakeGitHub();
    expect(await comment(dir, { fetch: gh.fetch }, env)).toEqual({ code: 2, stdout: '', stderr: 'error: missing --report <report.json>\n' });
    expect(gh.calls).toEqual([]);
  });

  it.each([
    ['a missing file', 'missing.json', null, (file: string) => `error: cannot read ${file}: ENOENT\n`],
    ['a file that is not JSON', 'report.json', '{ "schemaVersion": ', (file: string) => new RegExp(`^error: ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is not JSON: .+\\n$`)],
    ['a report of another schema version', 'report.json', JSON.stringify({ ...sampleReport(), schemaVersion: 2 }), (file: string) => `error: ${file} is not a smokejumper report (schemaVersion 1): schemaVersion: Invalid input: expected 1\n`],
    ['a report without its summary', 'report.json', JSON.stringify({ ...sampleReport(), summary: undefined }), (file: string) => `error: ${file} is not a smokejumper report (schemaVersion 1): summary: Invalid input: expected object, received undefined\n`],
    ['a JSON array', 'report.json', '[]', (file: string) => `error: ${file} is not a smokejumper report (schemaVersion 1): (top level): Invalid input: expected object, received array\n`],
  ])('exits 2 for %s, before any request', async (_label, name, content, expected) => {
    const { dir, env } = await workspace(content === null ? {} : { report: content });
    const gh = fakeGitHub();
    const r = await comment(dir, { report: name, fetch: gh.fetch }, env);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    const want = expected(join(dir, name));
    if (typeof want === 'string') expect(r.stderr).toBe(want);
    else expect(r.stderr).toMatch(want);
    expect(gh.calls).toEqual([]);
  });

  it.each([
    ['no repository anywhere', {}, {}, 'error: no repository: pass --repo <owner/name> or set GITHUB_REPOSITORY\n'],
    ['a push event', { GITHUB_REPOSITORY: 'octo/shop', GITHUB_EVENT_PATH: 'push' }, {}, 'error: no pull request number: pass --pr <n>, or run on a pull_request event (GITHUB_EVENT_PATH)\n'],
    ['no event file and no --pr', { GITHUB_REPOSITORY: 'octo/shop' }, {}, 'error: no pull request number: pass --pr <n>, or run on a pull_request event (GITHUB_EVENT_PATH)\n'],
    ['--repo that is not owner/name', {}, { repo: 'octo', pr: '1' }, 'error: --repo must be owner/name (got "octo")\n'],
    ['--repo with a dot-dot part', {}, { repo: 'octo/..', pr: '1' }, 'error: --repo must be owner/name (got "octo/..")\n'],
    ['GITHUB_REPOSITORY that is not owner/name', { GITHUB_REPOSITORY: 'shop' }, { pr: '1' }, 'error: GITHUB_REPOSITORY must be owner/name (got "shop")\n'],
    ['--pr 0', {}, { repo: 'octo/shop', pr: '0' }, 'error: --pr must be a positive integer (got "0")\n'],
    ['--pr -1', {}, { repo: 'octo/shop', pr: '-1' }, 'error: --pr must be a positive integer (got "-1")\n'],
    ['--pr 1.5', {}, { repo: 'octo/shop', pr: '1.5' }, 'error: --pr must be a positive integer (got "1.5")\n'],
    ['--pr abc', {}, { repo: 'octo/shop', pr: 'abc' }, 'error: --pr must be a positive integer (got "abc")\n'],
  ])('exits 2 when it cannot tell which pull request: %s', async (_label, envOver, flags, message) => {
    const { dir } = await workspace();
    const pushEvent = join(dir, 'push.json');
    await writeFile(pushEvent, JSON.stringify({ ref: 'refs/heads/main' }));
    const env: Record<string, string> = { GITHUB_TOKEN: TOKEN };
    for (const [k, v] of Object.entries(envOver)) env[k] = v === 'push' ? pushEvent : v;
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch, ...flags }, env);
    expect(r).toEqual({ code: 2, stdout: '', stderr: message });
    expect(gh.calls).toEqual([]);
  });

  it('exits 2 naming the event file when GITHUB_EVENT_PATH cannot be read', async () => {
    const { dir, env } = await workspace();
    const missing = join(dir, 'gone.json');
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, { ...env, GITHUB_EVENT_PATH: missing });
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(new RegExp(`^error: cannot read the GitHub event file ${missing.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(GITHUB_EVENT_PATH\\): `));
    expect(gh.calls).toEqual([]);
  });

  it('registers comment with a required --report, and its flags reach the command', async () => {
    const { dir, env } = await workspace();
    const cli = programWith(register, fakeIo(dir, env).io);
    await expect(cli.run(['comment'])).rejects.toMatchObject({ code: 'commander.missingMandatoryOptionValue' });
    await expect(cli.run(['comment', '--report', 'report.json', '--bogus'])).rejects.toMatchObject({ code: 'commander.unknownOption' });
    const f = fakeIo(dir, env);
    expect(await programWith(register, f.io).run(['comment', '--report', 'report.json', '--repo', 'octo/shop', '--pr', 'x'])).toBe(2);
    expect(f.stderr()).toBe('error: --pr must be a positive integer (got "x")\n');
  });
});

// A draft spec as `run --changed` writes it: page-controlled text full of characters Markdown and HTML treat specially.
const PROMO_SPEC = [
  '---',
  'route: /promo',
  'purpose: "Promo & <deals> for @team, see https://shop.test/x #12 www.shop.test"',
  'status: draft',
  '---',
  '',
  'Body with a tag </pre> and <b>bold</b> & more.',
  '',
].join('\n');

// PROMO_SPEC as it must appear inside <pre>: HTML-escaped, and nothing else changed.
const PROMO_IN_PRE = [
  '---',
  'route: /promo',
  'purpose: "Promo &amp; &lt;deals&gt; for @team, see https://shop.test/x #12 www.shop.test"',
  'status: draft',
  '---',
  '',
  'Body with a tag &lt;/pre&gt; and &lt;b&gt;bold&lt;/b&gt; &amp; more.',
].join('\n');

const ADOPT = 'Adopt it: copy it into smokejumper/specs/ or run `smokejumper plan /promo`.';
// what the comment says instead when the draft text was skipped (unreadable, outside the report directory)
const NOT_SHOWN = 'The draft text is not shown here. Draft it again with `smokejumper plan /promo` (the spec goes in smokejumper/specs/).';

function reportWithDraft(file: string): string {
  return JSON.stringify({ ...sampleReport(false), newRoutes: ['/promo'], drafts: [{ route: '/promo', file, drafted: 'model' }] });
}

/** The text between <pre> and </pre> as GitHub shows it to someone who selects and copies it: the entities decoded. */
function copiedFromPre(body: string): string {
  const match = /\n<pre>\n([\s\S]*)\n<\/pre>\n/.exec(body);
  if (match === null) throw new Error(`no <pre> block in the posted comment:\n${body}`);
  return (match[1] as string).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

describe('smokejumper comment: what an error quotes of the report file', () => {
  // the message of the JSON parser quotes a short file whole, as it is, and only its first characters of a longer one (D424):
  // this one is short, so its password is in the message
  it('is one plain line, with no control character, no second line and no password', async () => {
    const { dir, env } = await workspace({ report: '\u001b\u0007\nx://u:Zq9Zq9@h' });

    const r = await comment(dir, { report: 'report.json' }, env);

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('report.json is not JSON: ');
    expect(r.stderr).not.toContain('Zq9Zq9');
    expect(r.stderr).toContain('x://REDACTED@h');
    expect(r.stderr.slice(0, -1)).not.toMatch(/[\u0000-\u001f\u007f]/);
  });

  // a character that the cleaning removes can split a token from every pattern that reads the report
  it('holds no token in the warning about a skipped draft, whose route and file come from the report', async () => {
    const split = `ghs_Ab3dE6fG9h\u200eJ2kL5mN8pQ1rS4tU7vW0xY3zA6b`;
    const report = JSON.stringify({ ...sampleReport(false), newRoutes: [`/${split}`], drafts: [{ route: `/${split}`, file: `drafts/${split}.md`, drafted: 'model' }] });
    const { dir, env } = await workspace({ report });

    const r = await comment(dir, { report: 'report.json', fetch: fakeGitHub().fetch }, env);

    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/^warning: skipped the draft for \/ghs_…REDACTED \(drafts\/ghs_…REDACTED\.md\): .+\n$/);
    expect(r.stderr).not.toContain('J2kL5mN8pQ1rS4tU7vW0xY3zA6b');
  });
});

describe('smokejumper comment: drafts of new routes', () => {
  it('posts the draft read from the run directory, escaped for HTML, with the adopt line', async () => {
    const { dir, env } = await workspace({ report: reportWithDraft('drafts/promo.md') });
    await mkdir(join(dir, 'drafts'));
    await writeFile(join(dir, 'drafts', 'promo.md'), PROMO_SPEC);
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, env);
    expect(r).toEqual({ code: 0, stdout: 'created comment 500\n', stderr: '' });
    // the whole body, so a change anywhere in it (marker, headline, table, draft block, adopt line, footer) fails here
    expect(gh.comments[0]?.body).toBe(
      [
        MARKER,
        '## smokejumper: PASS',
        '',
        '**No gating findings.** Run against http://​localhost:3100: 1 of 1 page checked; 1 route at 1 screen size = 1 check, 1 finding (1 new, 0 baseline, 0 suppressed).',
        '',
        'Gate: no user journeys, judge off.',
        '',
        '<!-- smokejumper:fixes:start -->',
        '### Worth fixing first',
        '',
        '1. **The same request is sent twice** (Should fix) on `/cart`, GET /api/cart. Find the code that sends this request twice (often two components, or an effect that runs again) and send it once.',
        '<!-- smokejumper:fixes:end -->',
        '',
        '| Level | Severity | Check | Route | Screen sizes | Finding | Element or request |',
        '| --- | --- | --- | --- | --- | --- | --- |',
        '| Should fix | medium | duplicate-requests | /cart | 375 | GET /api/cart was sent twice within 1000 ms | GET http://​localhost:3100/api/cart |',
        '',
        '### New routes without a spec',
        '',
        '| Route |',
        '| --- |',
        '| /promo |',
        '',
        '<details>',
        '<summary>/promo: draft spec (model)</summary>',
        '',
        '<pre>',
        PROMO_IN_PRE,
        '</pre>',
        '',
        '</details>',
        '',
        ADOPT,
        '',
        '<sub>smokejumper 0.0.0 · run 20261203-120000-abcd · [Guide](https://abhijitbansal.github.io/smokejumper/) · [GitHub](https://github.com/abhijitbansal/smokejumper)</sub>',
        '',
      ].join('\n'),
    );
  });

  it('redacts a credential in the draft file before it is posted (D178)', async () => {
    const { dir, env } = await workspace({ report: reportWithDraft('drafts/promo.md') });
    await mkdir(join(dir, 'drafts'));
    await writeFile(join(dir, 'drafts', 'promo.md'), 'route: /promo\nurl: https://ci:s3cret@host.test/p?token=abc123xyz\n');
    const gh = fakeGitHub();
    expect((await comment(dir, { report: 'report.json', fetch: gh.fetch }, env)).code).toBe(0);
    const posted = gh.comments[0]?.body ?? '';
    // positive control: the draft block is posted, with the credential gone
    expect(posted).toContain('<pre>\nroute: /promo\nurl: https://REDACTED@host.test/p?token=REDACTED\n</pre>');
    expect(posted).not.toContain('s3cret');
    expect(posted).not.toContain('abc123xyz');
  });

  it('shows text that copies back as a spec which parses to the same route and purpose', async () => {
    const { dir, env } = await workspace({ report: reportWithDraft('drafts/promo.md') });
    await mkdir(join(dir, 'drafts'));
    await writeFile(join(dir, 'drafts', 'promo.md'), PROMO_SPEC);
    const gh = fakeGitHub();
    expect((await comment(dir, { report: 'report.json', fetch: gh.fetch }, env)).code).toBe(0);
    const copied = copiedFromPre(gh.comments[0]?.body ?? '');
    expect(copied).toBe(PROMO_SPEC.trimEnd());
    const { spec } = parseSpec(`${copied}\n`, join(dir, 'smokejumper', 'specs', 'promo.md'), dir);
    expect(spec.frontmatter.route).toBe('/promo');
    expect(spec.frontmatter.purpose).toBe('Promo & <deals> for @team, see https://shop.test/x #12 www.shop.test');
    expect(spec.frontmatter.status).toBe('draft');
  });

  it('reads the draft relative to the directory of the report, not the working directory', async () => {
    const { dir, env } = await workspace();
    await mkdir(join(dir, 'out', 'drafts'), { recursive: true });
    await writeFile(join(dir, 'out', 'report.json'), reportWithDraft('drafts/promo.md'));
    await writeFile(join(dir, 'out', 'drafts', 'promo.md'), PROMO_SPEC);
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'out/report.json', fetch: gh.fetch }, env);
    expect(r).toEqual({ code: 0, stdout: 'created comment 500\n', stderr: '' });
    expect(copiedFromPre(gh.comments[0]?.body ?? '')).toBe(PROMO_SPEC.trimEnd());
  });

  it('names the specs folder of the config in the adopt line', async () => {
    const { dir, env } = await workspace({ report: reportWithDraft('drafts/promo.md') });
    await mkdir(join(dir, 'drafts'));
    await writeFile(join(dir, 'drafts', 'promo.md'), PROMO_SPEC);
    await writeFile(join(dir, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3000', framework: 'generic', specsDir: 'qa/specs' }));
    const gh = fakeGitHub();
    expect((await comment(dir, { report: 'report.json', fetch: gh.fetch }, env)).code).toBe(0);
    const posted = gh.comments[0]?.body ?? '';
    expect(posted).toContain('\nAdopt it: copy it into qa/specs/ or run `smokejumper plan /promo`.\n');
    expect(posted).not.toContain('smokejumper/specs/');
  });

  // the comment is public and GitHub masks secrets in job logs, not in comments (D428)
  const SHAPED = 'ghs_Ab3dE6fG9hJ2kL5mN8pQ1rS4tU7vW0xY3zA6b';

  /** A posted comment of a report with a draft that is shown and one whose file is gone, so both sentences name the folder. */
  async function postedWith(specsDir: string, extra: Record<string, string> = {}, settings: object = {}): Promise<string> {
    const drafts = [
      { route: '/promo', file: 'drafts/promo.md', drafted: 'model' },
      { route: '/gone', file: 'drafts/gone.md', drafted: 'model' },
    ];
    const { dir, env } = await workspace({ report: JSON.stringify({ ...sampleReport(false), newRoutes: ['/promo', '/gone'], drafts }) });
    await mkdir(join(dir, 'drafts'));
    await writeFile(join(dir, 'drafts', 'promo.md'), PROMO_SPEC);
    await writeFile(join(dir, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3000', framework: 'generic', specsDir, ...settings }));
    const gh = fakeGitHub();
    expect((await comment(dir, { report: 'report.json', fetch: gh.fetch }, { ...env, ...extra })).code).toBe(0);
    return gh.comments[0]?.body ?? '';
  }

  it.each<[string, string, Record<string, string>]>([
    ['a token-shaped value of the environment', '${SJ_DIR}', { SJ_DIR: SHAPED }],
    ['a plain value of the environment', '${SJ_DIR}', { SJ_DIR: 'plain-deploy-key-0099' }],
    ['the default of ${NAME:-text}', '${SJ_DIR:-plain-deploy-key-0099}', {}],
    ['a value of the environment inside a longer text', 'qa/${SJ_DIR}', { SJ_DIR: 'plain-deploy-key-0099' }],
  ])('never posts a specs folder that holds %s', async (_case, specsDir, extra) => {
    const posted = await postedWith(specsDir, extra);

    expect(posted).toContain('\nAdopt it: copy it into your specs folder or run `smokejumper plan /promo`.\n');
    expect(posted).toContain('Draft it again with `smokejumper plan /gone` (the spec goes in your specs folder).');
    expect(posted).not.toContain('Ab3dE6');
    expect(posted).not.toContain('plain-deploy-key');
  });

  // no shape gives this one away: only the config says that it is a secret
  it('masks a known secret of the config in a specs folder written in the file', async () => {
    const posted = await postedWith('qa/plain-deploy-key-0099', { SJ_KEY: 'plain-deploy-key-0099' }, { http: { headers: { 'x-api-key': '${SJ_KEY}' } } });

    expect(posted).toContain('(the spec goes in qa/REDACTED/).');
    expect(posted).not.toContain('plain-deploy-key');
  });

  it('redacts a specs folder written in the file as it redacts the rest of the comment, in both sentences', async () => {
    const posted = await postedWith(`qa/${SHAPED}`);

    // the token keeps its prefix, which says what kind it was; the comment escapes the `_`
    expect(posted).toContain('\nAdopt it: copy it into qa/ghs\\_…REDACTED/ or run `smokejumper plan /promo`.\n');
    expect(posted).toContain('(the spec goes in qa/ghs\\_…REDACTED/).');
    expect(posted).not.toContain('Ab3dE6');
  });

  it('exits 2 naming the key when the config is invalid, before any request', async () => {
    const { dir, env } = await workspace({ report: reportWithDraft('drafts/promo.md') });
    await writeFile(join(dir, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3000', specsFolder: 'qa' }));
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, env);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(new RegExp(`^error: ${join(dir, 'smokejumper.config.yaml').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: unknown config key "specsFolder"; accepted keys: `));
    expect(gh.calls).toEqual([]);
  });

  it.each([
    ['a parent directory', '../outside.md'],
    ['a parent directory after a folder', 'drafts/../../outside.md'],
    ['an absolute path', 'ABSOLUTE'],
    ['a symlink to a file outside', 'drafts/link.md'],
  ])('does not read a draft path that escapes the report directory: %s', async (_label, entry) => {
    const { dir, env } = await workspace();
    await mkdir(join(dir, 'out', 'drafts'), { recursive: true });
    await writeFile(join(dir, 'outside.md'), 'TOP-SECRET contents of a file outside the run directory\n');
    await symlink(join(dir, 'outside.md'), join(dir, 'out', 'drafts', 'link.md'));
    const file = entry === 'ABSOLUTE' ? join(dir, 'outside.md') : entry;
    await writeFile(join(dir, 'out', 'report.json'), reportWithDraft(file));
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'out/report.json', fetch: gh.fetch }, env);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('created comment 500\n');
    expect(r.stderr).toBe(`warning: skipped the draft for /promo (${file}): the path is outside the report directory\n`);
    const posted = gh.comments[0]?.body ?? '';
    expect(posted).not.toContain('TOP-SECRET');
    expect(posted).not.toContain('<pre>');
    expect(posted).toContain(`\n${NOT_SHOWN}\n`);
    expect(posted).not.toContain('copy it into');
  });

  it('prints a draft route and file from the report as plain text, so a newline cannot start a workflow command', async () => {
    const { dir, env } = await workspace();
    const file = '../out\n::stop-commands::tok\u001b[31m.md';
    await writeFile(
      join(dir, 'report.json'),
      JSON.stringify({ ...sampleReport(false), newRoutes: ['/x'], drafts: [{ route: '/x\n::error::pwned', file, drafted: 'skeleton' }] }),
    );
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, env);
    expect(r.code).toBe(0);
    // positive control: the skip warning is the line under test
    expect(r.stderr).toBe('warning: skipped the draft for /x ::error::pwned (../out ::stop-commands::tok [31m.md): the path is outside the report directory\n');
    for (const line of r.stderr.split('\n')) expect(line.startsWith('::')).toBe(false);
  });

  it('posts the comment without the draft text when the draft file is missing, and says so', async () => {
    const { dir, env } = await workspace({ report: reportWithDraft('drafts/promo.md') });
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, env);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('created comment 500\n');
    expect(r.stderr).toBe('warning: skipped the draft for /promo (drafts/promo.md): cannot read it: ENOENT\n');
    const posted = gh.comments[0]?.body ?? '';
    expect(posted).not.toContain('<pre>');
    expect(posted).toContain(`\n${NOT_SHOWN}\n`);
    expect(posted).not.toContain('copy it into');
  });

  // The report is untrusted input (D164): a draft entry may name a directory, a file too large to be a spec, or the
  // report directory itself. Each is skipped with its own reason, the comment is posted, and a normal draft beside
  // them is still read (the control that proves the skips are not a general failure).
  it('skips a draft that is a directory, is over the size limit, or is the report directory itself, and still reads a normal one', async () => {
    const { dir, env } = await workspace();
    await mkdir(join(dir, 'out', 'drafts', 'adir'), { recursive: true });
    await writeFile(join(dir, 'out', 'drafts', 'big.md'), 'x'.repeat(300_000));
    await writeFile(join(dir, 'out', 'drafts', 'promo.md'), PROMO_SPEC);
    const drafts = [
      { route: '/dir', file: 'drafts/adir', drafted: 'skeleton' },
      { route: '/big', file: 'drafts/big.md', drafted: 'skeleton' },
      { route: '/self', file: '.', drafted: 'skeleton' },
      { route: '/promo', file: 'drafts/promo.md', drafted: 'model' },
    ];
    await writeFile(join(dir, 'out', 'report.json'), JSON.stringify({ ...sampleReport(false), newRoutes: ['/dir', '/big', '/self', '/promo'], drafts }));
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'out/report.json', fetch: gh.fetch }, env);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('created comment 500\n');
    expect(r.stderr).toBe(
      [
        'warning: skipped the draft for /dir (drafts/adir): the path is not a regular file',
        'warning: skipped the draft for /big (drafts/big.md): the file is larger than 262144 bytes',
        'warning: skipped the draft for /self (.): the path is not a regular file',
        '',
      ].join('\n'),
    );
    const posted = gh.comments[0]?.body ?? '';
    expect(posted).toContain('<summary>/promo: draft spec (model)</summary>');
    expect(copiedFromPre(posted)).toBe(PROMO_SPEC.trimEnd());
    expect(posted).not.toContain('xxxxxxxxxx');
  });

  it('reads a draft of exactly the size limit (boundary control)', async () => {
    const { dir, env } = await workspace({ report: reportWithDraft('drafts/promo.md') });
    await mkdir(join(dir, 'drafts'));
    await writeFile(join(dir, 'drafts', 'promo.md'), 'x'.repeat(262_144));
    const gh = fakeGitHub();
    const r = await comment(dir, { report: 'report.json', fetch: gh.fetch }, env);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(gh.comments[0]?.body ?? '').toContain('<summary>/promo: draft spec (model)</summary>');
  });
});

/** A comparison that left one route out by `exclude` (D419). */
function comparisonWithCoverage(name = '/blog'): CompareExtras {
  const none = { rows: [], total: 0 };
  const coverage: CoverageDiff = {
    changes: [{ effect: 'less', kind: 'route', subject: '', count: 1, names: [name], cause: 'exclude' }],
    totals: { less: 1, softer: 0, narrowed: 0, more: 0, stricter: 0, neutral: 0 }, comparable: true, specsRecorded: { then: true, now: true },
    specs: [], specsTotal: 0, softened: none, ignoredNow: none,
  };
  const run = { ref: 'then', verdict: 'FAIL', coverage } as ComparedRun;
  return { runs: [run], selected: null, history: [], historyCut: false, trends: [], trendsTotal: 0 };
}

describe('smokejumper comment: what a run of the runs folder checked less', () => {
  const HEADLINE = '**This run checked less than the earlier run.** 1 route was left out by exclude.';

  /** A project whose newest run is day 9 of the group, and a stand-in for its comparison. */
  async function project(made: () => Promise<CompareExtras> = async () => comparisonWithCoverage()) {
    // no drafts: the comment would read their files and the config of the project
    const over = { drafts: [], newRoutes: [] };
    const world = await writeDays([{ day: 3, over }, { day: 9, findings: [overflow(1)], over }]);
    await writeFile(join(world.runsDir, 'latest.txt'), `${refOf(9)}\n`); // as a run leaves the runs folder
    const asked: string[] = [];
    const compare: CommentOptions['compare'] = async (_report, runDir) => {
      asked.push(runDir);
      return made();
    };
    return { ...world, compare, asked, run: world.dirs.get(9) as string, env: { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: 'octo/shop' } };
  }

  async function posted(cwd: string, report: string, env: Record<string, string>, compare: CommentOptions['compare']) {
    const gh = fakeGitHub();
    const r = await comment(cwd, { report, pr: '7', fetch: gh.fetch, ...(compare === undefined ? {} : { compare }) }, env);
    return { ...r, body: gh.comments[0]?.body ?? '' };
  }

  it('writes the headline when the report is the report.json of a run in the runs folder', async () => {
    const p = await project();
    const r = await posted(p.cwd, join(p.run, 'report.json'), p.env, p.compare);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    expect(p.asked).toEqual([p.run]);
    expect(r.body).toContain(HEADLINE);
    expect(r.body).toContain('- checked less: 1 route was left out by exclude: /blog');
  });

  // no stand-in: a wrong place would be swallowed, and would look like a run with nothing to compare with
  it('builds the comparison with the earlier run of the group the way the report page does', async () => {
    const p = await project();
    let chosen: string | undefined;
    const real: CommentOptions['compare'] = async (...args) => {
      const made = await compareBeside(...args);
      chosen = chosenRun(made)?.ref;
      return made;
    };
    const r = await posted(p.cwd, join(p.run, 'report.json'), p.env, real);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    expect(chosen).toBe(refOf(3));
  });

  // both runs of `ci.test: both` are in one folder, and the older of them is no earlier run of the other (D704)
  it('does not compare the two runs of one job with each other', async () => {
    const over = { drafts: [], newRoutes: [] };
    const world = await writeDays([{ day: 2, over }, { day: 3, over }, { day: 9, findings: [overflow(1)], over }]);
    await writeFile(join(world.runsDir, 'latest.txt'), `${refOf(9)}\n`);
    const chosen: Record<string, string | undefined> = {};
    const compare: CommentOptions['compare'] = async (...args) => {
      const made = await compareBeside(...args);
      chosen[basename(args[1])] = chosenRun(made)?.ref;
      return made;
    };
    const [specs, crawl] = [3, 9].map((day) => join(world.dirs.get(day) as string, 'report.json')) as [string, string];
    const gh = fakeGitHub();
    const r = await comment(world.cwd, { report: [specs, crawl], pr: '7', fetch: gh.fetch, compare }, { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: 'octo/shop' });

    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    expect(chosen).toEqual({ [basename(dirname(specs))]: refOf(2), [basename(dirname(crawl))]: refOf(2) });
  });

  it('redacts what the comparison says, since a comment may be public', async () => {
    const p = await project(async () => comparisonWithCoverage('http://admin:hunter2@host.test/x'));
    const r = await posted(p.cwd, join(p.run, 'report.json'), p.env, p.compare);
    expect(r.body).toContain(HEADLINE);
    expect(r.body).not.toContain('hunter2');
  });

  it.each<[string, string]>([
    ['a copy outside the runs folder', 'copy/report.json'],
    ['a file of another name in the run folder', 'other.json'],
  ])('says nothing of an earlier run for %s', async (_name, where) => {
    const p = await project();
    const file = where === 'other.json' ? join(p.run, where) : join(p.cwd, where);
    await mkdir(join(p.cwd, 'copy'), { recursive: true });
    await copyFile(join(p.run, 'report.json'), file);
    const r = await posted(p.cwd, file, p.env, p.compare);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    expect(p.asked).toEqual([]);
    expect(r.body).toContain('## smokejumper: FAIL');
    expect(r.body).not.toContain('than the earlier run');
  });

  // a run folder can be a download: its earlier runs are the ones beside it, not the ones in the runs folder a config names
  it('finds the earlier run from the folder alone, whatever runsDir the config of the project names', async () => {
    const over = { drafts: [], newRoutes: [] };
    // the earlier run checked /b too, so the comparison has something to say in the comment
    const world = await writeDays([{ day: 3, pages: [pageOf('/a', 375), pageOf('/b', 375)], over }, { day: 9, findings: [overflow(1)], over }]);
    await writeFile(join(world.runsDir, 'latest.txt'), `${refOf(9)}\n`);
    await writeFile(join(world.cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3100', runsDir: 'elsewhere' }));
    const env = { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: 'octo/shop' };
    const r = await posted(world.cwd, join(world.dirs.get(9) as string, 'report.json'), env, undefined);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    expect(r.body).toContain('**This run checked less than the earlier run.**');
  });

  it('posts the comment as before when the comparison cannot be built', async () => {
    const p = await project(async () => {
      throw new Error('the runs folder went away');
    });
    const r = await posted(p.cwd, join(p.run, 'report.json'), p.env, p.compare);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    expect(p.asked).toEqual([p.run]);
    expect(r.body).toContain('## smokejumper: FAIL');
    expect(r.body).not.toContain('than the earlier run');
  });

  it('builds the comparison of a real runs folder and posts, with nothing printed to stderr', async () => {
    const p = await project();
    const r = await posted(p.cwd, join(p.run, 'report.json'), p.env, undefined);
    expect({ code: r.code, stdout: r.stdout, stderr: r.stderr }).toEqual({ code: 0, stdout: 'created comment 500\n', stderr: '' });
  });

  it('does not fail for a config that cannot be loaded', async () => {
    const p = await project();
    await writeFile(join(p.cwd, 'smokejumper.config.yaml'), configYaml({ nonsense: true }));
    const r = await posted(p.cwd, join(p.run, 'report.json'), p.env, p.compare);
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    expect(r.body).toContain('## smokejumper: FAIL');
  });
});

describe('smokejumper comment: the specs and the crawl of one job', () => {
  const crawlReport = (gating = false): Report => {
    const base = sampleReport(gating);
    return { ...base, run: { ...base.run, id: '20261203-120500-beef', mode: 'crawl' } };
  };
  /** Many findings with long texts: one report of these alone fills a comment. */
  const huge = (report: Report): Report => ({
    ...report,
    newRoutes: Array.from({ length: 20 }, (_, i) => `/r${i}`),
    warnings: Array.from({ length: 20 }, (_, i) => `w${i} ${'long text '.repeat(40)}`),
    drafts: Array.from({ length: 20 }, (_, i) => ({ route: `/r${i}`, file: `drafts/r${i}.md`, drafted: 'skeleton' as const })),
  });

  async function two(first: Report, second: Report) {
    const { dir, env } = await workspace({ report: JSON.stringify(first) });
    await writeFile(join(dir, 'crawl.json'), JSON.stringify(second));
    return { dir, env, gh: fakeGitHub() };
  }

  it('posts one comment with the specs before the crawl, each under its heading, whatever the order of the flags', async () => {
    const { dir, env, gh } = await two(crawlReport(), sampleReport());

    const r = await comment(dir, { report: ['report.json', 'crawl.json'], fetch: gh.fetch }, env);

    expect(r).toEqual({ code: 0, stdout: 'created comment 500\n', stderr: '' });
    expect(gh.comments).toHaveLength(1);
    const body = gh.comments[0]?.body ?? '';
    expect(body.split(MARKER)).toHaveLength(2);
    expect(body.split('\n').filter((line) => /^##? (Specs|Crawl|smokejumper)/.test(line))).toEqual(['# Specs', '## smokejumper: FAIL', '# Crawl', '## smokejumper: PASS']);
    expect(body.startsWith(`${MARKER}\n# Specs\n`)).toBe(true);
    expect(body.indexOf('20261203-120000-abcd')).toBeLessThan(body.indexOf('20261203-120500-beef'));
  });

  it('keeps both verdicts and both ends when each report would fill the comment', async () => {
    const { dir, env, gh } = await two(huge(sampleReport()), huge(crawlReport(true)));
    await mkdir(join(dir, 'drafts'));
    for (let i = 0; i < 20; i += 1) await writeFile(join(dir, `drafts/r${i}.md`), 'a line of a draft\n'.repeat(430));

    expect((await comment(dir, { report: ['report.json', 'crawl.json'], fetch: gh.fetch }, env)).code).toBe(0);

    const body = gh.comments[0]?.body ?? '';
    expect(body.length).toBeGreaterThan(40_000);
    expect(body.length).toBeLessThan(65_000);
    expect(body.match(/^## smokejumper: FAIL$/gm)).toHaveLength(2);
    expect(body.match(/<pre>/g)?.length).toBe(body.match(/<\/pre>/g)?.length);
    expect(body.match(/_\(truncated: the full report lists everything\)_/g)).toHaveLength(2);
  });

  it('is the same text for one report, given as one or as a list of one', async () => {
    const { dir, env } = await workspace();
    const [plain, listed] = [fakeGitHub(), fakeGitHub()];
    await comment(dir, { report: 'report.json', fetch: plain.fetch }, env);
    await comment(dir, { report: ['report.json'], fetch: listed.fetch }, env);
    expect(listed.comments[0]?.body).toBe(plain.comments[0]?.body);
    expect(listed.comments[0]?.body).not.toContain('# Specs');
  });

  it('posts nothing when the second report cannot be read', async () => {
    const { dir, env, gh } = await two(sampleReport(), crawlReport());
    const r = await comment(dir, { report: ['report.json', 'gone.json'], fetch: gh.fetch }, env);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('cannot read');
    expect(gh.calls).toEqual([]);
  });

  it.each([
    ['crawl', 'report.json', ['# Specs', '## smokejumper: FAIL', '# Crawl']],
    ['specs', 'crawl.json', ['# Specs', '# Crawl', '## smokejumper: PASS']],
  ])('says that the %s wrote no report, so that the other part does not stand for both', async (missing, report, headings) => {
    const { dir, env, gh } = await two(sampleReport(), crawlReport());

    expect((await comment(dir, { report: [report], missing, fetch: gh.fetch }, env)).code).toBe(0);

    const body = gh.comments[0]?.body ?? '';
    expect(body.split('\n').filter((line) => /^##? (Specs|Crawl|smokejumper)/.test(line))).toEqual(headings);
    expect(body).toContain('\nNo result: this part of the job ended before it wrote a report. The log of the job says why.\n');
    expect(body.split(MARKER)).toHaveLength(2);
  });

  it.each([
    [{ report: ['report.json'], missing: 'both' }, '--missing must be one of specs, crawl (got "both")'],
    [{ report: ['report.json', 'crawl.json'], missing: 'crawl' }, '--missing goes with one --report: the part that is not missing'],
    [{ report: ['report.json'], missing: 'specs' }, '--missing says specs, and report.json is a run of the specs'],
  ])('refuses %j', async (options, message) => {
    const { dir, env, gh } = await two(sampleReport(), crawlReport());
    expect(await comment(dir, { ...options, fetch: gh.fetch }, env)).toEqual({ code: 2, stdout: '', stderr: `error: ${message}\n` });
    expect(gh.calls).toEqual([]);
  });

  it('refuses a third report', async () => {
    const { dir, env, gh } = await two(sampleReport(), crawlReport());
    const r = await comment(dir, { report: ['report.json', 'crawl.json', 'report.json'], fetch: gh.fetch }, env);
    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: --report can be given twice at most (the specs and the crawl of one job)\n' });
    expect(gh.calls).toEqual([]);
  });

  it('takes the flag twice on the command line', async () => {
    const { dir, env } = await two(sampleReport(), crawlReport());
    const f = fakeIo(dir, { ...env, GITHUB_TOKEN: '' });
    expect(await programWith(register, f.io).run(['comment', '--report', 'report.json', '--report', 'gone.json'])).toBe(2);
    expect(f.stderr()).toContain('gone.json');
  });
});
