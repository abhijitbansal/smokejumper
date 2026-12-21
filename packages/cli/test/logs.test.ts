import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { register as registerLogs } from '../src/commands/logs';
import { logLine, type LogEvent } from '../src/log/events';
import { orderPasses } from '../src/log/read';
import { runCli } from '../src/program';
import { fakeIo, programWith } from './fake-io';

const T0 = Date.parse('2026-12-19T22:15:00.000Z');
const COMMIT = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const MARKER = 'LEAKED-MARKER-7f3a';

const START: LogEvent = {
  event: 'start', command: 'run', flags: ['changed'], tool: '0.3.0', node: 'v22.18.0',
  os: { platform: 'linux', release: '6.1', arch: 'x64' }, cwd: '/work/app',
};
const RUN: LogEvent = {
  event: 'run', runId: '20261219-221500-a1b2', runRef: '20261219-221500-a1b2', runDir: '/work/app/.smokejumper/runs/20261219-221500-a1b2',
  mode: 'run', baseURL: 'http://localhost:3000', git: { commit: COMMIT, branch: 'main', dirty: false, changedFiles: 0 },
};

function passEnd(route: string, width: number, ms: number, over: Partial<Extract<LogEvent, { event: 'pass-end' }>> = {}): LogEvent {
  return {
    event: 'pass-end', label: `${route}@${width}`, route, url: `http://localhost:3000${route}`, width, kind: 'page',
    outcome: 'ok', findings: 0, ms, ...over,
  };
}

/** The log lines of one file; `at` is the time of each event in seconds after 22:15:00 UTC. */
function lines(events: Array<[number, LogEvent]>): string[] {
  return events.map(([at, event]) => logLine(event, T0 + at * 1000));
}

/** The run log of the show tests: four passes on three routes, in file order /checkout, /p/1, /p/2, /p/2. */
const SHOW_ID = '20261219-221500-a1b2';
const SHOW_LINES = lines([
  [0, START],
  [0, RUN],
  [1, passEnd('/checkout', 375, 1500, { outcome: 'findings', findings: 1 })],
  [2, passEnd('/p/1', 1440, 2400)],
  [3, passEnd('/p/2', 375, 800)],
  [4, passEnd('/p/2', 1440, 0, { outcome: 'skipped' })],
  [5, { event: 'finding', id: 'f1', source: 'overflow', severity: 'high', gating: true, status: 'new', route: '/checkout', url: 'http://localhost:3000/checkout', viewports: [375] }],
  [5, { event: 'warning', text: 'slow page /p/1' }],
  [6, { event: 'result', verdict: 'FAIL', exitCode: 1, findings: 1, gating: 1, report: '/work/app/.smokejumper/runs/x/report.html', app: { version: '1.4.2', source: 'config' } }],
  [72, { event: 'end', exitCode: 1, ms: 72000, passes: 4 }],
]);

/** A log folder that exists, is private (chmod, whatever the umask) and has the given files: name -> lines. */
async function logFolder(files: Record<string, string[]> = {}): Promise<{ root: string; dir: string }> {
  const root = await makeTempDir('sj-logs-');
  const dir = join(root, 'logs');
  mkdirSync(dir, { mode: 0o700 });
  chmodSync(dir, 0o700);
  for (const [id, text] of Object.entries(files)) writeFileSync(join(dir, `${id}.jsonl`), text.join(''));
  return { root, dir };
}

async function runLogs(args: string[], dir: string | null, env: Record<string, string | undefined> = {}) {
  const f = fakeIo(process.cwd(), dir === null ? { CI: '', ...env } : { CI: '', SMOKEJUMPER_LOG_DIR: dir, ...env });
  const code = await programWith(registerLogs, f.io).run(['logs', ...args]);
  return { code, out: f.stdout(), err: f.stderr() };
}

const LIST_FILES = (): Record<string, string[]> => ({
  '20261219-221500-a1b2': SHOW_LINES,
  '20261219-100000-0001': lines([
    [0, { ...START, command: 'crawl' } as LogEvent],
    [0, { ...RUN, baseURL: 'http://localhost:4000' }],
    [1, { event: 'end', exitCode: 0, ms: 800, passes: 1 }],
  ]).map((l) => l.replace('2026-12-19T22:15', '2026-12-19T10:00')),
  // a log of a command that was killed: its start line and nothing else
  '20261218-090000-ffff': lines([[0, { ...START, command: 'review' } as LogEvent]]).map((l) => l.replace('2026-12-19T22:15', '2026-12-18T09:00')),
});

