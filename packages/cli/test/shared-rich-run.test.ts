// `buildRunReport` of a run that has pages, on a terminal (D340): what it hands the runner (a logger without `info` lines, the
// session's event listener) and when the live area goes. The runner and the browser are doubles: this is the wiring, and a real
// run is `cli.browser.test.ts`'s. The reachability check is real, against a loopback server.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { executeRun, type Report, type RunEvent, type RunOutcome } from '@smokejumper/core';
import { loadSpecs, resolveConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { buildRunReport, executeAndReport } from '../src/commands/shared';
import { withSession } from '../src/session';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

const launch = vi.hoisted(() => vi.fn(async () => ({ close: async () => undefined })));

vi.mock('playwright', async (importOriginal) => {
  const actual = await importOriginal<typeof import('playwright')>();
  return { ...actual, chromium: { ...actual.chromium, launch } };
});

vi.mock('@smokejumper/core', async (importOriginal) => ({ ...(await importOriginal<typeof import('@smokejumper/core')>()), executeRun: vi.fn() }));

/** the erase of the one-line frame that is left when the only pass has ended */
const ERASE = '\u001b[1A\r\u001b[0J';
const PROGRESS_LINE = '[1/2] /a@375 0 findings 1.0s';

let server: Server;
let baseURL: string;
beforeAll(async () => {
  server = createServer((_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const passStart: RunEvent = { type: 'pass-start', label: '/a@375', route: '/a', url: 'http://localhost/a', width: 375, kind: 'page', scheduled: 2 };
const passEnd: RunEvent = { type: 'pass-end', label: '/a@375', route: '/a', url: 'http://localhost/a', width: 375, kind: 'page', outcome: 'ok', findings: 0, durationMs: 1800, finished: 1, scheduled: 2 };
const outcome: RunOutcome = { pages: [], findings: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-19T10:15:00.000Z', durationMs: 1, budgetExhausted: false };

/** a run of one crawl that emits a progress line and one pass, then returns `outcome` or throws `failure` */
function runnerThat(failure?: Error): void {
  vi.mocked(executeRun).mockImplementation(async (_plan, deps) => {
    deps.log.info(PROGRESS_LINE);
    deps.onEvent?.(passStart);
    deps.onEvent?.(passEnd);
    if (failure) throw failure;
    // a copy: the run adds to the warnings of the outcome it is given
    return { ...outcome, warnings: [] };
  });
}

async function build(layout: 'rich' | 'plain') {
  const project = await makeTempDir('sj-shared-rich-run-');
  const logDir = join(await makeTempDir('sj-shared-rich-log-'), 'logs');
  const fake = fakeIo(project, { CI: '', SMOKEJUMPER_LOG_DIR: logDir, SMOKEJUMPER_APP_VERSION: '2.4.1', NO_COLOR: '1' });
  if (layout === 'rich') {
    fake.io.stderrIsTTY = true;
    fake.io.stderrColumns = () => 100;
    fake.io.stderrRows = () => 30;
  }
  const config = resolveConfig({ baseURL }, project, null);
  const ticker = { started: 0, stopped: 0 };
  const deps = { ticker: { start: () => { ticker.started++; return () => void ticker.stopped++; } } };
  let atReturn = '';
  let atThrow = '';
  const code = await withSession(fake.io, {}, 'crawl', async (session) => {
    try {
      await buildRunReport(
        {
          io: session.io, opts: {}, config, mode: 'crawl', baseURL, reachableURL: baseURL, specs: [], targets: [],
          crawl: { startURL: baseURL, maxPages: 5, excludes: [], viewports: [375] }, session,
        },
        { useBaseline: false },
      );
      atReturn = fake.stderr();
    } catch (e) {
      atThrow = fake.stderr();
      throw e;
    }
    return 0;
  }, deps);
  return { code, stderr: fake.stderr(), atReturn, atThrow, ticker };
}

/** `executeAndReport` of the run `runnerThat` sets up, in a session on a terminal or on a pipe: the exit code and everything on stderr */
async function execute(layout: 'rich' | 'plain', opts: { verbose?: boolean } = {}, configExtra: object = {}, env: Record<string, string> = {}) {
  const project = await makeTempDir('sj-shared-rich-exec-');
  const logDir = join(await makeTempDir('sj-shared-rich-log-'), 'logs');
  const fake = fakeIo(project, { CI: '', SMOKEJUMPER_LOG_DIR: logDir, NO_COLOR: '1', ...env });
  if (layout === 'rich') {
    fake.io.stderrIsTTY = true;
    fake.io.stderrColumns = () => 100;
    fake.io.stderrRows = () => 30;
  }
  const config = resolveConfig({ baseURL, ...configExtra }, project, null);
  const deps = { ticker: { start: () => () => undefined } };
  const code = await withSession(fake.io, {}, 'crawl', (session) =>
    executeAndReport({
      io: session.io, opts, config, mode: 'crawl', baseURL, reachableURL: baseURL, specs: [], targets: [],
      crawl: { startURL: baseURL, maxPages: 5, excludes: [], viewports: [375] }, session,
    }), deps);
  return { code, stderr: fake.stderr(), hintsShown: fake.invocation.hintsShown };
}

/** `executeAndReport` of `run --changed` in a project that holds a config file, with no affected spec unless `affected` adds one */
async function executeChanged(env: Record<string, string> = {}, newRoutes: string[] = [], base = 'main', affected = false) {
  const project = await makeTempDir('sj-shared-changed-');
  await writeFile(join(project, 'smokejumper.config.yaml'), configYaml({ baseURL: baseURL }));
  await mkdir(join(project, 'smokejumper', 'specs'), { recursive: true });
  if (affected) await writeFile(join(project, 'smokejumper', 'specs', 'home.md'), '---\nroute: /\npurpose: The home page.\nstatus: approved\n---\n');
  const fake = fakeIo(project, { CI: '', SMOKEJUMPER_LOG_DIR: join(await makeTempDir('sj-shared-log-'), 'logs'), NO_COLOR: '1', ...env });
  const config = resolveConfig({ baseURL }, project, null);
  const specs = (await loadSpecs(join(project, 'smokejumper', 'specs'), project)).specs;
  const targets = specs.map((spec) => ({ spec, url: '/', viewports: [375], flowViewport: null }));
  const impact = { affected: specs.map((s) => s.id), reason: {}, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes, warnings: [] };
  const code = await withSession(fake.io, {}, 'run', (session) =>
    executeAndReport({
      io: session.io, opts: {}, config, mode: 'run', baseURL, reachableURL: baseURL, specs, targets,
      changed: { base, impact }, session,
    }), { ticker: { start: () => () => undefined } });
  const report = async (): Promise<Report> => {
    const runs = join(project, '.smokejumper', 'runs');
    const [id] = (await readdir(runs)).filter((name) => /^\d{8}-/.test(name));
    return JSON.parse(await readFile(join(runs, id!, 'report.json'), 'utf8')) as Report;
  };
  return { code, stderr: fake.stderr(), report };
}

describe('executeAndReport: no page was checked because the browser did not start (D424)', () => {
  it('is INCOMPLETE, exit 3, says why with the first line of the error, and writes the home folder as ~', async () => {
    launch.mockRejectedValueOnce(new Error("Executable doesn't exist at /home/tester/.cache/chrome\nsecond line of the error"));

    const run = await executeChanged({ HOME: '/home/tester' }, ['/x']);

    const why = 'the browser could not be started; is it installed (npx playwright install chromium)?';
    const warning = `no draft for /x: ${why} (Executable doesn't exist at ~/.cache/chrome)`;
    expect(run.code).toBe(3);
    expect(run.stderr.replace(/^report: .*$/m, 'report: <file>')).toBe(
      [
        'smokejumper INCOMPLETE (exit 3): no page was checked: the browser could not be started; no specs affected by main...HEAD; 1 new route(s) without a spec: /x',
        `warning: ${warning}`,
        'next: 1 new route has no spec: npx smokejumper plan /x',
        'report: <file>',
        '',
      ].join('\n'),
    );
    const report = await run.report();
    expect(report.summary.exitCode).toBe(3);
    expect(report.warnings).toContain(warning);
  });

  it('names the libraries that are missing, and not a browser to install (0.10.0)', async () => {
    launch.mockRejectedValueOnce(new Error('browserType.launch: \n║ Host system is missing dependencies to run browsers. ║'));

    const run = await executeChanged({}, ['/x']);

    expect((await run.report()).warnings).toContain(
      'no draft for /x: the browser could not be started: the system libraries of Chromium are missing. Install them as root with: npx playwright@1.64.1 install-deps chromium (on Debian or Ubuntu)',
    );
    expect(run.stderr).toMatch(/^smokejumper INCOMPLETE \(exit 3\): no page was checked: the browser could not be started; /);
  });

  it('keeps the verdict of a run that did check pages when the browser of the drafts does not start', async () => {
    runnerThat();
    launch.mockResolvedValueOnce({ close: async () => undefined }).mockRejectedValueOnce(new Error('no second browser'));

    const run = await executeChanged({}, ['/x'], 'main', true);

    expect(run.code).toBe(0);
    const report = await run.report();
    expect(report.summary.exitCode).toBe(0);
    expect(report.warnings).toContain('no draft for /x: the browser could not be started; is it installed (npx playwright install chromium)? (no second browser)');
  });

  it('is INCOMPLETE, exit 3, when the browser starts and then opens no page (D427)', async () => {
    const dying = { newContext: () => Promise.reject(new Error('Target closed')), close: async () => undefined };
    launch.mockResolvedValueOnce(dying);

    const run = await executeChanged({}, ['/x']);

    const warning = 'no draft for /x: the browser could not open the page';
    expect(run.code).toBe(3);
    expect(run.stderr).toContain('smokejumper INCOMPLETE (exit 3): no page was checked: no new route could be opened; no specs affected by main...HEAD');
    expect(run.stderr).toContain(`warning: ${warning}\n`);
    const report = await run.report();
    expect(report.summary.exitCode).toBe(3);
    expect(report.warnings).toContain(warning);
  });

  it('writes no direction character of the base ref in the verdict line', async () => {
    const run = await executeChanged({}, [], 'ma\u202ein');

    expect(run.stderr).toContain('no specs affected by main...HEAD\n');
  });

  it('is still PASS, exit 0, with no new route: no browser was needed (control)', async () => {
    launch.mockClear();

    const run = await executeChanged();

    expect(run.code).toBe(0);
    expect(launch).not.toHaveBeenCalled();
  });
});

describe('executeAndReport: a --changed run with no affected spec', () => {
  afterEach(() => vi.restoreAllMocks());

  it('prints its verdict line, then the next steps, and ends with report: (control: none in CI)', async () => {
    vi.spyOn(os, 'userInfo').mockReturnValue({ username: 'Build.Box-7' } as ReturnType<typeof os.userInfo>);
    const person = await executeChanged();
    const runner = await executeChanged({ CI: 'true' });

    expect(person.code).toBe(0);
    const lines = person.stderr.trimEnd().split('\n');
    expect(lines.slice(-3)).toEqual([
      'smokejumper PASS (exit 0): no specs affected by main...HEAD',
      'next: no specs yet; draft some for the pages found: npx smokejumper plan --all',
      expect.stringMatching(/^report: .+report\.html$/) as unknown as string,
    ]);
    expect(runner.stderr).not.toContain('next:');
    expect(runner.stderr.trimEnd().split('\n').at(-2)).toBe('smokejumper PASS (exit 0): no specs affected by main...HEAD');
  });
});

describe('executeAndReport: the closing lines', () => {
  // the process gets a made-up user: the run id and the copy carry it, and no test reads the real one (D339, D409)
  afterEach(() => vi.restoreAllMocks());
  // the run id holds the user's name, so the file name says it once (D416)
  const COPY_NAME = 'smokejumper-\\d{8}-\\d{6}-build-box-7-[0-9a-f]{4}\\.html';

  it('on a terminal prints the summary box after the area is erased, and ends with the shareable copy line and the report line', async () => {
    vi.spyOn(os, 'userInfo').mockReturnValue({ username: 'Build.Box-7' } as ReturnType<typeof os.userInfo>);
    runnerThat();

    const { code, stderr } = await execute('rich');

    expect(code).toBe(0);
    expect(stderr).toMatch(new RegExp(`\\u001b\\[1A\\r\\u001b\\[0J╭─+╮\\n│ PASS {2}exit 0 +│\\n│ Gate: no pages tried, no specs \\(only the built-in checks gate\\), no user journeys, judge off +│\\n│ 0 routes checked +│\\n│ Must fix 0 {3}Should fix 0 {3}0 suppressed, 0 baseline +│\\n│ Next +│\\n│ {3}to keep specs, a baseline and the history of runs for this app, make a config +│\\n│ {5}npx smokejumper init +│\\n│ open [^\\n]+ │\\n│ copy [^\\n]+ │\\n╰─+╯\\nnote: this copy shows the screens of your app\\. Look at it before you send it\\.\\nshareable copy: \\S+${COPY_NAME}\\nreport: \\S+report\\.html\\n$`));
    expect(stderr).not.toContain('smokejumper PASS');
    // printed once: the box holds its own `copy` line, and the plain line follows the box
    expect(stderr.match(/^shareable copy: /gm)).toHaveLength(1);
  });

  it('on a pipe prints the plain summary and no box', async () => {
    vi.spyOn(os, 'userInfo').mockReturnValue({ username: 'Build.Box-7' } as ReturnType<typeof os.userInfo>);
    runnerThat();

    const { code, stderr } = await execute('plain');

    expect(code).toBe(0);
    expect(stderr).toMatch(new RegExp(`smokejumper PASS \\(exit 0\\): 0 routes checked; 0 findings \\(0 fail the run, 0 suppressed, 0 baseline\\)\\nnext: to keep specs, a baseline and the history of runs for this app, make a config: npx smokejumper init\\nnote: this copy shows the screens of your app\\. Look at it before you send it\\.\\nshareable copy: \\S+${COPY_NAME}\\nreport: \\S+report\\.html\\n$`));
    expect(stderr).not.toMatch(/[╭│╰\u001b]/);
  });

  it('marks the next steps as shown, so runCli prints none after the run (they came before report:)', async () => {
    runnerThat();

    const shown = await execute('plain');
    runnerThat();
    const inCi = await execute('plain', {}, {}, { CI: 'true' });

    expect(shown.hintsShown).toBe(true);
    expect(shown.stderr.match(/^next: /gm)).toHaveLength(1);
    // the mark is set by the run itself, in CI too: runCli must not print what the run left out there
    expect(inCi.hintsShown).toBe(true);
  });

  it.each([
    ['rich', 'true'],
    ['plain', 'true'],
  ] as const)('prints no next step on a %s run in CI (CI=%s), and the closing lines are the same as without them (control: CI empty prints them)', async (layout, ci) => {
    runnerThat();

    const inCi = await execute(layout, {}, {}, { CI: ci });
    runnerThat();
    const outside = await execute(layout, {}, {}, { CI: '' });

    expect(inCi.stderr).not.toMatch(/next:|Next|npx smokejumper init/);
    expect(outside.stderr).toMatch(/npx smokejumper init/);
  });

  it('with runIdHost: false the run id and the copy hold no user name (control)', async () => {
    vi.spyOn(os, 'userInfo').mockReturnValue({ username: 'Build.Box-7' } as ReturnType<typeof os.userInfo>);
    runnerThat();

    const { code, stderr } = await execute('plain', {}, { runIdHost: false });

    expect(code).toBe(0);
    expect(stderr).toMatch(/\nnote: this copy shows the screens of your app\. Look at it before you send it\.\nshareable copy: \S+smokejumper-\d{8}-\d{6}-[0-9a-f]{4}\.html\nreport: \S+report\.html\n$/);
    expect(stderr).not.toContain('build-box-7');
  });
});

describe('buildRunReport with pages, on a terminal', () => {
  it('hands the runner a logger without info lines and the session\'s listener: the pass prints as one line', async () => {
    runnerThat();

    const { stderr, atReturn } = await build('rich');

    expect(stderr).not.toContain(PROGRESS_LINE);
    expect(atReturn).toContain('✓ /a@375  0 findings  1.8s\n');
    // the banner has the crawl's size
    expect(atReturn).toContain('  up to 5 pages at 1 screen size\n');
  });

  it('erases the area before it returns, once the run is over', async () => {
    runnerThat();

    const { atReturn, ticker } = await build('rich');

    expect(atReturn.endsWith(ERASE)).toBe(true);
    expect(ticker).toEqual({ started: 1, stopped: 1 });
    // control: the area was drawn after the pass ended
    expect(atReturn).toContain('⠋ [██████████░░░░░░░░░░] 1/2');
  });

  it('erases the area before a run that throws passes the error on, and the error line is printed under no frame', async () => {
    runnerThat(new Error('boom'));

    const { code, stderr, atThrow, ticker } = await build('rich');

    expect(code).toBe(2);
    expect(atThrow.endsWith(ERASE)).toBe(true);
    expect(ticker).toEqual({ started: 1, stopped: 1 });
    expect(stderr.endsWith(`${ERASE}error: unexpected failure: boom\n`)).toBe(true);
  });

  it('on a pipe the same run prints the progress line, no pass line, no frame and no escape', async () => {
    runnerThat();

    const { atReturn } = await build('plain');

    expect(atReturn).toBe(`${PROGRESS_LINE}\n`);
  });
});
