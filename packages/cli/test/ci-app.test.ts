// The app of a CI job (`ci.app`): started, waited for and always stopped, with every process it started. What it printed is shown when
// it does not come up, with the secrets masked and nothing in it that GitHub would read as a command.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { createServer as createSocketServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { openApp, type RunningApp } from '../src/ci/app';
import type { AppPlan } from '../src/ci/settings';

const HERE = dirname(fileURLToPath(import.meta.url));

/** A server that answers `STATUS` (200 when not set) and, with `CHILD=1`, is the child of the process that was started. */
const APP = `
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
if (process.env.CHILD === '1') {
  spawn(process.execPath, [process.argv[1]], { stdio: 'inherit', env: { ...process.env, CHILD: '0' } });
  setInterval(() => {}, 1000);
} else {
  if (process.env.STUBBORN === '1') process.on('SIGTERM', () => {});
  createServer((req, res) => { res.statusCode = Number(process.env.STATUS ?? 200); res.end('ok'); }).listen(Number(process.env.PORT), '127.0.0.1', () => console.log('listening'));
}
`;

const running: RunningApp[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const app of running.splice(0)) await app.stop();
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
});

function freePort(): Promise<number> {
  return new Promise((done) => {
    const server = createSocketServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => done(port));
    });
  });
}

/** Whether a new server can take the port. */
const isFree = (port: number): Promise<boolean> =>
  new Promise((done) => {
    const server = createSocketServer();
    server.once('error', () => done(false));
    server.listen(port, '127.0.0.1', () => server.close(() => done(true)));
  });

const isProcess = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
};

async function eventually(what: () => Promise<boolean> | boolean, ms = 15_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await what()) return true;
    await new Promise((done) => setTimeout(done, 50));
  }
  return false;
}

async function listening(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler as never);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
}

interface Given {
  plan: AppPlan;
  url: string;
  waitSeconds?: number;
  headers?: Record<string, string>;
  cwd?: string;
  env?: Record<string, string>;
  mask?: (text: string) => string;
}

async function open(given: Given) {
  const said: string[] = [];
  const opened = await openApp({
    waitSeconds: 60, headers: {}, cwd: HERE, mask: (text) => text, say: (line) => said.push(line), pollMs: 50, ...given,
    env: { PATH: process.env.PATH ?? '', ...given.env },
  });
  if (!('error' in opened)) running.push(opened);
  return { opened, said, error: 'error' in opened ? opened.error : undefined };
}

async function appFolder(): Promise<{ cwd: string; port: number; url: string }> {
  const cwd = await makeTempDir('sj-ci-app-');
  await writeFile(join(cwd, 'app.mjs'), APP);
  const port = await freePort();
  return { cwd, port, url: `http://127.0.0.1:${port}/` };
}

const NODE = JSON.stringify(process.execPath);