describe('smokejumper logs list', () => {
  it('lists the logs newest first with their command, exit code and passes', async () => {
    const { dir } = await logFolder(LIST_FILES());
    const r = await runLogs(['list'], dir);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    expect(r.out.split('\n')).toEqual([
      'ID                    STARTED           COMMAND  EXIT  TIME    PASSES  TARGET',
      '20261219-221500-a1b2  2026-12-19 22:15  run      1     1m 12s  4       http://localhost:3000',
      '20261219-100000-0001  2026-12-19 10:00  crawl    0     0.8s    1       http://localhost:4000',
      '20261218-090000-ffff  2026-12-18 09:00  review   -     -       -       -',
      '',
    ]);
  });

  it('logs with no subcommand is logs list', async () => {
    const { dir } = await logFolder(LIST_FILES());
    const list = await runLogs(['list'], dir);
    const bare = await runLogs([], dir);
    expect(bare.code).toBe(0);
    expect(bare.out).toBe(list.out);
    expect(bare.out).toContain('20261219-221500-a1b2');
  });

  it('--limit lists at most that many, the newest', async () => {
    const { dir } = await logFolder(LIST_FILES());
    const r = await runLogs(['list', '--limit', '2'], dir);
    expect(r.out.split('\n').map((l) => l.slice(0, 20))).toEqual(['ID                  ', '20261219-221500-a1b2', '20261219-100000-0001', '']);
  });

  it('--json lists the same logs as data', async () => {
    const { dir } = await logFolder(LIST_FILES());
    const r = await runLogs(['list', '--json'], dir);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({
      logDir: dir,
      logs: [
        {
          id: '20261219-221500-a1b2', file: join(dir, '20261219-221500-a1b2.jsonl'), startedAt: '2026-12-19T22:15:00.000Z', command: 'run',
          exitCode: 1, durationMs: 72000, passes: 4, baseURL: 'http://localhost:3000', tool: '0.3.0', commit: COMMIT, dirty: false, appVersion: '1.4.2',
        },
        {
          id: '20261219-100000-0001', file: join(dir, '20261219-100000-0001.jsonl'), startedAt: '2026-12-19T10:00:00.000Z', command: 'crawl',
          exitCode: 0, durationMs: 800, passes: 1, baseURL: 'http://localhost:4000', tool: '0.3.0', commit: COMMIT, dirty: false, appVersion: null,
        },
        {
          id: '20261218-090000-ffff', file: join(dir, '20261218-090000-ffff.jsonl'), startedAt: '2026-12-18T09:00:00.000Z', command: 'review',
          exitCode: null, durationMs: null, passes: null, baseURL: null, tool: '0.3.0', commit: null, dirty: null, appVersion: null,
        },
      ],
    });
  });

  it('reads the end of a log longer than its head and its tail', async () => {
    // 60 KiB of warnings sit between the start and the end: the end line is only in the last 4 KiB
    const filler = Array.from({ length: 300 }, (_, i) => logLine({ event: 'warning', text: `filler ${i} ${'x'.repeat(190)}` }, T0));
    const { dir } = await logFolder({ '20261219-221500-a1b2': [...lines([[0, START], [0, RUN]]), ...filler, ...lines([[72, { event: 'end', exitCode: 3, ms: 61000, passes: 9 }]])] });
    const r = await runLogs(['list', '--json'], dir);
    const [log] = (JSON.parse(r.out) as { logs: Array<Record<string, unknown>> }).logs;
    expect(log).toMatchObject({ command: 'run', baseURL: 'http://localhost:3000', exitCode: 3, durationMs: 61000, passes: 9 });
  });

  it('prints a time under a minute as tenths of a second, and a longer one as minutes and seconds', async () => {
    const times = [0, 59_940, 59_960, 60_000, 3_599_000];
    const passes = times.map((ms, i): [number, LogEvent] => [i + 1, passEnd('/a', 375, ms)]);
    const { dir } = await logFolder({ [SHOW_ID]: lines([[0, START], ...passes]) });
    const r = await runLogs(['show'], dir);
    expect(r.out.split('\n').slice(5, 11)).toEqual([
      'TIME      ROUTE  WIDTH  KIND  FINDINGS  DURATION',
      '22:15:01  /a     375    page  0         0.0s',
      '22:15:02  /a     375    page  0         59.9s',
      '22:15:03  /a     375    page  0         1m 0s',
      '22:15:04  /a     375    page  0         1m 0s',
      '22:15:05  /a     375    page  0         59m 59s',
    ]);
  });

  it('no logs is exit 0 with an empty stdout and one line on stderr', async () => {
    const { dir } = await logFolder();
    const r = await runLogs(['list'], dir);
    expect(r).toEqual({ code: 0, out: '', err: `no logs found in ${dir}\n` });
    const json = await runLogs(['list', '--json'], dir);
    expect(JSON.parse(json.out)).toEqual({ logDir: dir, logs: [] });
    expect(json.err).toBe(`no logs found in ${dir}\n`);
  });

  it('a log folder that does not exist yet is the same: exit 0, one line, no warning, and the folder is not made', async () => {
    const root = await makeTempDir('sj-logs-');
    const dir = join(root, 'not-yet', 'logs');
    const r = await runLogs(['list'], dir);
    expect(r).toEqual({ code: 0, out: '', err: `no logs found in ${dir}\n` });
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(root, 'not-yet'))).toBe(false);
  });

  it('with no home folder and no SMOKEJUMPER_LOG_DIR exits 2 and names both variables', async () => {
    const r = await runLogs(['list'], null);
    expect(r).toEqual({ code: 2, out: '', err: 'error: no log folder: set HOME or SMOKEJUMPER_LOG_DIR\n' });
  });

  it('skips a line that is not JSON and says how many (in show)', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: [...SHOW_LINES.slice(0, 3), 'not json\n', '42\n', '[]\n', '{"event":"nope"}\n', '\n', ...SHOW_LINES.slice(3)] });
    const r = await runLogs(['show'], dir);
    expect(r.code).toBe(0);
    expect(r.err).toBe(`warning: 4 lines of ${SHOW_ID} could not be read\n`);
    expect(r.out).toContain('22:15:02  /p/1');
  });
});

