/** `smokejumper report --live` as a command: what it prints, when it opens a browser, what it refuses and how it ends. */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runReport, type ReportOptions } from '../src/commands/report';
import { runCli } from '../src/program';
import type { Io } from '../src/io';
import { fakeIo } from './fake-io';
import { liveReport, liveRun } from './live-shared';
import { makeTempDir } from '../../../test/helpers/tmp';

const ADDRESS = /^report: (http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{43}\/)$/m;

/** Runs the command until it has said its address, asks for the page, ends it by the signal it listens for, and returns what happened. */
async function served(io: Io, stdout: () => string, options: ReportOptions = {}, signal: NodeJS.Signals = 'SIGINT') {
  const running = runReport(undefined, { ...options, live: true }, io);
  let ended: number | undefined;
  void running.then((code) => (ended = code));
  await expect.poll(() => ADDRESS.test(stdout()) || ended !== undefined, { timeout: 10_000 }).toBe(true);
  const url = ADDRESS.exec(stdout())?.[1];
  if (url === undefined) return { code: await running, url, status: 0 };
  const status = (await fetch(url)).status;
  // what Ctrl-C does, without a signal to the test runner
  process.listeners(signal).at(-1)?.(signal);
  return { code: await running, url, status };
}

describe('report --live', () => {
  it('prints the address and how it ends, serves the report, and exits 0 on Ctrl-C with nothing left open', async () => {
    const run = await liveRun();
    const f = fakeIo(run.root);
    const handles = () => process.getActiveResourcesInfo().filter((kind) => kind === 'TCPServerWrap').length;
    const servers = handles();
    const listeners = () => [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM'), process.listenerCount('SIGHUP')];
    const before = listeners();
    const r = await served(f.io, f.stdout);
    expect([r.code, r.status]).toEqual([0, 200]);
    expect(f.stdout()).toBe(`report: ${r.url}\nIt runs until you press Ctrl-C, and only this computer can reach it.\n`);
    await expect(fetch(r.url as string)).rejects.toThrow();
    expect([handles(), listeners()]).toEqual([servers, before]);
  });

  it.each([
    ['on a terminal', {}, {}, true, true],
    ['with --print', { print: true }, {}, true, false],
    ['in CI', {}, { CI: '1' }, true, false],
    ['with stdout piped', {}, {}, false, false],
  ])('%s: opens the browser only when `report` would', async (_name, options, env, tty, opens) => {
    const run = await liveRun();
    const f = fakeIo(run.root, { CI: '', ...env });
    const opened: string[] = [];
    const io: Io = { ...f.io, platform: 'darwin', stdoutIsTTY: tty, open: async (target) => void opened.push(target) };
    const r = await served(io, f.stdout, options);
    expect(opened).toEqual(opens ? [r.url] : []);
  });

  it('keeps the address out of the warning when the browser does not open', async () => {
    const run = await liveRun();
    const f = fakeIo(run.root, { CI: '' });
    const io: Io = { ...f.io, platform: 'darwin', stdoutIsTTY: true, open: async (target) => Promise.reject(new Error(`cannot open ${target}`)) };
    const r = await served(io, f.stdout);
    expect([r.code, f.stderr()]).toEqual([0, 'warning: could not open a browser; open the address above\n']);
  });

  it('writes no run log and nothing into the run folder', async () => {
    const run = await liveRun();
    const logs = await makeTempDir('sj-live-logs-');
    const f = fakeIo(run.root, { SMOKEJUMPER_LOG_DIR: logs });
    const before = await readdir(run.runDir, { recursive: true });
    await served(f.io, f.stdout);
    expect([await readdir(logs), await readdir(run.runDir, { recursive: true })]).toEqual([[], before]);
  });

  it.each([
    ['--json', { json: true }],
    ['--zip', { zip: true }],
    ['--with-traces', { withTraces: true }],
    ['--force', { force: true }],
  ])('refuses %s with exit 2, naming the flag', async (flag, options) => {
    const run = await liveRun();
    const f = fakeIo(run.root);
    const code = await runReport(undefined, { ...options, live: true } as ReportOptions, f.io);
    expect([code, f.stdout()]).toEqual([2, '']);
    expect(f.stderr()).toContain(`--live cannot go with ${flag}`);
  });

  it.each([
    ['a crawl of another site', liveReport({ anonymous: true }), 'is a crawl of another site'],
    ['a crawl with no config', liveReport({ config: { file: null, settings: [], flags: [], env: [] } }), 'had no config'],
  ])('refuses %s: there is nothing to save', async (_name, report, said) => {
    const run = await liveRun(report);
    const f = fakeIo(run.root);
    expect([await runReport(undefined, { live: true }, f.io), f.stdout()]).toEqual([2, '']);
    expect(f.stderr()).toContain(said);
    expect(f.stderr()).toContain('smokejumper report');
  });

  it('needs a config, as `ignore` does: there must be a project to write to', async () => {
    const run = await liveRun();
    const bare = await makeTempDir('sj-live-bare-');
    const f = fakeIo(bare);
    expect(await runReport(run.runDir, { live: true }, f.io)).toBe(2);
    expect(f.stderr()).toContain('no smokejumper.config');
  });

  it('serves a run that has a report.json and no report.html', async () => {
    const run = await liveRun();
    const { rm } = await import('node:fs/promises');
    await rm(join(run.runDir, 'report.html'));
    const f = fakeIo(run.root);
    const r = await served(f.io, f.stdout);
    expect([r.code, r.status]).toEqual([0, 200]);
  });

  it('is a flag of the CLI', async () => {
    const f = fakeIo(await makeTempDir('sj-live-help-'));
    await runCli(['report', '--help'], f.io);
    expect(f.stdout()).toContain('--live');
  });
});