describe('openApp: a command', () => {
  it('waits for the app, and stop ends it with the process it started, so the port is free', async () => {
    const { cwd, port, url } = await appFolder();
    const { opened, error } = await open({ plan: { kind: 'start', command: `${NODE} app.mjs` }, url, cwd, env: { PORT: String(port), CHILD: '1' } });
    expect(error).toBeUndefined();
    expect((await fetch(url)).status).toBe(200);

    await (opened as RunningApp).stop();

    expect(await isFree(port)).toBe(true);
  });

  it('runs the command in a shell, which fills in its own variables', async () => {
    const { cwd, port, url } = await appFolder();
    const { error } = await open({ plan: { kind: 'start', command: `true && PORT=$APP_PORT ${NODE} app.mjs` }, url, cwd, env: { APP_PORT: String(port) } });
    expect(error).toBeUndefined();
  });

  it('goes on waiting when the command ends well and leaves the app behind it', async () => {
    const { cwd, port, url } = await appFolder();
    const { opened, error } = await open({ plan: { kind: 'start', command: `${NODE} app.mjs &` }, url, cwd, env: { PORT: String(port) } });
    expect(error).toBeUndefined();
    await (opened as RunningApp).stop();
    expect(await isFree(port)).toBe(true);
  });

  // the wait of this test would be five minutes
  it('gives up at once when the command fails, with its exit code and what it printed', async () => {
    const { cwd, url } = await appFolder();
    const { error, said } = await open({ plan: { kind: 'start', command: 'echo no such script; exit 3' }, url, cwd, waitSeconds: 300 });
    expect(error).toBe(`the command in ci.app.start ended with exit code 3 before ${url} answered`);
    expect(said).toContain('no such script');
  });

  it('gives up when the time is over, with the last status and the last 50 lines, masked', async () => {
    const { cwd, port, url } = await appFolder();
    const command = `for i in $(seq 1 70); do echo "line $i"; done; echo "key is key-1"; ${NODE} app.mjs`;
    const { error, said } = await open({
      plan: { kind: 'start', command }, url, cwd, waitSeconds: 5, env: { PORT: String(port), STATUS: '500' }, mask: (text) => text.replaceAll('key-1', '[masked]'),
    });
    expect(error).toBe(`${url} did not answer 2xx or 3xx within 5 s (last status: 500)`);
    const lines = said.filter((line) => /^(line|key|listening)/.test(line));
    expect(lines).toHaveLength(50);
    expect(lines.slice(0, 1)).toEqual(['line 23']);
    expect(lines.slice(-2)).toEqual(['key is [masked]', 'listening']);
    expect(await isFree(port)).toBe(true);
  });

  it.each([
    ['a line that starts with ::', "printf '::error::owned\\n'; exit 1"],
    ['one that hides it behind a carriage return', "printf 'x\\r::error::owned\\n'; exit 1"],
    ['the older form, anywhere in a line', "echo 'x ##[set-output name=report;]owned'; exit 1"],
  ])('prints nothing that GitHub reads as a command from %s', async (_name, command) => {
    const { cwd, url } = await appFolder();
    const { said } = await open({ plan: { kind: 'start', command }, url, cwd });
    expect(said.join('\n')).toContain('owned');
    expect(said.join('\n')).not.toMatch(/::|##\[/);
  });
});

describe('openApp: stopping a command', () => {
  // the app gets five seconds to end by itself, so this one test takes that long
  it('kills an app that does not end when it is asked to, and two stops at once are one', async () => {
    const { cwd, port, url } = await appFolder();
    const { opened } = await open({ plan: { kind: 'start', command: `${NODE} app.mjs` }, url, cwd, env: { PORT: String(port), STUBBORN: '1' } });

    await Promise.all([(opened as RunningApp).stop(), (opened as RunningApp).stop()]);

    expect(await isFree(port)).toBe(true);
  });

  it('stops the app when the address cannot be asked at all, and says why', async () => {
    const { cwd, port, url } = await appFolder();
    const { error } = await open({ plan: { kind: 'start', command: `${NODE} app.mjs` }, url, cwd, env: { PORT: String(port) }, headers: { 'x-name': 'Zoë ✓' } });

    expect(error).toBe(`${url} could not be asked: Invalid character in header content ["x-name"]`);
    expect(await isFree(port)).toBe(true);
  });

  /** The start command of this app leaves the server in a session of its own, as a daemon does, with the pipes of the command open. */
  const LEAVES = `import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs';
const server = spawn(process.execPath, ['app.mjs'], { detached: true, stdio: 'inherit' }); writeFileSync('pid', String(server.pid)); server.unref();`;

  it('takes a password and a token out of the address that still answers', async () => {
    const { cwd, port, url } = await appFolder();
    await writeFile(join(cwd, 'leaves.mjs'), LEAVES);
    const typed = `${url.replace('http://', 'http://me:Zq9Zq9@')}?token=Zq8Zq8`;
    const { opened, said } = await open({ plan: { kind: 'start', command: `${NODE} leaves.mjs` }, url: typed, cwd, env: { PORT: String(port) } });
    try {
      await (opened as RunningApp).stop();

      expect(said).toEqual([expect.stringContaining(' still answers after the app was stopped')]);
      expect(said.join('')).not.toMatch(/Zq9Zq9|Zq8Zq8/);
    } finally {
      process.kill(Number(await readFile(join(cwd, 'pid'), 'utf8')));
    }
  });

  it('masks a known secret in the address when the app does not come up', async () => {
    const { cwd, url } = await appFolder();
    const { error } = await open({ plan: { kind: 'start', command: 'exit 4' }, url: `${url}?preview=Zq7Zq7`, cwd, mask: (text) => text.replaceAll('Zq7Zq7', '***') });
    expect(error).toBe(`the command in ci.app.start ended with exit code 4 before ${url}?preview=*** answered`);
  });

  it('says that a server which left the group still answers, and does not wait for it', async () => {
    const { cwd, port, url } = await appFolder();
    await writeFile(join(cwd, 'leaves.mjs'), LEAVES);
    const { opened, said } = await open({ plan: { kind: 'start', command: `${NODE} leaves.mjs` }, url, cwd, env: { PORT: String(port) } });
    try {
      await (opened as RunningApp).stop();

      expect(said).toEqual([`${url} still answers after the app was stopped. A program that ci.app.start leaves behind outside its own processes, such as a container or a daemon, needs a step that stops it`]);
    } finally {
      process.kill(Number(await readFile(join(cwd, 'pid'), 'utf8')), 'SIGKILL');
    }
  });

  /** A server that prints a line and ends with `code` when `/die` is asked for. */
  const dies = (port: number, code = 7): string => `import { createServer } from 'node:http';
createServer((req, res) => { res.end('ok'); if (req.url === '/die') { console.log('out of memory'); setImmediate(() => process.exit(${code})); } }).listen(${port}, '127.0.0.1');`;

  /**
   * Makes the app end, and comes back once nothing listens there. This process runs no event in between, so it cannot have heard
   * how the app ended: what `stop` meets when the app dies just before it.
   */
  const dieUnheard = (url: string): void => {
    const waits = `const { connect } = require('node:net'); const { hostname, port } = new URL(process.argv[1]);
require('node:http').get(process.argv[1] + 'die').on('error', () => undefined);
(function look() { const s = connect(port, hostname); s.on('connect', () => { s.destroy(); setTimeout(look, 10); }); s.on('error', () => process.exit(0)); })();`;
    execFileSync(process.execPath, ['-e', waits, url], { timeout: 15_000 });
  };

  it.each([
    ['ended just before the stop', (run: string) => run],
    // as `npm start` does: the server is gone, and the command that started it ends a little later
    ['ended under a command that outlives it', (run: string) => `${run}; code=$?; sleep 0.3; exit $code`],
  ])('tells of an app that %s, with what it printed', async (_how, command) => {
    const { cwd, port, url } = await appFolder();
    await writeFile(join(cwd, 'dies.mjs'), dies(port));
    const { opened, said } = await open({ plan: { kind: 'start', command: command(`${NODE} dies.mjs`) }, url, cwd });
    dieUnheard(url);

    await (opened as RunningApp).stop();

    expect(said).toEqual(['the app ended while it was tested, with exit code 7', 'the last lines that the app printed:', 'out of memory']);
  });

  it('tells of an app that ended with exit code 0 while it was tested', async () => {
    const { cwd, port, url } = await appFolder();
    await writeFile(join(cwd, 'dies.mjs'), dies(port, 0));
    const { opened, said } = await open({ plan: { kind: 'start', command: `${NODE} dies.mjs` }, url, cwd });
    dieUnheard(url);

    await (opened as RunningApp).stop();

    expect(said).toEqual([`the app ended while it was tested: nothing answered at ${url} when it was to be stopped`, 'the last lines that the app printed:', 'out of memory']);
  });

  // the command gets five seconds to end by itself, so this one test takes that long
  it('tells of an app that ended under a command that goes on, and ends the command', async () => {
    const { cwd, port, url } = await appFolder();
    await writeFile(join(cwd, 'dies.mjs'), dies(port));
    const { opened, said } = await open({ plan: { kind: 'start', command: `echo $$ > pid; ${NODE} dies.mjs; while :; do sleep 1; done` }, url, cwd });
    dieUnheard(url);

    await (opened as RunningApp).stop();

    expect(said).toEqual([`the app ended while it was tested: nothing answered at ${url} when it was to be stopped`, 'the last lines that the app printed:', 'out of memory']);
    const pid = Number(await readFile(join(cwd, 'pid'), 'utf8'));
    expect(isProcess(pid)).toBe(false);
  });

  it('says that the command failed, and not that the app ended, when the app still answers', async () => {
    const { cwd, port, url } = await appFolder();
    await writeFile(join(cwd, 'dies.mjs'), dies(port));
    const { opened, said } = await open({ plan: { kind: 'start', command: `echo $$ > pid; ${NODE} dies.mjs & until [ -f ready ]; do sleep 0.1; done; echo seed failed; exit 3` }, url, cwd });
    await writeFile(join(cwd, 'ready'), '');
    const pid = Number(await readFile(join(cwd, 'pid'), 'utf8'));
    // gone for good only once this process has heard of its end
    expect(await eventually(() => !isProcess(pid))).toBe(true);

    await (opened as RunningApp).stop();

    expect(said).toEqual(['the command in ci.app.start ended while the app was tested, with exit code 3; the app was still there', 'the last lines that the app printed:', 'seed failed']);
    expect(await isFree(port)).toBe(true);
  });

  it('says nothing of an app that it stopped itself, whatever exit code that gives', async () => {
    const { cwd, port, url } = await appFolder();
    await writeFile(join(cwd, 'dies.mjs'), `${dies(port)}\nprocess.on('SIGTERM', () => process.exit(7));`);
    const { opened, said } = await open({ plan: { kind: 'start', command: `${NODE} dies.mjs` }, url, cwd });

    await (opened as RunningApp).stop();

    expect(said).toEqual([]);
    expect(await isFree(port)).toBe(true);
  });

  it('says that the command had ended when nothing came up after it', async () => {
    const { cwd, url } = await appFolder();
    const { error } = await open({ plan: { kind: 'start', command: 'true' }, url, cwd, waitSeconds: 2 });
    expect(error).toBe(`${url} did not answer 2xx or 3xx within 2 s (nothing answered; the command in ci.app.start had ended with exit code 0)`);
  });
});

describe('openApp: something is there already', () => {
  // a server that is slow with its first page, or whose certificate is refused, is there all the same
  it('refuses to start when a program takes the connection and does not answer', async () => {
    const url = await listening(() => undefined);
    const cwd = await makeTempDir('sj-ci-app-');
    const { error } = await open({ plan: { kind: 'start', command: 'touch started' }, url, cwd });
    servers.at(-1)?.closeAllConnections();
    expect(error).toContain('something else already answers at');
    expect(existsSync(join(cwd, 'started'))).toBe(false);
  });

  it('takes a command that failed for a failure, although the address answers by then', async () => {
    const { cwd, port, url } = await appFolder();
    // the server is another program than the command: it stays when the command fails
    const other = `import { createServer } from 'node:http'; import { spawn } from 'node:child_process';
createServer((req, res) => setTimeout(() => res.end('other'), 1500)).listen(${port}, '127.0.0.1', () => console.log('up'));`;
    await writeFile(join(cwd, 'other.mjs'), other);
    const { error } = await open({ plan: { kind: 'start', command: `${NODE} other.mjs & sleep 1; exit 1` }, url, cwd });
    expect(error).toBe(`the command in ci.app.start ended with exit code 1 before ${url} answered`);
  });

  it.each([
    ['start', 200],
    ['start', 404],
    ['serve', 200],
  ])('refuses %s when the address answers with %d, and does not run the command', async (kind, status) => {
    const url = await listening((_req, res) => res.writeHead(status).end());
    const cwd = await makeTempDir('sj-ci-app-');
    await mkdir(join(cwd, 'dist'));
    await writeFile(join(cwd, 'dist', 'index.html'), 'x');
    const plan: AppPlan = kind === 'start' ? { kind: 'start', command: 'touch started' } : { kind: 'serve', folder: join(cwd, 'dist') };
    expect((await open({ plan, url, cwd })).error).toBe(`something else already answers at ${url}; stop it, or leave ci.app out to test it`);
    expect(existsSync(join(cwd, 'started'))).toBe(false);
  });
});

describe('openApp: a folder', () => {
  it('serves it until it is stopped', async () => {
    const cwd = await makeTempDir('sj-ci-app-');
    await writeFile(join(cwd, 'index.html'), 'home');
    const port = await freePort();
    const { opened } = await open({ plan: { kind: 'serve', folder: cwd }, url: `http://localhost:${port}/` });
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('home');
    await (opened as RunningApp).stop();
    expect(await isFree(port)).toBe(true);
  });

  it('refuses a folder with no page at the address, and frees the port', async () => {
    const cwd = await makeTempDir('sj-ci-app-');
    await mkdir(join(cwd, 'en'));
    await writeFile(join(cwd, 'en', 'index.html'), 'home');
    const port = await freePort();
    const url = `http://localhost:${port}/`;
    expect((await open({ plan: { kind: 'serve', folder: cwd }, url })).error).toBe(`ci.app.serve: ${cwd} has no page for ${url} (status 404). Correct ci.app.url or the folder`);
    expect(await isFree(port)).toBe(true);
  });

  it('gives the reason when it cannot', async () => {
    const folder = join(await makeTempDir('sj-ci-app-'), 'dist');
    const { error } = await open({ plan: { kind: 'serve', folder }, url: `http://localhost:${await freePort()}/` });
    expect(error).toContain(`there is no folder ${folder}`);
  });
});

describe('openApp: an app that runs already', () => {
  it('sends the headers with each request, so a protected preview counts as up', async () => {
    const url = await listening((req, res) => res.writeHead(req.headers['x-bypass'] === 'yes' ? 200 : 401).end());
    expect((await open({ plan: { kind: 'running' }, url, headers: { 'x-bypass': 'yes' } })).error).toBeUndefined();
    expect((await open({ plan: { kind: 'running' }, url, waitSeconds: 3 })).error).toBe(`${url} did not answer 2xx or 3xx within 3 s (last status: 401)`);
  });

  it('takes a redirect as an answer and does not follow it', async () => {
    const asked: string[] = [];
    const url = await listening((req, res) => {
      asked.push(req.url ?? '');
      res.writeHead(302, { location: '/login' }).end();
    });
    expect((await open({ plan: { kind: 'running' }, url })).error).toBeUndefined();
    expect(asked).toEqual(['/']);
  });

  it('says that nothing answered when nothing is there', async () => {
    const url = `http://127.0.0.1:${await freePort()}/`;
    expect((await open({ plan: { kind: 'running' }, url, waitSeconds: 1 })).error).toBe(`${url} did not answer 2xx or 3xx within 1 s (nothing answered)`);
  });

  it('gives up on a server that takes the request and never answers', async () => {
    const url = await listening(() => undefined);
    const { error } = await open({ plan: { kind: 'running' }, url, waitSeconds: 1 });
    servers.at(-1)?.closeAllConnections();
    expect(error).toContain('within 1 s (nothing answered)');
  });
});

describe('openApp: when the process that called it ends', () => {
  /** Starts a process that calls `openApp`, says `ready` and then does `after`. */
  async function caller(after: string, { status = '200', ready = 'ready' } = {}) {
    const { cwd, port, url } = await appFolder();
    const main = join(cwd, 'main.mjs');
    await writeFile(main, `
import { registerHooks } from 'node:module';
import { writeFileSync } from 'node:fs';
registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context); } catch (error) { if (specifier.startsWith('.')) return next(specifier + '.ts', context); throw error; }
} });
${ready === 'ready' ? '' : "writeFileSync('waiting', '');"}
const { openApp } = await import(${JSON.stringify(join(HERE, '..', 'src', 'ci', 'app.ts'))});
const opened = await openApp({ plan: { kind: 'start', command: ${JSON.stringify(`${NODE} app.mjs`)} }, url: ${JSON.stringify(url)}, waitSeconds: 60, headers: {}, cwd: ${JSON.stringify(cwd)},
  env: { PATH: process.env.PATH, PORT: ${JSON.stringify(String(port))}, CHILD: '1', STATUS: ${JSON.stringify(status)} }, mask: (t) => t, say: () => {}, pollMs: 50 });
writeFileSync('ready', 'error' in opened ? opened.error : 'ready');
setInterval(() => {}, 1000);
${after}
`);
    // the sources use a form of TypeScript that Node only reads with this flag
    const child = spawn(process.execPath, ['--experimental-transform-types', main], { cwd, stdio: 'ignore' });
    const ended = new Promise<number | null>((done) => child.on('exit', (code) => done(code)));
    let early = false;
    void ended.then(() => (early = true));
    if (ready === 'ready') {
      await eventually(() => early || existsSync(join(cwd, 'ready')));
      expect(existsSync(join(cwd, 'ready'))).toBe(true);
      expect(await readFile(join(cwd, 'ready'), 'utf8')).toBe('ready');
    } else {
      // the server is up and answers 500, so the caller still waits
      expect(await eventually(async () => !(await isFree(port)))).toBe(true);
    }
    return { child, port, ended };
  }

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)('ends the app and its child on %s', async (signal, code) => {
    const { child, port, ended } = await caller('');
    child.kill(signal);
    expect(await ended).toBe(code);
    expect(await eventually(() => isFree(port))).toBe(true);
  });

  it('ends the app when the signal comes while it is waited for', async () => {
    const { child, port, ended } = await caller('', { status: '500', ready: 'waiting' });
    child.kill('SIGTERM');
    expect(await ended).toBe(143);
    expect(await eventually(() => isFree(port))).toBe(true);
  });

  // Playwright's own handler of SIGINT ends the process like this while a browser is open, and then no `finally` runs
  it('ends the app and its child when the process exits by itself', async () => {
    const { port, ended } = await caller('process.exit(130);');
    expect(await ended).toBe(130);
    expect(await eventually(() => isFree(port))).toBe(true);
  });
});