describe('smokejumper logs show', () => {
  it('prints the passes in file order, and --sort duration puts the longest first', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const file = await runLogs(['show'], dir);
    expect(file.code).toBe(0);
    expect(file.err).toBe('');
    expect(file.out.split('\n')).toEqual([
      `log: ${SHOW_ID} (run, exit 1, 1m 12s)`,
      'tool: smokejumper 0.3.0',
      `run: ${SHOW_ID} (http://localhost:3000)`,
      `file: ${join(dir, `${SHOW_ID}.jsonl`)}`,
      '',
      'TIME      ROUTE      WIDTH  KIND  FINDINGS  DURATION',
      '22:15:01  /checkout  375    page  1         1.5s',
      '22:15:02  /p/1       1440   page  0         2.4s',
      '22:15:03  /p/2       375    page  0         0.8s',
      '22:15:04  /p/2       1440   page  0         skipped',
      '',
      '1 warnings, 0 errors (--json lists them)',
      '',
    ]);
    const byDuration = await runLogs(['show', '--sort', 'duration'], dir);
    expect(byDuration.out.split('\n').slice(6, 10)).toEqual([
      '22:15:02  /p/1       1440   page  0         2.4s',
      '22:15:01  /checkout  375    page  1         1.5s',
      '22:15:03  /p/2       375    page  0         0.8s',
      '22:15:04  /p/2       1440   page  0         skipped',
    ]);
  });

  it('finds a log by an id that carries a computer name', async () => {
    const hostId = '20261219-221500-dev-macbook-pro-a1b2';
    const { dir } = await logFolder({ [hostId]: SHOW_LINES });
    const shown = await runLogs(['show', hostId], dir);
    expect(shown.code).toBe(0);
    expect(shown.err).toBe('');
    expect(shown.out).toContain(`log: ${hostId} (run, exit 1, 1m 12s)`);
    expect(shown.out).toContain('22:15:01  /checkout  375    page  1         1.5s');
    // control: the id of the short shape names no log in this folder
    expect((await runLogs(['show', SHOW_ID], dir)).code).toBe(2);
  });

  it('a run id names the same log as latest and as <name>/<id>', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES, '20261218-090000-ffff': LIST_FILES()['20261218-090000-ffff'] as string[] });
    const latest = await runLogs(['show', 'latest'], dir);
    expect((await runLogs(['show'], dir)).out).toBe(latest.out);
    expect((await runLogs(['show', SHOW_ID], dir)).out).toBe(latest.out);
    expect((await runLogs(['show', `pr-42/${SHOW_ID}`], dir)).out).toBe(latest.out);
    // control: another id is another log
    expect((await runLogs(['show', '20261218-090000-ffff'], dir)).out).not.toBe(latest.out);
  });

  it('--sort route orders by route, then width', async () => {
    const mixed = lines([
      [0, START],
      [1, passEnd('/p/2', 1440, 1000)],
      [2, passEnd('/checkout', 1440, 2000)],
      [3, passEnd('/p/2', 375, 3000)],
      [4, passEnd('/checkout', 375, 4000)],
    ]);
    const { dir } = await logFolder({ [SHOW_ID]: mixed });
    const r = await runLogs(['show', '--sort', 'route'], dir);
    // the width is compared as a number: 375 comes before 1440
    expect(r.out.split('\n').slice(6, 10)).toEqual([
      '22:15:04  /checkout  375    page  0         4.0s',
      '22:15:02  /checkout  1440   page  0         2.0s',
      '22:15:03  /p/2       375    page  0         3.0s',
      '22:15:01  /p/2       1440   page  0         1.0s',
    ]);
  });

  it('--route keeps only matching routes', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const routesOf = (out: string): string[] => out.split('\n').slice(6).filter((l) => /^\d\d:/.test(l)).map((l) => l.slice(10).trim().split(/\s+/)[0] as string);
    expect(routesOf((await runLogs(['show', '--route', '/p/**'], dir)).out)).toEqual(['/p/1', '/p/2', '/p/2']);
    // control: with no flag the three routes are there
    expect(routesOf((await runLogs(['show'], dir)).out)).toEqual(['/checkout', '/p/1', '/p/2', '/p/2']);
  });

  it('--slowest 2 prints the two longest passes', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const r = await runLogs(['show', '--slowest', '2'], dir);
    expect(r.out.split('\n').slice(5)).toEqual([
      'TIME      ROUTE      WIDTH  KIND  FINDINGS  DURATION',
      '22:15:02  /p/1       1440   page  0         2.4s',
      '22:15:01  /checkout  375    page  1         1.5s',
      '',
      '1 warnings, 0 errors (--json lists them)',
      '',
    ]);
  });

  it('--json prints the stored objects as they are', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const r = await runLogs(['show', '--json', '--slowest', '1'], dir);
    const data = JSON.parse(r.out) as Record<string, unknown>;
    expect(Object.keys(data)).toEqual(['file', 'start', 'run', 'passes', 'findings', 'warnings', 'errors', 'result', 'end']);
    expect(data['file']).toBe(join(dir, `${SHOW_ID}.jsonl`));
    expect(data['passes']).toEqual([
      { log: 'smokejumper', v: 1, t: '2026-12-19T22:15:02.000Z', event: 'pass-end', label: '/p/1@1440', route: '/p/1', url: 'http://localhost:3000/p/1', width: 1440, kind: 'page', outcome: 'ok', findings: 0, ms: 2400 },
    ]);
    expect(data['warnings']).toEqual([{ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:05.000Z', event: 'warning', text: 'slow page /p/1' }]);
    expect(data['errors']).toEqual([]);
    expect((data['end'] as { ms: number }).ms).toBe(72000);
  });

  it.each([
    [['show', '../../etc/passwd'], 'unknown log "../../etc/passwd"'],
    [['show', '20261219-221500-ffff'], 'unknown log "20261219-221500-ffff"'],
    [['show', '--sort', 'size'], '--sort must be one of time, duration, route (got "size")'],
    [['show', '--slowest', '0'], '--slowest must be a whole number from 1 to 1000'],
    [['show', '--slowest', '1001'], '--slowest must be a whole number from 1 to 1000'],
    [['show', '--slowest', '3', '--sort', 'route'], '--slowest orders by duration; leave --sort out'],
    [['show', '--slowest', '3', '--sort', 'time'], '--slowest orders by duration; leave --sort out'],
    [['list', '--limit', 'x'], '--limit must be a whole number from 1 to 1000'],
    [['list', '--limit', '0'], '--limit must be a whole number from 1 to 1000'],
  ])('%j exits 2 and says %s', async (args, text) => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const r = await runLogs(args, dir);
    expect(r.code).toBe(2);
    expect(r.out).toBe('');
    expect(r.err).toContain(`error: ${text}`);
  });

  it('a bad flag is reported before the folder is looked at', async () => {
    const r = await runLogs(['show', '--slowest', '0'], null);
    expect(r.code).toBe(2);
    expect(r.err).toContain('--slowest must be a whole number from 1 to 1000');
  });

  it('--slowest with --sort duration is allowed', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    expect((await runLogs(['show', '--slowest', '1', '--sort', 'duration'], dir)).code).toBe(0);
  });

  it('an unknown log lists the most recent ids, newest first, at most 5, and prints the argument as plain text', async () => {
    const ids = ['20261219-000001-0001', '20261219-000002-0002', '20261219-000003-0003', '20261219-000004-0004', '20261219-000005-0005', '20261219-000006-0006'];
    const { dir } = await logFolder(Object.fromEntries(ids.map((id) => [id, SHOW_LINES])));
    const r = await runLogs(['show', 'x\u001b[31m\u009b'], dir);
    expect(r.code).toBe(2);
    expect(r.err).toBe(`error: unknown log "x [31m " in ${dir}. Most recent logs: ${[...ids].reverse().slice(0, 5).join(', ')}\n`);
    const none = await logFolder();
    expect((await runLogs(['show', 'nope'], none.dir)).err).toBe(`error: unknown log "nope" in ${none.dir}. Most recent logs: (none)\n`);
  });

  it('a log folder that does not exist is an unknown log for show, and is not made', async () => {
    const root = await makeTempDir('sj-logs-');
    const dir = join(root, 'not-yet');
    const r = await runLogs(['show'], dir);
    expect(r).toEqual({ code: 2, out: '', err: `error: unknown log "latest" in ${dir}. Most recent logs: (none)\n` });
    expect(existsSync(dir)).toBe(false);
  });

  it('refuses a log larger than 16 MiB and reads one of exactly 16 MiB as far as it goes', async () => {
    const { dir } = await logFolder();
    const big = join(dir, `${SHOW_ID}.jsonl`);
    writeFileSync(big, '');
    truncateSync(big, 16 * 1024 * 1024 + 1);
    const refused = await runLogs(['show', SHOW_ID], dir);
    expect(refused).toEqual({ code: 2, out: '', err: `error: log "${SHOW_ID}" is larger than 16 MiB; it was not read\n` });
    truncateSync(big, 16 * 1024 * 1024);
    const allowed = await runLogs(['show', SHOW_ID], dir);
    expect(allowed.code).toBe(0);
  });
});

