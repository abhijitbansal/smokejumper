// `smokejumper ci` on an app with a login (0.10.0), through the built command: the app sends every page to /login until the sign-in
// script of the config has signed in with the two variables that it names.
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { commitAll, git, scrubGitEnv } from './git-repo';
import { configYaml, page, runCli, tempProject } from './helpers';

scrubGitEnv();

const EMAIL = 'ci@example.test';
const PASSWORD = 'not-a-secret-1';
const SESSION = createHash('sha256').update(PASSWORD).digest('hex');
const LOGIN = page(
  '<form method="post" action="/session"><label>Email <input name="email" type="email" autocomplete="username"></label><label>Password <input name="password" type="password" autocomplete="current-password"></label><button>Sign in</button></form>',
  '',
  'Sign in',
);
const signedIn = (body: string, title: string) => page(`${body}<nav><a href="/">Home</a> <a href="/account">Account</a></nav>`, '', title);
const SCRIPT = `export default async ({ page, baseURL }) => {
  await page.goto(baseURL + '/login');
  await page.getByLabel('Email').fill(process.env.APP_EMAIL);
  await page.getByLabel('Password').fill(process.env.APP_PASSWORD);
  await page.getByRole('button').click();
  await page.waitForURL((url) => url.pathname === '/', { timeout: 2000 });
};
`;

const send = (res: ServerResponse, html: string): void => void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
const go = (res: ServerResponse, to: string, cookie?: string): void => void res.writeHead(302, { location: to, ...(cookie ? { 'set-cookie': cookie } : {}) }).end();
/** The page of the account shows both values as text, which a saved run must not keep. */
const guarded = (html: string) => (req: IncomingMessage, res: ServerResponse) => (req.headers.cookie?.includes(`session=${SESSION}`) ? send(res, html) : go(res, '/login'));
async function bodyOf(req: IncomingMessage): Promise<URLSearchParams> {
  let text = '';
  for await (const chunk of req) text += String(chunk);
  return new URLSearchParams(text);
}

const AUTH = { user: { storageState: '.auth/user.json', setup: 'auth.setup.mjs', env: ['APP_EMAIL', 'APP_PASSWORD'] } };
const GIVEN = { APP_EMAIL: EMAIL, APP_PASSWORD: PASSWORD };

async function ci(cwd: string, env: Record<string, string>, args: string[] = []) {
  const r = await runCli(['ci', '--json', ...args], { cwd, env: { SMOKEJUMPER_API_KEY: '', GITHUB_BASE_REF: '', GITHUB_ACTIONS: '', HOME: cwd, SMOKEJUMPER_LOG_DIR: join(cwd, 'logs'), ...env } });
  const result = JSON.parse(r.stdout) as { exitCode: number; verdict: number; runs: Array<{ mode: string; dir: string; report: string; exitCode: number }> };
  const reports = await Promise.all(result.runs.map(async (run) => JSON.parse(await readFile(run.report, 'utf8'))));
  return { ...r, result, reports };
}
const routes = (report: { pages: Array<{ route: string }> }) => [...new Set(report.pages.map((p) => p.route))].sort();
const pageFindings = (report: { findings: Array<{ source: string; message: string }> }) => report.findings.filter((f) => f.source === 'page').map((f) => f.message);

/** Every file of the project as text. What a zip holds is packed, so this says nothing of a trace. */
async function textOfFiles(dir: string): Promise<string> {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
  return (await Promise.all(files.map((f) => readFile(join(f.parentPath, f.name), 'latin1')))).join('\n');
}

