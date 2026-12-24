import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeTempDir } from '../../../test/helpers/tmp';
import { type LogEvent } from '../src/log/events';
import { openRunLog, type RunLog } from '../src/log/run-log';

export const RUN_ID = '20261219-221500-abcd';

export const OWN_ID = '20261219-221501-ef01';

export const UID = process.getuid?.();

export const POSIX = process.platform !== 'win32';

/** an unprivileged user: a folder of mode 0500 refuses it, root writes anywhere */
export const CAN_REFUSE = POSIX && UID !== 0;

export const NOW = Date.parse('2026-12-19T12:00:00Z');

export const HOUR = 60 * 60 * 1000;

export const START: Extract<LogEvent, { event: 'start' }> = {
  event: 'start', command: 'run', flags: ['--json'], tool: '0.3.0', node: 'v22.0.0',
  os: { platform: 'linux', release: '6.1', arch: 'x64' }, cwd: '/work/app',
};

export const PASS_END: Extract<LogEvent, { event: 'pass-end' }> = {
  event: 'pass-end', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'page', outcome: 'ok', findings: 0, ms: 120,
};

export const warning = (text: string): LogEvent => ({ event: 'warning', text });

export interface Harness {
  dir: string;
  log: RunLog;
  warnings: string[];
  ids: { calls: number };
}

export function harness(
  dir: string,
  over: { newId?: () => string; keep?: number; why?: string; dirNull?: boolean; now?: () => number; write?: (fd: number, text: string) => void } = {},
): Harness {
  const warnings: string[] = [];
  const ids = { calls: 0 };
  const log = openRunLog({
    dir: over.dirNull ? null : dir,
    ...(over.why === undefined ? {} : { why: over.why }),
    newId: () => { ids.calls += 1; return over.newId?.() ?? OWN_ID; },
    ...(over.keep === undefined ? {} : { keep: over.keep }),
    ...(over.write === undefined ? {} : { write: over.write }),
    now: over.now ?? (() => 1000),
    warn: (line) => warnings.push(line),
    platform: process.platform,
    uid: UID,
  });
  return { dir, log, warnings, ids };
}

/** a log folder that exists, is ours and is private */
export async function privateDir(): Promise<string> {
  const root = await makeTempDir('sj-runlog-');
  const dir = join(root, 'logs');
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

export const linesOf = (file: string): Array<Record<string, unknown>> =>
  readFileSync(file, 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);

/** one of each event type, every field filled: what a line may hold is exactly these keys */
export const FINDING: Extract<LogEvent, { event: 'finding' }> = {
  event: 'finding', id: 'f1', source: 'overflow', severity: 'high', gating: true, status: 'new', route: '/', url: 'http://localhost:3100/', viewports: [375], ruleId: 'r',
};

export const SAMPLES: LogEvent[] = [
  START,
  { event: 'run', runId: RUN_ID, runRef: 'ref', runDir: '/r/dir', mode: 'run', baseURL: 'http://localhost:3100/', git: { commit: 'abc', branch: 'main', dirty: false, changedFiles: 0 }, gitReason: 'timeout' },
  { event: 'round', round: 1, pages: 2 },
  { event: 'pass-start', label: 'home@375', route: '/', url: 'http://localhost:3100/', width: 375, kind: 'page' },
  PASS_END,
  FINDING,
  warning('w'),
  { event: 'error', text: 'e' },
  { event: 'result', verdict: 'PASS', exitCode: 0, findings: 0, gating: 0, report: '/r/report.html', app: { version: '1.2.3', source: 'meta' } },
  { event: 'truncated', dropped: 4 },
  { event: 'end', exitCode: 0, ms: 5, passes: 1 },
];
