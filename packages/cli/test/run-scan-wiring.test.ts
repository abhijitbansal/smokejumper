// A finished run scans itself (D406): `run`, `crawl` and `baseline` put what the scan flagged in report.json, in the page and
// in `--json`, and say so in one terminal line. The runner and the browser are doubles that write the request logs of the run
// folder, as a real pass does; everything after the passes is the real code.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeRun, RunInterruptedError, type PageResult, type Report, type RunOutcome } from '@smokejumper/core';
import { resolveConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { executeAndReport, recordBaseline, type ExecuteArgs } from '../src/commands/shared';
import { withSession } from '../src/session';
import { entry, pageOf } from './analyze-fixture';
import { fakeIo } from './fake-io';

vi.mock('playwright', async (importOriginal) => {
  const actual = await importOriginal<typeof import('playwright')>();
  return { ...actual, chromium: { ...actual.chromium, launch: async () => ({ close: async () => undefined }) } };
});

vi.mock('@smokejumper/core', async (importOriginal) => ({ ...(await importOriginal<typeof import('@smokejumper/core')>()), executeRun: vi.fn() }));

const LINE = 'anomalies: 1 flagged, see the Anomalies tab of the report';
const MESSAGE = 'It transfers 488 KB. A typical page of this run transfers 1.0 KB.';

let server: Server;
let baseURL: string;
beforeAll(async () => {
  server = createServer((_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const outcomeOf = (pages: PageResult[]): RunOutcome => ({ pages, findings: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-21T10:15:00.000Z', durationMs: 1, budgetExhausted: false });

/**
 * A runner that visits `routes` at 375 px, writes their request logs into the run folder and returns their page passes; `/e`
 * transfers 500,000 bytes and each of the others 1,024. With `crash` it throws after the logs, as a lost browser does.
 */
function runnerThat(routes: readonly string[], crash?: Error, broken?: string): void {
  vi.mocked(executeRun).mockImplementation(async (plan) => {
    await mkdir(join(plan.runDir, 'requests'), { recursive: true });
    for (const route of routes) {
      const call = entry({ url: `${baseURL}${route}`, transferBytes: route === '/e' ? 500_000 : 1024 });
      await writeFile(join(plan.runDir, `requests${route}@375.json`), JSON.stringify(route === broken ? [call, 'not an entry'] : [call]));
    }
    const outcome = outcomeOf(routes.map((route) => pageOf(route, 375, { url: `${baseURL}${route}` })));
    if (crash) throw new RunInterruptedError(crash, outcome);
    return outcome;
  });
}

const FIVE = ['/a', '/b', '/c', '/d', '/e'];

beforeEach(() => {
  vi.mocked(executeRun).mockReset();
});

async function setup(opts: ExecuteArgs['opts'] = {}, layout: 'rich' | 'plain' = 'plain', more: Record<string, unknown> = {}) {
  const project = await makeTempDir('sj-scan-wiring-');
  const fake = fakeIo(project, { CI: '', SMOKEJUMPER_LOG_DIR: join(await makeTempDir('sj-scan-wiring-log-'), 'logs'), NO_COLOR: '1' });
  if (layout === 'rich') {
    fake.io.stderrIsTTY = true;
    fake.io.stderrColumns = () => 100;
    fake.io.stderrRows = () => 40;
  }
  const config = resolveConfig({ baseURL, runIdHost: false, ...more }, project, null);
  const args = (io: typeof fake.io): ExecuteArgs => ({
    io, opts, config, mode: 'crawl', baseURL, reachableURL: baseURL, specs: [], targets: [],
    crawl: { startURL: baseURL, maxPages: 5, excludes: [], viewports: [375] },
  });
  const runDir = async (): Promise<string> => {
    const runs = join(project, '.smokejumper', 'runs');
    const [id] = (await readdir(runs)).filter((name) => /^\d{8}-/.test(name));
    return join(runs, id!);
  };
  const report = async (): Promise<Report> => JSON.parse(await readFile(join(await runDir(), 'report.json'), 'utf8')) as Report;
  return { fake, args, runDir, report };
}

/** `executeAndReport` of the run, in a session of its own. */
async function execute(opts: ExecuteArgs['opts'] = {}, layout: 'rich' | 'plain' = 'plain') {
  const run = await setup(opts, layout);
  const code = await withSession(run.fake.io, {}, 'crawl', (session) => executeAndReport({ ...run.args(session.io), session }), { ticker: { start: () => () => undefined } });
  return { ...run, code };
}

const anomaliesTab = (html: string): string => html.slice(html.indexOf('<section id="anomalies"'), html.indexOf('<section id="review"'));

describe('a finished run scans its own request logs', () => {
  it('writes what it flagged into report.json, the page, the shareable copy, --json and stats.json, and passes', async () => {
    runnerThat(FIVE);

    const { code, fake, runDir, report } = await execute({ json: true });

    expect(code).toBe(0);
    const written = await report();
    expect(written.summary.exitCode).toBe(0);
    expect(written.analysisStats).toMatchObject({ passes: 5, flags: 1, items: [{ id: 'F1', kind: 'outlier-transfer', route: '/e', viewport: 375, message: MESSAGE }] });
    expect((JSON.parse(fake.stdout()) as Report).analysisStats).toEqual(written.analysisStats);
    const dir = await runDir();
    const html = await readFile(join(dir, 'report.html'), 'utf8');
    expect(anomaliesTab(html)).toContain(MESSAGE);
    const copy = (await readdir(dir)).find((name) => name.startsWith('smokejumper-'))!;
    expect(anomaliesTab(await readFile(join(dir, copy), 'utf8'))).toContain(MESSAGE);
    expect((JSON.parse(await readFile(join(dir, 'analysis', 'stats.json'), 'utf8')) as { flags: unknown[] }).flags).toHaveLength(1);
  });

  it('says how many it flagged in one line, before report:, which stays last', async () => {
    runnerThat(FIVE);

    const { fake } = await execute();

    const lines = fake.stderr().trimEnd().split('\n');
    expect(lines.filter((line) => line.startsWith('anomalies:'))).toEqual([LINE]);
    expect(lines.at(-1)).toMatch(/^report: .+report\.html$/);
  });

  it.each([
    ['prints it once', {}, 1],
    ['prints nothing with --quiet', { quiet: true }, 0],
  ] as const)('warns about an entry of its own log that it could not read: %s (F17)', async (_name, opts, printed) => {
    runnerThat(FIVE, undefined, '/a');

    const { fake } = await execute(opts);

    const lines = fake.stderr().split('\n').filter((line) => line.startsWith('warning: /a at 375'));
    expect(lines).toEqual(Array.from({ length: printed }, () => 'warning: /a at 375: 1 entries of requests/a@375.json were not read'));
  });

  it('says it in the box of a terminal too', async () => {
    runnerThat(FIVE);

    const { fake } = await execute({}, 'rich');

    expect(fake.stderr()).toContain(`│ ${LINE}`);
  });

  it.each([
    ['with --quiet', FIVE, { quiet: true }],
    ['when nothing was flagged', ['/a', '/b'], {}],
  ] as const)('says no line %s', async (_name, routes, opts) => {
    runnerThat(routes);

    const { fake, report } = await execute(opts);

    expect(fake.stderr()).not.toContain('anomalies:');
    // control: the scan ran
    expect((await report()).analysisStats?.passes).toBe(routes.length);
  });

  it('leaves analysisStats out when the run visited no page, and the tab says why', async () => {
    runnerThat([]);

    const { code, report, runDir } = await execute();

    expect(code).toBe(0);
    expect(await report()).not.toHaveProperty('analysisStats');
    const tab = anomaliesTab(await readFile(join(await runDir(), 'report.html'), 'utf8'));
    expect(tab).toContain('The run visited no page, so there was nothing to scan.');
  });

  it('scans what a crashed run measured into the partial report, and still exits 2 with its error', async () => {
    runnerThat(FIVE, new Error('the browser went away'));

    const { code, fake, report } = await execute();

    expect(code).toBe(2);
    expect(fake.stderr()).toContain('the browser went away');
    expect((await report()).analysisStats).toMatchObject({ passes: 5, flags: 1 });
  });

  it('keeps a known secret of the crash text off the terminal and out of the partial report (D424)', async () => {
    runnerThat(FIVE, new Error('lost at /data/hunter2-long-value/list'));
    const run = await setup({ verbose: true }, 'plain', { http: { headers: { 'x-api-key': 'hunter2-long-value' } } });

    const code = await withSession(run.fake.io, {}, 'crawl', (session) => executeAndReport({ ...run.args(session.io), session }), { ticker: { start: () => () => undefined } });

    expect(code).toBe(2);
    expect(run.fake.stderr()).toContain('lost at /data/REDACTED/list');
    expect(run.fake.stderr()).not.toContain('hunter2');
    expect((await run.report()).warnings).toContain('run stopped early: lost at /data/REDACTED/list');
  });

  describe('whether the run was signed in (D424)', () => {
    const lost = new Error('the browser went away');

    /** A crawl signed in with `crawl.auth` over a saved state; with `takes` the runner is handed the state before it ends. */
    async function signedCrawl(takes: boolean, crash?: Error) {
      const run = await setup({}, 'plain', { auth: { user: { storageState: 'state.json' } } });
      await writeFile(join(run.fake.io.cwd, 'state.json'), '{"cookies":[],"origins":[]}');
      vi.mocked(executeRun).mockImplementation(async (_plan, deps) => {
        if (takes) await deps.auth!.storageStatePath('user');
        if (crash) throw new RunInterruptedError(crash, outcomeOf([]));
        return outcomeOf([]);
      });
      const args = run.args(run.fake.io);
      await withSession(run.fake.io, {}, 'crawl', (session) => executeAndReport({ ...args, io: session.io, crawl: { ...args.crawl!, auth: 'user' }, session }), { ticker: { start: () => () => undefined } });
      return (await run.report()).run;
    }

    it('says yes for a crashed run that was handed a saved sign-in, though it recorded no page', async () => {
      expect((await signedCrawl(true, lost)).signedIn).toBe(true);
    });

    it('leaves it not known for a crashed run that had a sign-in to use and never got one', async () => {
      expect(await signedCrawl(false, lost)).not.toHaveProperty('signedIn');
    });

    it('says no for a finished run that never used its sign-in (control)', async () => {
      expect((await signedCrawl(false)).signedIn).toBe(false);
    });
  });

  it('baseline scans too, and says the line', async () => {
    runnerThat(FIVE);
    const { fake, args, report } = await setup();

    const code = await recordBaseline(args(fake.io));

    expect(code).toBe(0);
    expect((await report()).analysisStats).toMatchObject({ passes: 5, flags: 1 });
    expect(fake.stderr()).toContain(`${LINE}\n`);
  });
});