describe('smokejumper logs reads only regular files, as plain text', () => {
  const link = it.skipIf(process.platform === 'win32');

  link('refuses a log that is a link and does not read its target', async () => {
    const { root, dir } = await logFolder({ '20261219-221500-a1b2': SHOW_LINES });
    const target = join(root, 'victim.jsonl');
    writeFileSync(target, lines([[0, { ...START, command: MARKER, tool: MARKER }]]).join(''));
    symlinkSync(target, join(dir, '20261219-230000-dead.jsonl'));
    const show = await runLogs(['show', '20261219-230000-dead'], dir);
    expect(show).toEqual({ code: 2, out: '', err: 'error: log "20261219-230000-dead" is a link; it was not read\n' });
    // the newest log is the link, so `latest` is refused too
    expect((await runLogs(['show'], dir)).err).toContain('is a link; it was not read');
    const list = await runLogs(['list'], dir);
    expect(list.out + list.err).not.toContain(MARKER);
    expect(list.err).toBe(`warning: 1 entry of ${dir} is not a log file\n`);
    expect(list.out).toContain('20261219-221500-a1b2');
    // control: the same content in a regular file is read and shows the marker
    writeFileSync(join(dir, '20261219-230001-dead.jsonl'), lines([[0, { ...START, command: MARKER, tool: MARKER }]]).join(''));
    expect((await runLogs(['show', '20261219-230001-dead'], dir)).out).toContain(MARKER);
  });

  // the test would hang, and time out, if the FIFO were opened for a blocking read
  link('show refuses a log that is a FIFO and returns at once', async () => {
    const { dir } = await logFolder();
    execFileSync('mkfifo', [join(dir, `${SHOW_ID}.jsonl`)]);
    const r = await runLogs(['show', SHOW_ID], dir);
    expect(r).toEqual({ code: 2, out: '', err: `error: log "${SHOW_ID}" is not a regular file; it was not read\n` });
  });

  link('list leaves a FIFO out, says so, and still lists the real log beside it', async () => {
    const { dir } = await logFolder({ '20261219-100000-0001': SHOW_LINES });
    execFileSync('mkfifo', [join(dir, '20261219-230000-beef.jsonl')]);
    const r = await runLogs(['list'], dir);
    expect(r.code).toBe(0);
    expect(r.out.split('\n').map((l) => l.slice(0, 20))).toEqual(['ID                  ', '20261219-100000-0001', '']);
    expect(r.err).toBe(`warning: 1 entry of ${dir} is not a log file\n`);
    execFileSync('mkfifo', [join(dir, '20261219-230001-beef.jsonl')]);
    expect((await runLogs(['list'], dir)).err).toBe(`warning: 2 entries of ${dir} are not log files\n`);
  });

  link('a folder in place of a log is not read either', async () => {
    const { dir } = await logFolder();
    mkdirSync(join(dir, `${SHOW_ID}.jsonl`));
    expect(await runLogs(['show', SHOW_ID], dir)).toEqual({ code: 2, out: '', err: `error: log "${SHOW_ID}" is not a regular file; it was not read\n` });
  });

  link('a log folder that others can write is named once, and the logs are still listed', async () => {
    const { dir } = await logFolder({ '20261219-221500-a1b2': SHOW_LINES });
    chmodSync(dir, 0o777);
    const r = await runLogs(['list'], dir);
    expect(r.code).toBe(0);
    expect(r.out).toContain('20261219-221500-a1b2');
    const warnings = r.err.split('\n').filter((l) => l !== '');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^warning: .*; its logs may not be yours$/);
    expect((await runLogs(['show'], dir)).err.split('\n').filter((l) => l !== '')).toHaveLength(1);
    // control: a private folder has no such line
    chmodSync(dir, 0o700);
    expect((await runLogs(['list'], dir)).err).toBe('');
  });

  /** a log written by hand: logLine would strip the controls this test is about */
  const HOSTILE_ROUTE = '/a\u001b[31m\u009b31m\u202e\u2066\u2069\u007f\n::error::x';
  // a column of the list table (the command and the target), so the list tests below see the controls
  const HOSTILE_COMMAND = 'ru\u009b2J\u202en\u2066x\u007f\n::error::y';
  const HOSTILE_TARGET = 'http://h/\u009b\u2067\u202e\u001b[2J';
  const hostile = (): string[] => [
    `${JSON.stringify({ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:00.000Z', ...START, command: HOSTILE_COMMAND, tool: '\u001b[2J0.3.0' })}\n`,
    `${JSON.stringify({ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:00.000Z', ...RUN, baseURL: HOSTILE_TARGET })}\n`,
    `${JSON.stringify({ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:01.000Z', ...passEnd(HOSTILE_ROUTE, 375, 5), kind: 'pa\u009bge' })}\n`,
    `${JSON.stringify({ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:02.000Z', event: 'warning', text: 'w\u009b2J' })}\n`,
  ];
  /** what a terminal acts on: C0 but newline and tab, DEL, C1, the bidi embeddings, overrides and isolates */
  const TERMINAL_CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

  it('a route with an escape sequence is printed as plain text', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: hostile() });
    // control: the file holds the raw controls, so the output is clean only because of the command
    for (const raw of ['\u009b', '\u202e', '\u2066', '\u2069', '\u007f']) expect(hostile().join('')).toContain(raw);
    const r = await runLogs(['show'], dir);
    expect(r.code).toBe(0);
    for (const text of [r.out, r.err]) expect(text).not.toMatch(TERMINAL_CONTROLS);
    expect(r.out.split('\n').filter((l) => l.startsWith('::'))).toEqual([]);
    expect(r.out.split('\n').some((l) => l.includes('::error::x'))).toBe(true);
  });

  it('list prints the command and the target of a log as plain text, one row for one log', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: hostile() });
    const r = await runLogs(['list'], dir);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    expect(r.out).not.toMatch(TERMINAL_CONTROLS);
    // the header, one row (the newline of the command is a space) and the end of the text
    const rows = r.out.split('\n');
    expect(rows).toHaveLength(3);
    expect(rows[1]).toContain('ru 2Jnx ::error::y');
    expect(rows[1]).toContain('http://h/ [2J');
  });

  it('--json output holds no raw C1 or bidi control and parses to the stored value', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: hostile() });
    const r = await runLogs(['show', '--json'], dir);
    expect(r.out).not.toMatch(/[\u007f-\u009f]/);
    expect(r.out).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/);
    // the escapes are written out, so a reader that decodes them gets the stored text back
    expect(r.out).toContain('\\u009b31m');
    expect(r.out).toContain('\\u202e');
    expect(r.out).toContain('\\u2066\\u2069\\u007f');
    expect((JSON.parse(r.out) as { passes: Array<{ route: string }> }).passes[0]?.route).toBe(HOSTILE_ROUTE);
  });

  it('list --json escapes the controls JSON leaves raw, and parses to the stored command and target', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: hostile() });
    const r = await runLogs(['list', '--json'], dir);
    expect(r.out).not.toMatch(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(r.out).toContain('\\u009b2J\\u202en\\u2066x\\u007f');
    const [log] = (JSON.parse(r.out) as { logs: Array<{ command: string; baseURL: string; tool: string }> }).logs;
    expect(log?.command).toBe(HOSTILE_COMMAND);
    expect(log?.baseURL).toBe(HOSTILE_TARGET);
    expect(log?.tool).toBe('\u001b[2J0.3.0');
  });
});

