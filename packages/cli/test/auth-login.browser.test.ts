// `auth login` in a real browser. The shared headless browser stands in for the window, and `untilDone` plays the
// person: it drives the page it is given and closes it. No test opens a visible window.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Page } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { refusalSentence } from '../src/auth/verify';
import { WINDOW_OPENED } from '../src/auth/window';
import { runAuthLogin, type AuthOptions } from '../src/commands/auth';
import { fakeIo, type FakeIo } from './fake-io';
import { configYaml } from './helpers';

const MARKER = 'SJ-MARKER-7f3a9c';
const OLD = '{"old":true}';

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

/** A page that signs in: the cookie of the response, a localStorage entry and an IndexedDB database, then the title. */
const signsIn = (cookie: string): RouteHandler =>
  respond.cookie(
    cookie,
    cookie === 'sid' ? MARKER : `${MARKER}-other`,
    respond.html(`<script>
      localStorage.setItem('theme', '${MARKER}');
      indexedDB.open('sj-db').onsuccess = () => { document.title = 'done'; };
    </script>`),
  );

async function startApp(): Promise<TestServer> {
  const server = await startServer({
    routes: {
      '/app': (req, res) =>
        (req.headers.cookie?.includes(`sid=${MARKER}`) ? respond.html('<h1>app</h1>') : respond.redirect('/login'))(req, res),
      '/login': respond.html('<h1>sign in</h1>'),
      '/sign-in': signsIn('sid'),
      '/else': signsIn('other'),
    },
  });
  servers.push(server);
  return server;
}

async function project(server: TestServer, more: Record<string, unknown> = {}): Promise<string> {
  const cwd = await makeTempDir('sj-auth-');
  await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: `${server.url}/app`, auth: { user: { storageState: '.auth/user.json' } }, ...more }));
  return cwd;
}

const visit = async (page: Page, url: string): Promise<void> => {
  await page.goto(url);
  await page.waitForFunction(() => document.title === 'done');
};

/** Runs the command with `person` driving the window; counts how often the window's browser is closed. */
async function login(cwd: string, person: (page: Page) => Promise<void>, options: AuthOptions = {}) {
  // CI empty: a person's display, which the window of `auth login` needs (fakeIo sets CI like a GitHub runner)
  const f: FakeIo = fakeIo(cwd, { CI: '' });
  f.io.platform = 'darwin';
  let closes = 0;
  const openWindow = async () => {
    const browser = await connectBrowser();
    const close = browser.close.bind(browser);
    browser.close = async () => {
      closes += 1;
      await close();
    };
    return browser;
  };
  const untilDone = async (page: Page): Promise<void> => {
    await person(page);
    // `auth login` opens the page and waits only until its document arrives. Playwright 1.64.1 sometimes never answers a close that
    // is asked for in that moment (8 of 916 tries on one slow processor, 0 of 969 once the page had loaded), and no person is that fast
    await page.waitForLoadState('load');
    await page.close();
  };
  const code = await runAuthLogin('user', options, f.io, { openWindow, untilDone, launch: () => connectBrowser() });
  return { code, f, closes: () => closes };
}

const saved = async (cwd: string) => JSON.parse(await readFile(join(cwd, '.auth', 'user.json'), 'utf8'));

async function withOldState(cwd: string): Promise<string> {
  const file = join(cwd, '.auth', 'user.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, OLD);
  return file;
}

describe('auth login', () => {
  it('saves what the person signed in to, cut to the kept origin, IndexedDB included', async () => {
    const server = await startApp();
    const cwd = await project(server);

    const { code, f, closes } = await login(cwd, async (page) => {
      await visit(page, `${server.url}/sign-in`);
      await visit(page, `http://localhost:${server.port}/else`);
    });

    expect(code).toBe(0);
    expect(f.stdout()).toBe(
      `saved auth state "user" to .auth/user.json: 1 cookie, 1 origin with localStorage (kept origins: ${server.url})\n`,
    );
    const state = await saved(cwd);
    expect(state.cookies.map((c: { name: string }) => c.name)).toEqual(['sid']);
    expect(state.origins.map((o: { origin: string }) => o.origin)).toEqual([server.url]);
    expect(state.origins[0].localStorage).toEqual([{ name: 'theme', value: MARKER }]);
    expect(state.origins[0].indexedDB.map((d: { name: string }) => d.name)).toEqual(['sj-db']);
    expect(JSON.stringify(state)).not.toContain(`${MARKER}-other`);
    expect((await stat(join(cwd, '.auth', 'user.json'))).mode & 0o777).toBe(0o600);
    expect(f.stderr()).toBe(`${WINDOW_OPENED}\n`);
    expect(f.stdout() + f.stderr()).not.toContain(MARKER);
    expect(closes()).toBe(1);
  });

  it('--origin keeps the second origin too', async () => {
    const server = await startApp();
    const cwd = await project(server);
    const second = `http://localhost:${server.port}`;

    const { code, f } = await login(
      cwd,
      async (page) => {
        await visit(page, `${server.url}/sign-in`);
        await visit(page, `${second}/else`);
      },
      { origin: [second] },
    );

    expect(code).toBe(0);
    expect((await saved(cwd)).cookies.map((c: { name: string }) => c.name).sort()).toEqual(['other', 'sid']);
    expect(f.stdout()).toContain(`(kept origins: ${server.url}, ${second})\n`);
  });

  it('a window closed without a sign-in saves nothing and leaves the existing file', async () => {
    const server = await startApp();
    const cwd = await project(server);
    const file = await withOldState(cwd);

    const { code, f } = await login(cwd, async () => {});

    expect(code).toBe(1);
    expect(f.stderr()).toBe(
      `${WINDOW_OPENED}\nerror: no cookies or localStorage for ${server.url} when the window closed: sign in before you close it; nothing saved\n`,
    );
    expect(await readFile(file, 'utf8')).toBe(OLD);
  });

  it('a sign-in that does not get in is refused', async () => {
    const server = await startApp();
    const cwd = await project(server);

    const { code, f } = await login(cwd, async (page) => {
      await page.goto(`${server.url}/login`);
      await page.evaluate(() => localStorage.setItem('seen', '1'));
    });

    expect(code).toBe(1);
    expect(f.stderr()).toBe(
      `${WINDOW_OPENED}\nerror: ${refusalSentence('window', 'login', server.url)}; nothing saved\n`,
    );
    await expect(stat(join(cwd, '.auth', 'user.json'))).rejects.toThrow('ENOENT');
  });

  it('the http access of a page pass applies in the window', async () => {
    const server = await startApp();
    const cwd = await project(server, { http: { headers: { 'x-bypass': 'k1' } } });

    await login(cwd, async (page) => visit(page, `${server.url}/sign-in`));

    expect(server.requests.filter((r) => r.url === '/sign-in').map((r) => r.headers['x-bypass'])).toEqual(['k1']);
  });
});
