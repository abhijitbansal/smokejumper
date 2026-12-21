import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { basename, join } from 'node:path';
import { RUN_ID_PATTERN } from '@smokejumper/core';
import { pathGlobMatcher } from '@smokejumper/spec';
import { errorCode, isLogFileName } from './dir';
import { MAX_LOG_TEXT } from './events';

/** `show` refuses a file larger than this. */
export const MAX_LOG_BYTES = 16 * 1024 * 1024;
/** `list` reads at most this much of the start of each file, and ... */
export const LIST_HEAD_BYTES = 16 * 1024;
/** ... this much of the end. */
export const LIST_TAIL_BYTES = 4 * 1024;
/** The most levels a line may nest, the record itself being level 1. The writer makes two (`start.os`, `finding.viewports`); one more is room. */
export const MAX_RECORD_DEPTH = 3;
/** `--route` is not matched against a route longer than this, the longest the writer writes (`MAX_LOG_TEXT`): what matching costs grows with the square of the length. */
export const MAX_MATCHED_ROUTE = MAX_LOG_TEXT;
/** A `--route` glob is at most this long. */
export const MAX_ROUTE_GLOB = 200;
/** A `--route` glob has at most this many runs of `*` (`**` is one run). */
export const MAX_ROUTE_STAR_RUNS = 2;

/**
 * Why a `--route` glob is not accepted, or null. picomatch turns a glob into a backtracking regular expression: each run of `*` can
 * give characters back, so the cost of one match is about the length of the route to the power of the number of runs (measured:
 * `/?*?*?*c` took 56 ms on a 500-character route, where `/*a*b` took 0.4 ms), and a group, an extglob or an alternation of braces
 * can repeat, which costs time that doubles with each added character (measured: `*(a*)b` took 8.6 s on 32 characters). A `+` after a
 * bracket class is written into the expression as it is (`[a]+[a]+[a]+[a]+b` took 32 s on 499 characters, 4 repeats), and a backslash
 * hides the character after it from any check of the text. So the glob has at most two runs of `*`, none of `(`, `)`, `{`, `}`, `[`,
 * `]` and `\`, and at most `MAX_ROUTE_GLOB` characters. Every other character was read in `picomatch/lib/parse.js` (`+` is a
 * literal outside a bracket, a group or a brace; `?` is one character) and 270,000 random globs of them took at most 11 ms on a
 * 499-character route. The text is for a line of stderr.
 */
export function routeGlobProblem(glob: string): string | null {
  if (glob.length > MAX_ROUTE_GLOB) return `--route must be at most ${MAX_ROUTE_GLOB} characters (got ${glob.length})`;
  const runs = glob.match(/\*+/g)?.length ?? 0;
  if (runs > MAX_ROUTE_STAR_RUNS || /[(){}[\]\\]/.test(glob)) {
    return `--route allows at most ${MAX_ROUTE_STAR_RUNS} runs of * (** is one run) and none of ( ) { } [ ] \\ (got "${glob}")`;
  }
  return null;
}

const LOG_SUFFIX = '.jsonl';
const KNOWN_EVENTS = new Set(['start', 'config', 'run', 'round', 'pass-start', 'pass-end', 'finding', 'warning', 'error', 'result', 'truncated', 'end']);

/** One stored line of a log, as it is in the file (`log`, `v`, `t` and `event` and the fields of its type). */
export type LogRecord = Record<string, unknown>;

/** A log that is not read: `message` is the sentence for the user. `missing` is a file that is not there (a name that went away). */
export class LogRefused extends Error {
  constructor(
    readonly reason: 'missing' | 'link' | 'not-regular' | 'too-large' | 'unreadable',
    message: string,
  ) {
    super(message);
    this.name = 'LogRefused';
  }
}

export interface LogSummary {
  id: string;
  file: string;
  startedAt: string | null;
  command: string | null;
  exitCode: number | null;
  durationMs: number | null;
  passes: number | null;
  baseURL: string | null;
  tool: string | null;
  commit: string | null;
  dirty: boolean | null;
  appVersion: string | null;
}

export interface ReadLog {
  start: LogRecord | null;
  run: LogRecord | null;
  passes: LogRecord[];
  findings: LogRecord[];
  warnings: LogRecord[];
  errors: LogRecord[];
  result: LogRecord | null;
  end: LogRecord | null;
  /** lines that were not JSON, not an object or of no known `event`; an empty line is not counted */
  skipped: number;
}

const isRecord = (v: unknown): v is LogRecord => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The id of a log file name: `20261219-221500-a1b2` for `20261219-221500-a1b2.jsonl`. */
export function logIdOf(file: string): string {
  const name = basename(file);
  return name.endsWith(LOG_SUFFIX) ? name.slice(0, -LOG_SUFFIX.length) : name;
}

/** The file of a log id. The id must pass `RUN_ID_PATTERN` before a path is built from it. */
export function logFileOf(dir: string, id: string): string {
  if (!RUN_ID_PATTERN.test(id)) throw new TypeError('not a log id');
  return join(dir, `${id}${LOG_SUFFIX}`);
}