describe('smokejumper logs holds its output and its time to the size of the log, not to what one value makes of it', () => {
  /** a log line written by hand: logLine cuts a text at 500 characters, and a log that was edited is not cut */
  const raw = (at: number, event: Record<string, unknown>): string =>
    `${JSON.stringify({ log: 'smokejumper', v: 1, t: new Date(T0 + at * 1000).toISOString(), ...event })}\n`;
  const CUT = `/${'a'.repeat(198)}…`;

  it('show cuts a long route to 200 characters, so the table is not rows times the longest route', async () => {
    const rows = Array.from({ length: 40 }, (_, i) => raw(i + 1, { ...passEnd('/p', 375, 5), route: `/${'a'.repeat(100_000)}` }));
    const { dir } = await logFolder({ [SHOW_ID]: [raw(0, START), ...rows, raw(50, { ...passEnd('/short', 1440, 7) })] });
    const r = await runLogs(['show'], dir);
    expect(r.code).toBe(0);
    const table = r.out.split('\n').filter((l) => /^\d\d:\d\d:\d\d /.test(l));
    expect(table).toHaveLength(41);
    expect(table[0]).toBe(`22:15:01  ${CUT}  375    page  0         0.0s`);
    expect(table[40]).toBe(`22:15:50  /short${' '.repeat(200 - '/short'.length)}  1440   page  0         0.0s`);
    expect(r.out.length).toBeLessThan(41 * 260);
  });

  it('a route of exactly 200 characters is printed whole and one of 201 is cut', async () => {
    const at200 = `/${'b'.repeat(199)}`;
    const { dir } = await logFolder({ [SHOW_ID]: [raw(0, START), raw(1, { ...passEnd('/x', 375, 5), route: at200 }), raw(2, { ...passEnd('/x', 375, 5), route: `${at200}c` })] });
    const r = await runLogs(['show'], dir);
    expect(r.out).toContain(`22:15:01  ${at200}  375`);
    expect(r.out).toContain(`22:15:02  /${'b'.repeat(198)}…  375`);
  });

  it('list cuts a long command and target to 200 characters', async () => {
    const files = Object.fromEntries(
      ['20261219-000001-0001', '20261219-000002-0002', '20261219-000003-0003'].map((id) => [
        id,
        [raw(0, { ...START, command: `r${'u'.repeat(9000)}` }), raw(0, { ...RUN, baseURL: `http://h/${'p'.repeat(9000)}` }), raw(1, { event: 'end', exitCode: 0, ms: 800, passes: 1 })],
      ]),
    );
    const { dir } = await logFolder(files);
    const r = await runLogs(['list'], dir);
    expect(r.code).toBe(0);
    const rows = r.out.split('\n').filter((l) => l !== '');
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row.length).toBeLessThan(200 + 330);
    expect(rows[1]).toContain(`${`r${'u'.repeat(198)}…`}  0     0.8s  1       http://h/${'p'.repeat(190)}…`);
  });

  it('show prints a log of 300000 rows (the widths are not found by spreading the rows into one call)', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: [raw(0, START), '{"event":"pass-end"}\n'.repeat(300_000)] });
    const r = await runLogs(['show'], dir);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out.split('\n').filter((l) => l.startsWith('-  '))).toHaveLength(300_000);
  });

  it('a record nested deeper than 3 levels is skipped and counted, in show and show --json', async () => {
    const nest = (depth: number): string => `${'['.repeat(depth)}${']'.repeat(depth)}`;
    const warning = (text: string, deep: string): string => `{"log":"smokejumper","v":1,"event":"warning","text":"${text}","deep":${deep}}\n`;
    const { dir } = await logFolder({
      [SHOW_ID]: [
        raw(0, START),
        // the record is level 1: an array in an object in an array is level 3 and is read, one more is not
        warning('within', '{"a":[1]}'),
        warning('over', '[[[1]]]'),
        warning('bomb', nest(3000)),
        raw(1, passEnd('/a', 375, 5)),
      ],
    });
    const json = await runLogs(['show', '--json'], dir);
    expect(json.code).toBe(0);
    expect(json.err).toBe(`warning: 2 lines of ${SHOW_ID} could not be read\n`);
    expect(json.out.length).toBeLessThan(5000);
    const data = JSON.parse(json.out) as { warnings: Array<{ text: string; deep: unknown }>; passes: unknown[] };
    expect(data.warnings.map((w) => w.text)).toEqual(['within']);
    expect(data.warnings[0]?.deep).toEqual({ a: [1] });
    expect(data.passes).toHaveLength(1);
    const text = await runLogs(['show'], dir);
    expect(text.out).toContain('1 warnings, 0 errors');
  });

  it('a bracket inside a string does not count as nesting', async () => {
    const line = `{"log":"smokejumper","v":1,"event":"warning","text":"${'[{'.repeat(50)}\\"${']'.repeat(10)}"}\n`;
    const { dir } = await logFolder({ [SHOW_ID]: [raw(0, START), line] });
    const r = await runLogs(['show', '--json'], dir);
    expect(r.err).toBe('');
    expect((JSON.parse(r.out) as { warnings: unknown[] }).warnings).toHaveLength(1);
  });

  it('--route does not match a route longer than 500 characters (the longest the writer writes), and matches one of exactly 500', async () => {
    const at500 = `/${'a'.repeat(499)}`;
    const { dir } = await logFolder({
      [SHOW_ID]: [raw(0, START), raw(1, { ...passEnd('/x', 375, 5), route: at500 }), raw(2, { ...passEnd('/x', 375, 5), route: `${at500}a` }), raw(3, passEnd('/short', 375, 5))],
    });
    const routeLengths = async (glob: string): Promise<number[]> => {
      const r = await runLogs(['show', '--json', '--route', glob], dir);
      return (JSON.parse(r.out) as { passes: Array<{ route: string }> }).passes.map((p) => p.route.length);
    };
    expect(await routeLengths('/**')).toEqual([500, 6]);
    // control: without the flag all three passes are there
    const all = await runLogs(['show', '--json'], dir);
    expect((JSON.parse(all.out) as { passes: unknown[] }).passes).toHaveLength(3);
  });

  describe('--route is a glob the matcher can answer in bounded time (exit 2 before any log is read)', () => {
    const REFUSED = (glob: string): string => `error: --route allows at most 2 runs of * (** is one run) and none of ( ) { } [ ] \\ (got "${glob}")\n`;
    // each shape was measured on a route of a hundred characters or fewer to take seconds to hours: stars that can each give back, groups, alternations
    it.each([
      ['three runs of **', '/**a**a**b'],
      ['one ** and three single *', '/**/a*a*a*b'],
      ['three single * with ?', '/?*?*?*c'],
      ['an extglob that repeats', '*(a*)b'],
      ['a group that repeats', '(a|aa)+b'],
      ['braces that repeat', '{a,aa}{a,aa}{a,aa}b'],
      ['a bracket class that repeats (32 s on 4 repeats)', '[a]+[a]+[a]+[a]+b'],
      ['a backslash, which hides a character from the check', 'a\\+b'],
    ])('refuses %s: %s', async (_name, glob) => {
      const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
      const r = await runLogs(['show', '--route', glob], dir);
      expect(r.code).toBe(2);
      expect(r.out).toBe('');
      expect(r.err).toBe(REFUSED(glob));
    });

    it('refuses a glob over 200 characters', async () => {
      const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
      const r = await runLogs(['show', '--route', `/${'a'.repeat(200)}`], dir);
      expect(r.code).toBe(2);
      expect(r.err).toBe('error: --route must be at most 200 characters (got 201)\n');
    });

    it('is read before the log folder is looked at, as every flag is', async () => {
      const root = await makeTempDir('sj-logs-');
      const r = await runLogs(['show', '--route', '/**a**a**b'], join(root, 'not-there'));
      expect(r.code).toBe(2);
      expect(r.err).toBe(REFUSED('/**a**a**b'));
    });

    it('prints the glob as plain text in the refusal', async () => {
      const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
      const r = await runLogs(['show', '--route', '(\u001b[31m\u009b\u202e'], dir);
      expect(r.code).toBe(2);
      expect(r.err).not.toMatch(/[\u001b\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    });

    it('still filters with a glob of two runs of * (the control of the refusals), over many long routes', async () => {
      const long = `/${'a'.repeat(499)}`;
      const rows = Array.from({ length: 300 }, (_, i) => raw(i + 1, { ...passEnd('/x', 375, 5), route: long }));
      const { dir } = await logFolder({ [SHOW_ID]: [raw(0, START), ...rows, raw(400, passEnd('/p/1', 375, 5))] });
      const routes = async (glob: string): Promise<string[]> => {
        const r = await runLogs(['show', '--json', '--route', glob], dir);
        expect(r.code).toBe(0);
        return (JSON.parse(r.out) as { passes: Array<{ route: string }> }).passes.map((p) => p.route);
      };
      // two runs, a literal that is in every long route and a letter that is in none: all of the work, no match
      expect(await routes('/*a*b')).toEqual([]);
      expect(await routes('**/p/*')).toEqual(['/p/1']);
      expect(await routes('/**a*')).toHaveLength(300);
    });

    it('orderPasses itself refuses such a glob, so a caller that skipped the check cannot hang', () => {
      expect(() => orderPasses([{ event: 'pass-end', route: '/a' }], { route: '/**a**a**b' })).toThrow(/--route allows at most 2 runs/);
    });
  });
});