describe('smokejumper ci on an app with a login', () => {
  let app: TestServer;
  beforeAll(async () => {
    app = await startServer({
      routes: {
        '/': guarded(signedIn('<h1>Home</h1><p>Welcome back.</p>', 'Home')),
        '/account': guarded(signedIn(`<h1>Account</h1><p>${EMAIL}</p><p>${PASSWORD}</p>`, 'Account')),
        '/login': (_req, res) => send(res, LOGIN),
        '/session': async (req, res) => {
          const form = await bodyOf(req);
          if (form.get('email') === EMAIL && form.get('password') === PASSWORD) return go(res, '/', `session=${SESSION}; Path=/; HttpOnly; SameSite=Lax`);
          go(res, '/login');
        },
      },
    });
  });
  afterAll(() => app.close());

  const project = (settings: Record<string, unknown> = {}, files: Record<string, string> = {}) =>
    tempProject({
      'smokejumper.config.yaml': configYaml({ baseURL: app.url, viewports: [1440], auth: AUTH, crawl: { auth: 'user' }, ...settings, ci: { app: { url: app.url }, scope: 'all', ...(settings.ci as object) } }),
      'auth.setup.mjs': SCRIPT,
      ...files,
    });

  it('checks the pages behind the login with the two variables, and keeps neither value', async () => {
    const cwd = await project();

    const r = await ci(cwd, GIVEN);

    expect(r.code, r.stderr).toBe(0);
    expect(routes(r.reports[0])).toEqual(['/', '/account']);
    expect(r.reports[0].run.crawlAuth).toBe('user');
    const saved = await textOfFiles(cwd);
    // the page of the account was saved, so that its text could have held them
    expect(saved).toContain('REDACTED');
    for (const value of [EMAIL, PASSWORD]) expect(saved + r.stdout + r.stderr).not.toContain(value);
  });

  it('fails before the browser starts when a secret does not exist, with the gate off too, and says what to do on GitHub', async () => {
    const cwd = await project({ ci: { gate: false } });

    const r = await ci(cwd, { ...GIVEN, APP_PASSWORD: '', GITHUB_ACTIONS: 'true' });

    expect(r.result).toEqual({ exitCode: 2, verdict: 2, test: 'crawl', runs: [] });
    expect(r.stderr).toContain(
      'sign-in "user" needs APP_PASSWORD, which is not set. Give it to the step of the Action under env (APP_PASSWORD: ${{ secrets.APP_PASSWORD }}) and create the secret with: gh secret set APP_PASSWORD',
    );
    expect(r.stderr).not.toContain('unexpected failure');
    expect(r.stderr).not.toContain(EMAIL);
  });

  it('fails the same way for a spec that signs in', async () => {
    const cwd = await project({ crawl: {} }, { 'smokejumper/specs/account.md': '---\nroute: /account\npurpose: test\nstatus: approved\nauth: user\n---\n' });

    const r = await ci(cwd, { APP_EMAIL: EMAIL });

    expect(r.result).toEqual({ exitCode: 2, verdict: 2, test: 'specs', runs: [] });
    expect(r.stderr).toContain('sign-in "user" needs APP_PASSWORD, which is not set');
  });

  it('says that the sign-in failed, in which script and where, for a wrong password', async () => {
    const r = await ci(await project({ ci: { gate: false } }), { ...GIVEN, APP_PASSWORD: 'wrong-password-9' });

    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/error: sign-in "user" failed in auth\.setup\.mjs: page\.waitForURL: Timeout 2000ms exceeded\.?; the browser was at \/login\n/);
    expect(r.stderr).not.toContain('unexpected failure');
    expect(r.stderr).not.toContain('wrong-password-9');
  });

  it('names crawl.auth when the config has a sign-in that the crawl does not use', async () => {
    const r = await ci(await project({ crawl: {} }), GIVEN);

    expect(pageFindings(r.reports[0])).toEqual([expect.stringContaining('(set crawl.auth: user in the config)')]);
  });

  // the app gets the variables too, so that it can make the account: without them it would be the first to fail
  it.each([
    ['the crawl', {}, {}],
    ['a spec', { crawl: {} }, { 'smokejumper/specs/account.md': '---\nroute: /account\npurpose: test\nstatus: approved\nauth: user\n---\n' }],
  ])('names the missing variable of %s before it starts the app', async (_what, settings, files) => {
    const cwd = await project({ ...settings, ci: { app: { url: app.url, start: 'touch started; exit 1' } } }, files);

    const r = await ci(cwd, { ...GIVEN, APP_PASSWORD: '' });

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('sign-in "user" needs APP_PASSWORD, which is not set');
    expect(await readdir(cwd)).not.toContain('started');
  });

  describe('what the job is told of the sign-in', () => {
    /** The output `signed-in` of the step. */
    async function told(cwd: string, env: Record<string, string>): Promise<string | undefined> {
      const output = join(cwd, 'output.txt');
      await ci(cwd, { ...env, GITHUB_OUTPUT: output, GITHUB_WORKSPACE: cwd });
      return /^signed-in=(.*)$/m.exec(await readFile(output, 'utf8'))?.[1];
    }

    it('is the crawl that signed in', async () => {
      expect(await told(await project(), GIVEN)).toBe('crawl');
    });

    it('is none for an app behind basic auth with no sign-in of its own', async () => {
      const open = await startServer({ routes: { '/': (_req, res) => send(res, page('<h1>Shop</h1>', '', 'Shop')) } });
      try {
        const http = { credentials: { username: 'preview', password: 'not-a-secret-2' } };
        expect(await told(await project({ baseURL: open.url, auth: {}, crawl: {}, http, ci: { app: { url: open.url } } }), {})).toBe('none');
      } finally {
        await open.close();
      }
    });

    // the pages of the account that were read before the run stopped are in its partial report
    it('is the specs also when the run stopped after a signed-in page', async () => {
      const spec = (route: string, auth: string) => `---\nroute: ${route}\npurpose: test\nviewports: [1440]\nstatus: approved\nauth: ${auth}\n---\n`;
      const cwd = await project(
        { crawl: {}, concurrency: 1, auth: { ...AUTH, gone: { storageState: '.auth/gone.json' } } },
        { 'smokejumper/specs/a-account.md': spec('/account', 'user'), 'smokejumper/specs/b-home.md': spec('/', 'gone') },
      );
      expect(await told(cwd, GIVEN)).toBe('specs');
    });
  });

  // the Action uploads the crawl and holds the specs back, so the files of the crawl must quote nothing of them
  it('does not compare the crawl of both with the signed-in specs of the same job, and does with the job before', async () => {
    const cwd = await project(
      { crawl: {}, ci: { test: 'both', gate: false } },
      { 'smokejumper/specs/account.md': '---\nroute: /account\npurpose: test\nviewports: [1440]\nstatus: approved\nauth: user\n---\n' },
    );
    const env = { ...GIVEN, SMOKEJUMPER_RUN_ID: 'pr-7' };

    const before = await ci(cwd, env);
    const now = await ci(cwd, env);

    const comparedWith = (r: typeof now) => r.reports.map((report) => report.analysisStats.comparedWith);
    const refs = (r: typeof now) => r.result.runs.map((run) => `pr-7/${basename(run.dir)}`);
    expect(comparedWith(before)).toEqual([undefined, undefined]);
    // either run of that job: two that start in the same second have no fixed order
    expect(refs(before)).toContain(comparedWith(now)[1]);
    expect(await textOfFiles(before.result.runs[1]!.dir)).not.toContain(basename(before.result.runs[0]!.dir));
  });

  describe('when GitHub gives the run no secrets', () => {
    const FROM = { fork: 'someone/app', own: 'me/app' };
    /** The environment of a pull request whose head is in that repository, with no login. */
    async function pullFrom(cwd: string, head: keyof typeof FROM, over: Record<string, string> = {}): Promise<Record<string, string>> {
      const path = join(cwd, '..', `${basename(cwd)}-event.json`);
      await writeFile(path, JSON.stringify({ pull_request: { head: { repo: { full_name: FROM[head] } }, base: { repo: { full_name: 'me/app' } } } }));
      return { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'pull_request', GITHUB_ACTOR: 'someone', GITHUB_EVENT_PATH: path, APP_EMAIL: '', APP_PASSWORD: '', ...over };
    }
    const spec = (route: string, rest = '') => `---\nroute: ${route}\npurpose: test\nviewports: [1440]\nstatus: approved\n${rest}---\n`;
    const SIGNED = 'auth: user\n';
    const NOTE = 'signed-in pages were not checked, because GitHub gives this pull request no secrets';
    const summaryOf = (r: Awaited<ReturnType<typeof ci>>, run = 0) => readFile(join(r.result.runs[run]!.dir, 'summary.md'), 'utf8');

    it('checks the login page in place of an app behind it, and says what it did not check', async () => {
      const cwd = await project();

      const r = await ci(cwd, await pullFrom(cwd, 'fork'));

      expect(r.code, r.stderr).toBe(0);
      expect(routes(r.reports[0])).toEqual(['/login']);
      expect(pageFindings(r.reports[0])).toEqual([]);
      expect(r.reports[0].run).not.toHaveProperty('crawlAuth');
      expect(r.reports[0].run.ci.withheld).toEqual({ why: 'fork', signIns: ['user'], specs: [], more: 0 });
      expect(await summaryOf(r)).toContain(NOTE);
      expect(r.stderr).toContain('ci: GitHub gives a pull request from a fork no secrets, so what needs the sign-in user is left out\n');
    });

    it('signs in for a fork that has both variables (control)', async () => {
      const cwd = await project();

      const r = await ci(cwd, await pullFrom(cwd, 'fork', GIVEN));

      expect(r.reports[0].run.crawlAuth).toBe('user');
      expect(r.reports[0].run.ci).not.toHaveProperty('withheld');
    });

    it('fails a branch of the same repository for the same missing variables (control)', async () => {
      const cwd = await project();

      const r = await ci(cwd, await pullFrom(cwd, 'own'));

      expect(r.code).toBe(2);
      expect(r.stderr).toContain('sign-in "user" needs APP_EMAIL and APP_PASSWORD, which are not set');
    });

    it('never asks for the page of a spec that signs in, and checks the public ones', async () => {
      const open = await startServer({
        routes: {
          '/': (_req, res) => send(res, page('<h1>Shop</h1><a href="/about">About</a> <a href="/account">Account</a>', '', 'Shop')),
          '/about': (_req, res) => send(res, page('<h1>About</h1><a href="/">Shop</a>', '', 'About')),
          '/account': (_req, res) => go(res, '/'),
        },
      });
      try {
        const cwd = await project({ baseURL: open.url, crawl: {}, ci: { app: { url: open.url }, test: 'crawl' } }, { 'smokejumper/specs/account.md': spec('/account', SIGNED) });

        const r = await ci(cwd, await pullFrom(cwd, 'fork'));

        expect(routes(r.reports[0])).toEqual(['/', '/about']);
        // neither the crawl nor the check of the links asks for it
        expect(open.requests.map((request) => request.url)).not.toContain('/account');
        expect(r.reports[0].run.ci.withheld).toEqual({ why: 'fork', signIns: ['user'], specs: ['account'], more: 0 });
        expect(r.reports[0].run.asked.specs.map((s: { id: string; run: string }) => [s.id, s.run])).toEqual([['account', 'not-chosen']]);
      } finally {
        await open.close();
      }
    });

    it.each([
      ['fork', 0, []],
      // with its login the app answers 200, so here the 403 is a fault
      ['signed in', 1, ['Link to /admin returns 403']],
    ])('takes a link that answers 403 for a page behind the login, and for a fault only when signed in: %s', async (who, code, broken) => {
      const open = await startServer({
        routes: {
          '/': (_req, res) => send(res, page('<h1>Shop</h1><a href="/admin">Admin</a>', '', 'Shop')),
          '/admin': (_req, res) => void res.writeHead(403, { 'content-type': 'text/html' }).end(page('<h1>No</h1>', '', 'No')),
          '/login': (_req, res) => send(res, LOGIN),
          '/session': (_req, res) => go(res, '/'),
        },
      });
      try {
        const cwd = await project({ baseURL: open.url, auth: { user: { ...AUTH.user, setup: 'none.mjs' } }, ci: { app: { url: open.url } } }, { 'none.mjs': 'export default async () => {};' });

        const r = await ci(cwd, await pullFrom(cwd, 'fork', who === 'fork' ? {} : GIVEN));

        expect(r.code, r.stderr).toBe(code);
        expect(r.reports[0].findings.filter((f: { source: string }) => f.source === 'broken-links').map((f: { message: string }) => f.message)).toEqual(broken);
      } finally {
        await open.close();
      }
    });

    it.each([
      ['the server', (to: string) => (_req: unknown, res: ServerResponse) => go(res, to)],
      ['a script', (to: string) => (_req: unknown, res: ServerResponse) => send(res, page(`<h1>App</h1><script>location.replace('${to}')</script>`, '', 'App'))],
    ])('ends with 2 and the reason when %s sends the start page to a login on another origin', async (_who, answer) => {
      const provider = await startServer({ routes: { '/authorize': (_req, res) => send(res, page('<h1>Sign in</h1>', '', 'Sign in')) } });
      const hosted = await startServer({ routes: { '/': answer(`${provider.url}/authorize?state=abc`) } });
      try {
        const cwd = await project({ baseURL: hosted.url, ci: { gate: false, app: { url: hosted.url } } });

        const r = await ci(cwd, await pullFrom(cwd, 'fork'));

        expect(r.code, r.stderr).toBe(2);
        expect(r.stderr).toContain('so what needs the sign-in user is left out\n');
        expect(r.stderr).toContain(`cannot crawl ${hosted.url}/: without the sign-in it goes to ${provider.url}/authorize, so there is no page to check`);
        expect(r.stderr).not.toContain('state=abc');
      } finally {
        await Promise.all([hosted.close(), provider.close()]);
      }
    });

    it('does only the crawl of both when exclude leaves out the one spec that needs no sign-in', async () => {
      const cwd = await project({ exclude: ['/promo'], ci: { test: 'both' } }, { 'smokejumper/specs/account.md': spec('/account', SIGNED), 'smokejumper/specs/promo.md': spec('/promo') });

      const r = await ci(cwd, await pullFrom(cwd, 'fork'));

      expect(r.code, r.stderr).toBe(0);
      expect(r.result.runs.map((run) => run.mode)).toEqual(['crawl']);
    });

    it('runs the specs that need no sign-in, and names the others', async () => {
      const cwd = await project({ crawl: {} }, { 'smokejumper/specs/login.md': spec('/login'), 'smokejumper/specs/account.md': spec('/account', SIGNED) });

      const r = await ci(cwd, await pullFrom(cwd, 'fork'));

      expect(r.code, r.stderr).toBe(0);
      expect(r.result.runs.map((run) => run.mode)).toEqual(['run']);
      expect(routes(r.reports[0])).toEqual(['/login']);
      expect(r.reports[0].run.ci.withheld.specs).toEqual(['account']);
      expect(await summaryOf(r)).toContain('1 spec that needs a sign-in did not run, because GitHub gives this pull request no secrets');
    });

    it('fails when every spec needs one and no crawl was asked for, with the command for Dependabot', async () => {
      const cwd = await project({ crawl: {}, ci: { gate: false } }, { 'smokejumper/specs/account.md': spec('/account', SIGNED) });

      const r = await ci(cwd, await pullFrom(cwd, 'own', { GITHUB_ACTOR: 'dependabot[bot]' }));

      expect(r.result).toEqual({ exitCode: 2, verdict: 2, test: 'specs', runs: [] });
      expect(r.stderr).toContain('error: every spec needs a sign-in, and GitHub gives this pull request no secrets, so nothing could be tested\n');
      expect(r.stderr).toContain('Dependabot has secrets of its own: gh secret set APP_EMAIL --app dependabot && gh secret set APP_PASSWORD --app dependabot\n');
    });

    it('does only the crawl of both when every spec needs one, and does not say that the specs broke', async () => {
      const cwd = await project({ ci: { test: 'both' } }, { 'smokejumper/specs/account.md': spec('/account', SIGNED) });
      const output = join(cwd, 'output.txt');

      const r = await ci(cwd, await pullFrom(cwd, 'fork', { GITHUB_OUTPUT: output, GITHUB_WORKSPACE: cwd }));

      expect(r.code, r.stderr).toBe(0);
      expect(r.result.runs.map((run) => run.mode)).toEqual(['crawl']);
      expect(r.reports[0].run.ci.withheld.specs).toEqual(['account']);
      expect(await readFile(output, 'utf8')).not.toContain('missing=');
    });

    it('passes when the change affects only specs that need one, and says that nothing was tested', async () => {
      const cwd = await project({ crawl: {}, ci: { scope: 'changed' } }, {
        'smokejumper/specs/account.md': spec('/account', `${SIGNED}sources:\n  - src/account.txt\n`),
        'smokejumper/specs/login.md': spec('/login', 'sources:\n  - src/login.txt\n'),
        'src/account.txt': 'one\n',
        'src/login.txt': 'one\n',
        '.gitignore': '.smokejumper/\nlogs/\n',
      });
      git(cwd, 'init', '-q', '-b', 'main');
      commitAll(cwd, 'base');
      git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
      await writeFile(join(cwd, 'src/account.txt'), 'two\n');
      commitAll(cwd, 'change');

      const r = await ci(cwd, await pullFrom(cwd, 'fork', { GITHUB_BASE_REF: 'main' }));

      expect(r.code, r.stderr).toBe(0);
      expect(r.reports[0].pages).toEqual([]);
      expect(r.stderr).toContain('smokejumper PASS (exit 0): nothing was tested: every spec affected by origin/main...HEAD needs a sign-in\n');
      expect(r.stderr).not.toContain('no specs affected');
      expect(await summaryOf(r)).toContain('nothing was tested: the specs this change affects need a sign-in, and GitHub gives this pull request no secrets');
    });
  });
});
