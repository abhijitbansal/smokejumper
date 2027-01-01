// `smokejumper ci` on an app with a login (0.10.0), through the built command: the app sends every page to /login until the sign-in
// script of the config has signed in with the two variables that it names.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, page, runCli, tempProject } from './helpers';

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

/** Every file of the project but the sign-in state itself, whose cookie is no value of a variable. */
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
});