describe('smokejumper logs writes a table in pieces and keeps the columns of a number a number', () => {
  const WIDE = 'w'.repeat(300);

  /** runLogs, also recording the length of each piece written to stdout */
  async function runLogsChunks(args: string[], dir: string) {
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    const pieces: number[] = [];
    const io = {
      ...f.io,
      out: (t: string): void => {
        pieces.push(t.length);
        f.io.out(t);
      },
    };
    const code = await programWith(registerLogs, io).run(['logs', ...args]);
    return { code, out: f.stdout(), err: f.stderr(), pieces };
  }

  it('a row with a 300-character value in every column, among 20000 empty rows, makes no row wider than the cells and no piece larger than 200 KB', async () => {
    const wide = `${JSON.stringify({ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:01.000Z', event: 'pass-end', route: `/${WIDE}`, width: WIDE, kind: WIDE, findings: WIDE, ms: 5 })}\n`;
    const rows = 20_000;
    const { dir } = await logFolder({ [SHOW_ID]: [wide, '{"event":"pass-end"}\n'.repeat(rows)] });
    const r = await runLogsChunks(['show'], dir);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    // the wide row: the route is cut at 200, the kind at 16, a width and a finding count that are not numbers are `-`
    expect(r.out).toContain(`22:15:01  /${'w'.repeat(198)}…  -${' '.repeat(4)}  ${'w'.repeat(15)}…  -${' '.repeat(7)}  0.0s\n`);
    // each of the 20001 rows is 8 + 200 + 5 + 16 + 8 + a duration, joined by five gaps of two: under 260 characters
    expect(r.out.length).toBeLessThan((rows + 1) * 260);
    expect(r.pieces.reduce((widest, n) => Math.max(widest, n), 0)).toBeLessThan(200_000);
    expect(r.pieces.length).toBeGreaterThan(10);
  });

  describe('backpressure: the next piece waits until the reader has taken the last one', () => {
    /** A reader that takes what is written only when asked to drain, and never lets a write start while a drain is under way. */
    async function runSlowReader(args: string[], dir: string, withDrain: boolean) {
      const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
      let waiting = 0;
      let peakWaiting = 0;
      let drains = 0;
      let draining = false;
      let writesWhileDraining = 0;
      const io = {
        ...f.io,
        out: (t: string): void => {
          if (draining) writesWhileDraining += 1;
          waiting += t.length;
          peakWaiting = Math.max(peakWaiting, waiting);
          f.io.out(t);
        },
        ...(withDrain
          ? {
              drained: async (): Promise<void> => {
                drains += 1;
                draining = true;
                // the reader takes its time: a macrotask later, everything that was waiting is gone
                await new Promise<void>((resolve) => setImmediate(resolve));
                waiting = 0;
                draining = false;
              },
            }
          : {}),
      };
      const code = await programWith(registerLogs, io).run(['logs', ...args]);
      return { code, out: f.stdout(), err: f.stderr(), peakWaiting, drains, writesWhileDraining };
    }

    const manyRows = async () => {
      const wide = `${JSON.stringify({ log: 'smokejumper', v: 1, t: '2026-12-19T22:15:01.000Z', event: 'pass-end', route: `/${WIDE}`, width: 375, kind: 'page', findings: 1, ms: 5 })}\n`;
      return (await logFolder({ [SHOW_ID]: [wide, '{"event":"pass-end"}\n'.repeat(20_000)] })).dir;
    };

    it('logs show waits after each piece, so at most one piece is waiting, and prints the same text as without a reader that waits', async () => {
      const dir = await manyRows();
      const slow = await runSlowReader(['show'], dir, true);
      const free = await runSlowReader(['show'], dir, false);
      expect(slow.code).toBe(0);
      expect(slow.writesWhileDraining).toBe(0);
      // 20001 rows in pieces of 500 is 41 pieces after the head; each is waited for
      expect(slow.drains).toBeGreaterThanOrEqual(41);
      expect(slow.peakWaiting).toBeLessThan(200_000);
      expect(slow.out).toBe(free.out);
      // control: with no waiting, everything that was written is waiting at once, and it is far more than a piece
      expect(free.peakWaiting).toBe(free.out.length);
      expect(free.peakWaiting).toBeGreaterThan(1_000_000);
    });

    it('logs list waits after each piece too (a list of 1200 logs is three pieces)', async () => {
      const files = Object.fromEntries(
        Array.from({ length: 1200 }, (_, i) => [`20261219-${String(1000000 + i).slice(1)}-0001`, [raw0(0, { ...START, command: 'run' }), raw0(1, { event: 'end', exitCode: 0, ms: 800, passes: 1 })]]),
      );
      const { dir } = await logFolder(files);
      const slow = await runSlowReader(['list', '--limit', '1000'], dir, true);
      expect(slow.code).toBe(0);
      expect(slow.writesWhileDraining).toBe(0);
      expect(slow.drains).toBeGreaterThanOrEqual(2);
    });
  });

  it('a width and a finding count that are text print as - and a number prints as it is', async () => {
    const { dir } = await logFolder({
      [SHOW_ID]: [
        raw0(1, { ...passEnd('/a', 375, 5), width: '375', findings: '3' }),
        raw0(2, passEnd('/b', 1440, 5, { findings: 2 })),
      ],
    });
    const r = await runLogs(['show'], dir);
    const rows = r.out.split('\n').filter((l) => /^\d\d:\d\d:\d\d /.test(l));
    expect(rows).toEqual([
      '22:15:01  /a     -      page  -         0.0s',
      '22:15:02  /b     1440   page  2         0.0s',
    ]);
  });

  it('list and show print the same text when written in pieces (a list of 1200 logs crosses a piece)', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 1200 }, (_, i) => [`20261219-${String(1000000 + i).slice(1)}-0001`, [raw0(0, { ...START, command: 'run' }), raw0(1, { event: 'end', exitCode: 0, ms: 800, passes: 1 })]]),
    );
    const { dir } = await logFolder(files);
    const r = await runLogsChunks(['list', '--limit', '1000'], dir);
    expect(r.code).toBe(0);
    const rows = r.out.split('\n');
    expect(rows).toHaveLength(1002);
    expect(rows[0]).toBe('ID                    STARTED           COMMAND  EXIT  TIME  PASSES  TARGET');
    expect(rows[1]).toBe('20261219-001199-0001  2026-12-19 22:15  run      0     0.8s  1       -');
    expect(rows[1000]).toBe('20261219-000200-0001  2026-12-19 22:15  run      0     0.8s  1       -');
    expect(r.pieces.length).toBeGreaterThan(2);
  });
});