/** The ids of the log files of a folder, newest first (by name); `[]` for a folder that is not there. Any other failure is a `LogRefused`. */
export function logIds(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    const code = errorCode(e);
    if (code === 'ENOENT') return [];
    throw new LogRefused('unreadable', `cannot read the log folder ${dir} (${code})`);
  }
  return names
    .filter(isLogFileName)
    .map(logIdOf)
    .sort()
    .reverse();
}

/**
 * Opens a log for reading, the only way this module opens one. Only a regular file is read: `lstat` first (a link, a FIFO, a device,
 * a socket and a folder are refused), then `open` with O_NOFOLLOW and O_NONBLOCK, then `fstat` on the descriptor, which must again be
 * a regular file. A name that is swapped for a link or a pipe between the two tests is so not followed, and a pipe is not waited for.
 * Returns the descriptor and the size the descriptor reports; the caller closes it.
 */
function openRegular(file: string): { fd: number; size: number } {
  const id = logIdOf(file);
  const link = (): LogRefused => new LogRefused('link', `log "${id}" is a link; it was not read`);
  const notRegular = (): LogRefused => new LogRefused('not-regular', `log "${id}" is not a regular file; it was not read`);
  /** a failed file call as a refusal that names the id and the error code, never the system's message (it names paths) */
  const failed = (e: unknown): LogRefused => {
    if (e instanceof LogRefused) return e;
    const code = errorCode(e);
    if (code === 'ENOENT') return new LogRefused('missing', `log "${id}" is not there`);
    // O_NOFOLLOW on a link that took the place of the file after the lstat
    if (code === 'ELOOP') return link();
    return new LogRefused('unreadable', `log "${id}" could not be read (${code})`);
  };
  try {
    const before = lstatSync(file);
    if (before.isSymbolicLink()) throw link();
    if (!before.isFile()) throw notRegular();
  } catch (e) {
    throw failed(e);
  }
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (e) {
    throw failed(e);
  }
  try {
    const after = fstatSync(fd);
    if (!after.isFile()) throw notRegular();
    return { fd, size: after.size };
  } catch (e) {
    closeSync(fd);
    throw failed(e);
  }
}

/** `length` bytes of `fd` from `position`, or fewer when the file ends first. */
function readBytes(fd: number, position: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  let have = 0;
  while (have < length) {
    const got = readSync(fd, buffer, have, length - have, position + have);
    if (got === 0) break;
    have += got;
  }
  return buffer.subarray(0, have);
}

/**
 * Whether the JSON text of a line nests objects and arrays more than `max` levels deep. A scan of the brackets outside strings, so
 * a line of a million `[` is turned away before `JSON.parse` builds a million arrays, and no recursion is used.
 */
function nestsDeeperThan(line: string, max: number): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (inString) {
      if (c === 92) i++;
      else if (c === 34) inString = false;
    } else if (c === 34) {
      inString = true;
    } else if (c === 91 || c === 123) {
      if (++depth > max) return true;
    } else if (c === 93 || c === 125) {
      depth--;
    }
  }
  return false;
}

/**
 * The JSON object of each line that has a known `event`, in file order, and how many lines were something else. A line that nests
 * deeper than `MAX_RECORD_DEPTH` is something else: the writer makes none, and `--json` prints a value with a number of characters that
 * grows with the square of its depth.
 */
function parseLines(lines: readonly string[]): { records: LogRecord[]; skipped: number } {
  const records: LogRecord[] = [];
  let skipped = 0;
  for (const line of lines) {
    if (line.trim() === '') continue;
    if (nestsDeeperThan(line, MAX_RECORD_DEPTH)) {
      skipped++;
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }
    if (isRecord(value) && typeof value['event'] === 'string' && KNOWN_EVENTS.has(value['event'])) records.push(value);
    else skipped++;
  }
  return { records, skipped };
}

/** A whole file: the events of a log by type. Throws `LogRefused` for a file that is not a regular file or is over `MAX_LOG_BYTES`. */
export function readLog(file: string): ReadLog {
  const { fd, size } = openRegular(file);
  let content: Buffer;
  try {
    if (size > MAX_LOG_BYTES) throw new LogRefused('too-large', `log "${logIdOf(file)}" is larger than 16 MiB; it was not read`);
    content = readBytes(fd, 0, size);
  } finally {
    closeSync(fd);
  }
  const { records, skipped } = parseLines(content.toString('utf8').split('\n'));
  const log: ReadLog = { start: null, run: null, passes: [], findings: [], warnings: [], errors: [], result: null, end: null, skipped };
  for (const record of records) {
    switch (record['event']) {
      case 'start':
        log.start ??= record;
        break;
      case 'run':
        log.run ??= record;
        break;
      case 'pass-end':
        log.passes.push(record);
        break;
      case 'finding':
        log.findings.push(record);
        break;
      case 'warning':
        log.warnings.push(record);
        break;
      case 'error':
        log.errors.push(record);
        break;
      case 'result':
        log.result ??= record;
        break;
      case 'end':
        log.end ??= record;
        break;
    }
  }
  return log;
}

