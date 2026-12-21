import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir } from '../../../test/helpers/tmp';
import { register as registerLogs } from '../src/commands/logs';
import { logLine, type LogEvent } from '../src/log/events';
import { fakeIo, programWith } from './fake-io';

export const T0 = Date.parse('2026-12-19T22:15:00.000Z');

export const COMMIT = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

export const MARKER = 'LEAKED-MARKER-7f3a';

export const START: Extract<LogEvent, { event: 'start' }> = {
  event: 'start', command: 'run', flags: ['changed'], tool: '0.3.0', node: 'v22.18.0',
  os: { platform: 'linux', release: '6.1', arch: 'x64' }, cwd: '/work/app',
};

export const RUN: LogEvent = {
  event: 'run', runId: '20261219-221500-a1b2', runRef: '20261219-221500-a1b2', runDir: '/work/app/.smokejumper/runs/20261219-221500-a1b2',
  mode: 'run', baseURL: 'http://localhost:3000', git: { commit: COMMIT, branch: 'main', dirty: false, changedFiles: 0 },
};

export function passEnd(route: string, width: number, ms: number, over: Partial<Extract<LogEvent, { event: 'pass-end' }>> = {}): LogEvent {
  return {
    event: 'pass-end', label: `${route}@${width}`, route, url: `http://localhost:3000${route}`, width, kind: 'page',
    outcome: 'ok', findings: 0, ms, ...over,
  };
}

/** The log lines of one file; `at` is the time of each event in seconds after 22:15:00 UTC. */
export function lines(events: Array<[number, LogEvent]>): string[] {
  return events.map(([at, event]) => logLine(event, T0 + at * 1000));
}

/** The run log of the show tests: four passes on three routes, in file order /checkout, /p/1, /p/2, /p/2. */
export const SHOW_ID = '20261219-221500-a1b2';

export const SHOW_LINES = lines([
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
export async function logFolder(files: Record<string, string[]> = {}): Promise<{ root: string; dir: string }> {
  const root = await makeTempDir('sj-logs-');
  const dir = join(root, 'logs');
  mkdirSync(dir, { mode: 0o700 });
  chmodSync(dir, 0o700);
  for (const [id, text] of Object.entries(files)) writeFileSync(join(dir, `${id}.jsonl`), text.join(''));
  return { root, dir };
}

export async function runLogs(args: string[], dir: string | null, env: Record<string, string | undefined> = {}) {
  const f = fakeIo(process.cwd(), dir === null ? { CI: '', ...env } : { CI: '', SMOKEJUMPER_LOG_DIR: dir, ...env });
  const code = await programWith(registerLogs, f.io).run(['logs', ...args]);
  return { code, out: f.stdout(), err: f.stderr() };
}

export const LIST_FILES = (): Record<string, string[]> => ({
  '20261219-221500-a1b2': SHOW_LINES,
  '20261219-100000-0001': lines([
    [0, { ...START, command: 'crawl' } as LogEvent],
    [0, { ...RUN, baseURL: 'http://localhost:4000' }],
    [1, { event: 'end', exitCode: 0, ms: 800, passes: 1 }],
  ]).map((l) => l.replace('2026-12-19T22:15', '2026-12-19T10:00')),
  // a log of a command that was killed: its start line and nothing else
  '20261218-090000-ffff': lines([[0, { ...START, command: 'review' } as LogEvent]]).map((l) => l.replace('2026-12-19T22:15', '2026-12-18T09:00')),
});

export function raw0(at: number, event: Record<string, unknown>): string {
  return `${JSON.stringify({ log: 'smokejumper', v: 1, t: new Date(T0 + at * 1000).toISOString(), ...event })}\n`;
}