/** a log line written by hand, as `raw` of the describe above (logLine cuts texts, and a log that was edited is not cut) */
describe('smokejumper logs on a terminal (D340)', () => {
  const BOLD = (text: string): string => `\u001b[1m${text}\u001b[22m`;
  const DIM = (text: string): string => `\u001b[2m${text}\u001b[22m`;

  async function onTty(args: string[], dir: string, env: Record<string, string | undefined> = {}) {
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir, ...env });
    f.io.stdoutIsTTY = true;
    const code = await programWith(registerLogs, f.io).run(['logs', ...args]);
    return { code, out: f.stdout(), err: f.stderr() };
  }

  it('list writes the table head in bold and the rows as they are, with the columns where they are on a pipe', async () => {
    const { dir } = await logFolder(LIST_FILES());
    const tty = await onTty(['list'], dir);
    const pipe = await runLogs(['list'], dir);
    const [head, ...rows] = tty.out.split('\n');
    expect(head).toBe(BOLD('ID                    STARTED           COMMAND  EXIT  TIME    PASSES  TARGET'));
    expect(rows).toEqual(pipe.out.split('\n').slice(1));
    expect(tty.out.replace(/\u001b\[\d+m/g, '')).toBe(pipe.out);
  });

  it('show writes the table head in bold and a skipped duration dim, and nothing else changes', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const tty = await onTty(['show'], dir);
    const pipe = await runLogs(['show'], dir);
    const out = tty.out.split('\n');
    expect(out[5]).toBe(BOLD('TIME      ROUTE      WIDTH  KIND  FINDINGS  DURATION'));
    expect(out[9]).toBe(`22:15:04  /p/2       1440   page  0         ${DIM('skipped')}`);
    expect(out[6]).toBe('22:15:01  /checkout  375    page  1         1.5s');
    expect(tty.out.replace(/\u001b\[\d+m/g, '')).toBe(pipe.out);
  });

  it('a route called skipped is not dimmed: only the duration cell is', async () => {
    const lineSet = lines([[0, START], [0, RUN], [1, passEnd('skipped', 375, 900)]]);
    const { dir } = await logFolder({ [SHOW_ID]: lineSet });
    const tty = await onTty(['show'], dir);
    expect(tty.out).toContain('22:15:01  skipped  375');
    expect(tty.out).not.toContain(DIM('skipped'));
  });

  it.each([
    ['NO_COLOR', { NO_COLOR: '1' }, ['show']],
    ['SMOKEJUMPER_PLAIN', { SMOKEJUMPER_PLAIN: '1' }, ['show']],
    ['CI', { CI: 'true' }, ['show']],
    ['--json', {}, ['show', '--json']],
    ['NO_COLOR', { NO_COLOR: '1' }, ['list']],
    ['SMOKEJUMPER_PLAIN', { SMOKEJUMPER_PLAIN: '1' }, ['list']],
    ['CI', { CI: 'true' }, ['list']],
    ['--json', {}, ['list', '--json']],
  ] as const)('with %s on a terminal %j the output of %j holds no escape sequence', async (_name, env, args) => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const tty = await onTty([...args], dir, env);
    expect(tty.code).toBe(0);
    expect(tty.out).not.toContain('\u001b');
    // control: the same command with none of them does colour
    expect((await onTty([...args.filter((a) => a !== '--json')], dir)).out).toContain('\u001b[1m');
  });

  it('FORCE_COLOR does not colour a pipe', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const pipe = await runLogs(['show'], dir, { FORCE_COLOR: '1' });
    expect(pipe.out).not.toContain('\u001b');
  });
});