/** The complete lines of a chunk that starts or ends inside a line: what is cut at the edge of the file is dropped. */
function completeLines(chunk: string, cutAtStart: boolean, cutAtEnd: boolean): string[] {
  const lines = chunk.split('\n');
  if (cutAtEnd) lines.pop();
  if (cutAtStart) lines.shift();
  return lines;
}

/** The summary of one log from the first `LIST_HEAD_BYTES` and the last `LIST_TAIL_BYTES` of the file (all of it when it is no larger than both). */
function summarise(file: string): LogSummary {
  const { fd, size } = openRegular(file);
  let lines: string[];
  try {
    if (size <= LIST_HEAD_BYTES + LIST_TAIL_BYTES) {
      lines = completeLines(readBytes(fd, 0, size).toString('utf8'), false, false);
    } else {
      const head = readBytes(fd, 0, LIST_HEAD_BYTES).toString('utf8');
      const tail = readBytes(fd, size - LIST_TAIL_BYTES, LIST_TAIL_BYTES).toString('utf8');
      lines = [...completeLines(head, false, true), ...completeLines(tail, true, false)];
    }
  } finally {
    closeSync(fd);
  }
  const { records } = parseLines(lines);
  const first = (event: string): LogRecord | undefined => records.find((r) => r['event'] === event);
  const start = first('start');
  const run = first('run');
  const result = first('result');
  const end = first('end');
  const git = isRecord(run?.['git']) ? run['git'] : null;
  const app = isRecord(result?.['app']) ? result['app'] : null;
  const startedMs = typeof start?.['t'] === 'string' ? Date.parse(start['t']) : NaN;
  return {
    id: logIdOf(file),
    file,
    startedAt: Number.isFinite(startedMs) ? new Date(startedMs).toISOString() : null,
    command: text(start?.['command']),
    exitCode: count(end?.['exitCode']),
    durationMs: count(end?.['ms']),
    passes: count(end?.['passes']),
    baseURL: text(run?.['baseURL']),
    tool: text(start?.['tool']),
    commit: text(git?.['commit']),
    dirty: typeof git?.['dirty'] === 'boolean' ? git['dirty'] : null,
    appVersion: text(app?.['version']),
  };
}

/**
 * The newest `limit` logs of a folder. A file that is named like a log and is not a regular file is left out and counted in
 * `notLogs`; a file that is gone by the time it is opened is neither.
 */
export function listLogs(dir: string, limit: number): { logs: LogSummary[]; notLogs: number } {
  const logs: LogSummary[] = [];
  let notLogs = 0;
  for (const id of logIds(dir)) {
    if (logs.length >= limit) break;
    try {
      logs.push(summarise(logFileOf(dir, id)));
    } catch (e) {
      if (!(e instanceof LogRefused)) throw e;
      if (e.reason !== 'missing') notLogs++;
    }
  }
  return { logs, notLogs };
}

export type PassSort = 'time' | 'duration' | 'route';

const numberOf = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const routeOf = (record: LogRecord): string => (typeof record['route'] === 'string' ? record['route'] : '');

/**
 * The passes of a log by `route` glob (a pass whose route matches), then in the order of `sort` (`time` keeps the file order,
 * `duration` is longest first, `route` is by route, then width, then time), then cut to `slowest` when given (which is `duration`).
 * The sort is stable, so equal passes keep their file order. The glob is compiled once, is checked by `routeGlobProblem` (a glob it
 * refuses throws a `TypeError`, so a caller that skipped the check cannot make the match run for hours) and is matched only against a
 * route of at most `MAX_MATCHED_ROUTE` characters.
 */
export function orderPasses(
  passes: readonly LogRecord[],
  options: { sort?: PassSort; route?: string; slowest?: number },
): LogRecord[] {
  let kept: LogRecord[];
  if (options.route === undefined) {
    kept = [...passes];
  } else {
    const problem = routeGlobProblem(options.route);
    if (problem !== null) throw new TypeError(problem);
    const matches = pathGlobMatcher([options.route]);
    kept = passes.filter((p) => {
      const route = routeOf(p);
      return route.length <= MAX_MATCHED_ROUTE && matches(route);
    });
  }
  const sort = options.slowest === undefined ? (options.sort ?? 'time') : 'duration';
  if (sort === 'duration') kept.sort((a, b) => numberOf(b['ms']) - numberOf(a['ms']));
  if (sort === 'route') {
    kept.sort((a, b) => {
      const ra = routeOf(a);
      const rb = routeOf(b);
      if (ra !== rb) return ra < rb ? -1 : 1;
      return numberOf(a['width']) - numberOf(b['width']);
    });
  }
  return options.slowest === undefined ? kept : kept.slice(0, options.slowest);
}