function raw0(at: number, event: Record<string, unknown>): string {
  return `${JSON.stringify({ log: 'smokejumper', v: 1, t: new Date(T0 + at * 1000).toISOString(), ...event })}\n`;
}

describe('smokejumper logs through the program', () => {
  it('an unknown flag exits 2 and lists the accepted options', async () => {
    const { dir } = await logFolder();
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs', 'show', '--bogus'], f.io)).toBe(2);
    expect(f.stderr()).toContain("error: unknown option '--bogus'\n");
    expect(f.stderr()).toContain('accepted options for logs show: --sort <key>, --route <glob>, --slowest <n>, --json, -V, --version, --config <file>, --cwd <dir>, --quiet, --verbose\n');
    expect(f.stdout()).toBe('');
  });

  it('a mistyped subcommand exits 2 and lists the accepted commands', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs', 'shwo'], f.io)).toBe(2);
    expect(f.stderr()).toContain('accepted commands for logs: list, show\n');
    expect(f.stdout()).toBe('');
  });

  // F17: `logs bogus` runs the default command `list`, whose excess-argument error named `list`, a word the user did not type
  it('an unknown word after logs is an unknown command, in the words of every other group (spec, skills)', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs', 'bogus'], f.io)).toBe(2);
    expect(f.stderr()).toBe(
      "error: unknown command 'bogus'\naccepted options for logs: -V, --version, --config <file>, --cwd <dir>, --quiet, --verbose\naccepted commands for logs: list, show\n",
    );
    expect(f.stdout()).toBe('');
  });

  it('a word after an explicit list is refused too and the logs are not listed', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs', 'list', 'bogus'], f.io)).toBe(2);
    expect(f.stderr()).toContain("error: too many arguments for 'list'. Expected 0 arguments but got 1: bogus.\n");
    expect(f.stdout()).toBe('');
  });

  it('a bare logs still lists (control)', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs'], f.io)).toBe(0);
    expect(f.stdout()).toContain(SHOW_ID);
  });

  it('writes no log of its own', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    expect(await runCli(['logs', 'list'], f.io)).toBe(0);
    expect(await runCli(['logs', 'show'], f.io)).toBe(0);
    const { readdirSync } = await import('node:fs');
    expect(readdirSync(dir)).toEqual([`${SHOW_ID}.jsonl`]);
  });
});

describe('logs outcome', () => {
  async function outcomeOf(args: string[], dir: string) {
    const f = fakeIo(process.cwd(), { CI: '', SMOKEJUMPER_LOG_DIR: dir });
    const code = await runCli(['logs', ...args], f.io);
    return { code, outcome: f.invocation.outcome };
  }

  it('list: counts the logs it listed', async () => {
    const { dir } = await logFolder(LIST_FILES());

    const { code, outcome } = await outcomeOf(['list'], dir);

    expect({ code, outcome }).toEqual({ code: 0, outcome: { command: 'logs', code: 0, hasConfig: null, sub: 'list', logs: Object.keys(LIST_FILES()).length } });
  });

  it('show: names that one log was read', async () => {
    const { dir } = await logFolder({ [SHOW_ID]: SHOW_LINES });

    const { code, outcome } = await outcomeOf(['show', SHOW_ID], dir);

    expect({ code, outcome }).toEqual({ code: 0, outcome: { command: 'logs', code: 0, hasConfig: null, sub: 'show', logs: 1 } });
  });
});
