import { lstatSync } from 'node:fs';
import { RUN_ID_PATTERN } from '@smokejumper/core';
import type { Command } from 'commander';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { checkLogDir, logDirFor } from '../log/dir';
import { listLogs, logFileOf, logIds, LogRefused, orderPasses, readLog, routeGlobProblem, type LogRecord, type LogSummary, type PassSort } from '../log/read';
import { jsonText, plainLine } from '../text';
import { uiMode } from '../ui/mode';
import { styleFor, type Style } from '../ui/style';
import { guarded, type GlobalOptions } from './shared';

export interface LogsListOptions extends GlobalOptions {
  json?: boolean;
  limit?: string;
}

export interface LogsShowOptions extends GlobalOptions {
  json?: boolean;
  sort?: string;
  route?: string;
  slowest?: string;
}

const DEFAULT_LIMIT = 20;
const MAX_COUNT = 1000;
const SORTS: readonly PassSort[] = ['time', 'duration', 'route'];
const LIST_HEAD = ['ID', 'STARTED', 'COMMAND', 'EXIT', 'TIME', 'PASSES', 'TARGET'];
const SHOW_HEAD = ['TIME', 'ROUTE', 'WIDTH', 'KIND', 'FINDINGS', 'DURATION'];
const RECENT = 5;
/** the DURATION cell of a pass that did not run */
const SKIPPED = 'skipped';

/** The value of a count flag as a number, or null when it is not a whole number from 1 to MAX_COUNT. */
function parseCount(value: string): number | null {
  if (!/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n >= 1 && n <= MAX_COUNT ? n : null;
}

/** The most characters a table cell shows. A column is as wide as its widest cell, so a cell that a log makes long would make every row long. */
const MAX_CELL = 200;

/** The most characters the KIND column shows (`page` and `flows` are what the writer writes). */
const MAX_KIND = 16;

/** A text value from a log as one line of plain text, `-` when the log holds no text there, cut to `max` characters ending in `…`. A log is data: nothing in it reaches a terminal as it is. */
function cell(value: unknown, max = MAX_CELL): string {
  if (typeof value !== 'string') return '-';
  return plainLine(value.length > max ? `${value.slice(0, max - 1)}…` : value);
}

/** A number column from a log: the number, `-` for anything else. A column of numbers is as wide as its longest number, never as its longest string. */
function num(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '-';
}

/** `0.8s` under a minute, `1m 12s` from a minute on. */
function duration(ms: unknown): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '-';
  if (ms < 59_950) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** The UTC time of an ISO string cut at `[from, to)`, `-` when it is not a time. */
function clock(iso: unknown, from: number, to: number): string {
  const ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(from, to) : '-';
}

/** The rows a table writes in one piece. A table of 800,000 rows is never one string: it would pass the string limit of the runtime. */
const ROWS_PER_PIECE = 500;

/** One piece to `io.out`, then a wait until the reader has taken it: a pipe that is read slowly holds one piece and not the whole table (D345 (8)). */
async function writePiece(io: Io, text: string): Promise<void> {
  io.out(text);
  await io.drained?.();
}

/**
 * Writes a table of `items` to `io.out`: the head, then the rows in pieces of `ROWS_PER_PIECE`, each waited for with `io.drained`. The
 * cells of a row are made by `cells` twice (once to find the widths, once to write the row), so no list of rows is held. A loop finds
 * the widths: `Math.max(...rows)` passes one argument per row and throws for a few hundred thousand rows.
 * With a `style` the head is bold and a last cell equal to `dimLast` is dim; the text and the columns are the same.
 */
async function writeTable<T>(io: Io, style: Style | null, head: string[], items: readonly T[], cells: (item: T) => string[], dimLast?: string): Promise<void> {
  const widths = head.map((h) => h.length);
  for (const item of items) {
    cells(item).forEach((text, i) => {
      widths[i] = Math.max(widths[i] ?? 0, text.length);
    });
  }
  const line = (row: string[]): string => row.map((text, i) => (i === row.length - 1 ? text : text.padEnd(widths[i] ?? 0))).join('  ');
  // colour is added after the padding, to whole cells of the last column, so no width changes (D349)
  const row = (cellsOfRow: string[]): string => {
    const last = cellsOfRow[cellsOfRow.length - 1];
    if (style === null || dimLast === undefined || last !== dimLast) return line(cellsOfRow);
    return `${line(cellsOfRow.slice(0, -1).concat(''))}${style.tone('dim', last)}`;
  };
  await writePiece(io, `${style === null ? line(head) : style.tone('bold', line(head))}\n`);
  for (let from = 0; from < items.length; from += ROWS_PER_PIECE) {
    await writePiece(io, `${items.slice(from, from + ROWS_PER_PIECE).map((item) => row(cells(item))).join('\n')}\n`);
  }
}

/**
 * The style of the tables of `logs` (D349, D340): on a terminal stdout, with `CI`, `SMOKEJUMPER_PLAIN`, `--json`, `NO_COLOR` all off.
 * Null: the plain text. `logs` has no stderr layout of its own, so the size of the terminal is not asked.
 */
function tableStyle(io: Io, json: boolean | undefined): Style | null {
  const mode = uiMode({ env: io.env, stderrIsTTY: io.stdoutIsTTY, platform: io.platform, ...(json === true ? { json: true } : {}) });
  return mode.layout === 'rich' && mode.color ? styleFor(mode) : null;
}

function writeLogTable(io: Io, style: Style | null, logs: readonly LogSummary[]): Promise<void> {
  const startedAt = (log: LogSummary): string => (log.startedAt === null ? '-' : `${clock(log.startedAt, 0, 10)} ${clock(log.startedAt, 11, 16)}`);
  return writeTable(io, style, LIST_HEAD, logs, (l) => [l.id, startedAt(l), cell(l.command), num(l.exitCode), l.durationMs === null ? '-' : duration(l.durationMs), num(l.passes), cell(l.baseURL)]);
}

/** The log folder, or null after the exit-2 line was printed. */
function folderOf(io: Io): string | null {
  const found = logDirFor(io.env, io.platform);
  if (found.dir !== null) return found.dir;
  io.err(`error: ${plainLine(found.why ?? 'no log folder: set HOME or SMOKEJUMPER_LOG_DIR')}\n`);
  return null;
}

/**
 * One warning when the folder exists and may hold another user's files (a link, another owner, writable by others). The command goes
 * on: it only reads, and what it prints is plain text. A folder that is not there is the "no logs" case and says nothing.
 */
function warnIfShared(io: Io, dir: string): void {
  try {
    lstatSync(dir);
  } catch {
    return;
  }
  const checked = checkLogDir(dir, io.platform, io.uid);
  if (!checked.ok) io.err(`warning: ${plainLine(checked.why)}; its logs may not be yours\n`);
}

export function runLogsList(options: LogsListOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    let limit = DEFAULT_LIMIT;
    if (options.limit !== undefined) {
      const parsed = parseCount(options.limit);
      if (parsed === null) {
        io.err(`error: --limit must be a whole number from 1 to ${MAX_COUNT} (got "${plainLine(options.limit)}")\n`);
        return 2;
      }
      limit = parsed;
    }
    const dir = folderOf(io);
    if (dir === null) return 2;
    warnIfShared(io, dir);
    let listed: ReturnType<typeof listLogs>;
    try {
      listed = listLogs(dir, limit);
    } catch (e) {
      if (!(e instanceof LogRefused)) throw e;
      io.err(`error: ${plainLine(e.message)}\n`);
      return 2;
    }
    if (listed.notLogs > 0) {
      io.err(
        listed.notLogs === 1
          ? `warning: 1 entry of ${plainLine(dir)} is not a log file\n`
          : `warning: ${listed.notLogs} entries of ${plainLine(dir)} are not log files\n`,
      );
    }
    setOutcome(io, 'logs', { logs: listed.logs.length });
    if (listed.logs.length === 0) io.err(`no logs found in ${plainLine(dir)}\n`);
    if (options.json) io.out(`${jsonText({ logDir: dir, logs: listed.logs })}\n`);
    else if (listed.logs.length > 0) await writeLogTable(io, tableStyle(io, options.json), listed.logs);
    return 0;
  });
}

/** The id a `[run]` argument names, or null: `latest` or nothing is `newest`, an id as it is, `<name>/<id>` its id. Nothing else, so no path comes from it. */
function idOf(arg: string | undefined, newest: string | undefined): string | null {
  if (arg === undefined || arg === 'latest') return newest ?? null;
  const parts = arg.split('/');
  const id = parts.length === 2 && parts[0] !== '' ? parts[1] : parts.length === 1 ? parts[0] : undefined;
  return id !== undefined && RUN_ID_PATTERN.test(id) ? id : null;
}

/** The flags of `show`, read: a number for `slowest` and a sort, or the exit-2 line. */
function showFlags(options: LogsShowOptions): { sort?: PassSort; slowest?: number } | string {
  let sort: PassSort | undefined;
  if (options.sort !== undefined) {
    if (!SORTS.includes(options.sort as PassSort)) return `--sort must be one of ${SORTS.join(', ')} (got "${plainLine(options.sort)}")`;
    sort = options.sort as PassSort;
  }
  if (options.route !== undefined) {
    const problem = routeGlobProblem(options.route);
    if (problem !== null) return plainLine(problem);
  }
  let slowest: number | undefined;
  if (options.slowest !== undefined) {
    const parsed = parseCount(options.slowest);
    if (parsed === null) return `--slowest must be a whole number from 1 to ${MAX_COUNT} (got "${plainLine(options.slowest)}")`;
    if (sort !== undefined && sort !== 'duration') return '--slowest orders by duration; leave --sort out';
    slowest = parsed;
  }
  return { ...(sort === undefined ? {} : { sort }), ...(slowest === undefined ? {} : { slowest }) };
}

/** The text of `show` written to `io.out` in pieces: four head lines, the table, and the count of warnings and errors. */
async function writeShowText(io: Io, style: Style | null, id: string, file: string, log: ReturnType<typeof readLog>, passes: readonly LogRecord[]): Promise<void> {
  const end = log.end ?? {};
  const run = log.run ?? {};
  const head = [
    `log: ${id} (${cell(log.start?.['command'])}, exit ${num(end['exitCode'])}, ${duration(end['ms'])})`,
    `tool: smokejumper ${cell(log.start?.['tool'])}`,
    `run: ${cell(run['runRef'])} (${cell(run['baseURL'])})`,
    `file: ${plainLine(file)}`,
  ];
  await writePiece(io, `${head.join('\n')}\n\n`);
  await writeTable(io, style, SHOW_HEAD, passes, (p) => [
    clock(p['t'], 11, 19),
    cell(p['route']),
    num(p['width']),
    cell(p['kind'], MAX_KIND),
    num(p['findings']),
    p['outcome'] === 'skipped' ? SKIPPED : duration(p['ms']),
  ], SKIPPED);
  await writePiece(io, `\n${log.warnings.length} warnings, ${log.errors.length} errors (--json lists them)\n`);
}

export function runLogsShow(arg: string | undefined, options: LogsShowOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const flags = showFlags(options);
    if (typeof flags === 'string') {
      io.err(`error: ${flags}\n`);
      return 2;
    }
    const dir = folderOf(io);
    if (dir === null) return 2;
    warnIfShared(io, dir);
    try {
      const recent = logIds(dir);
      const id = idOf(arg, recent[0]);
      const unknown = (): number => {
        io.err(`error: unknown log "${plainLine(arg ?? 'latest')}" in ${plainLine(dir)}. Most recent logs: ${recent.slice(0, RECENT).join(', ') || '(none)'}\n`);
        return 2;
      };
      if (id === null) return unknown();
      const file = logFileOf(dir, id);
      let log: ReturnType<typeof readLog>;
      try {
        log = readLog(file);
      } catch (e) {
        if (e instanceof LogRefused && e.reason === 'missing') return unknown();
        throw e;
      }
      setOutcome(io, 'logs', { logs: 1 });
      if (log.skipped > 0) io.err(`warning: ${log.skipped} lines of ${id} could not be read\n`);
      const passes = orderPasses(log.passes, {
        ...(flags.sort === undefined ? {} : { sort: flags.sort }),
        ...(options.route === undefined ? {} : { route: options.route }),
        ...(flags.slowest === undefined ? {} : { slowest: flags.slowest }),
      });
      if (options.json) {
        io.out(`${jsonText({ file, start: log.start, run: log.run, passes, findings: log.findings, warnings: log.warnings, errors: log.errors, result: log.result, end: log.end })}\n`);
      } else {
        await writeShowText(io, tableStyle(io, options.json), id, file, log, passes);
      }
      return 0;
    } catch (e) {
      if (!(e instanceof LogRefused)) throw e;
      io.err(`error: ${plainLine(e.message)}\n`);
      return 2;
    }
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  const logs = program.command('logs').description('read the run logs in your home folder');
  // `logs bogus` runs the default command `list` with an argument it does not take: say what the user typed, not `list` (F17)
  logs.hook('preSubcommand', (_logs, sub) => {
    const [typed] = logs.args;
    if (sub.name() === 'list' && typed !== undefined && typed !== 'list') {
      logs.error(`error: unknown command '${plainLine(typed)}'`, { exitCode: 2, code: 'commander.unknownCommand' });
    }
  });
  logs
    .command('list', { isDefault: true })
    .description('list the run logs, newest first')
    .option('--limit <n>', `list at most this many (default ${DEFAULT_LIMIT})`)
    .option('--json', 'print JSON on stdout')
    .action(async (_opts: LogsListOptions, cmd: Command) => {
      setCode(await runLogsList(cmd.optsWithGlobals<LogsListOptions>(), io));
    });
  logs
    .command('show')
    .description('show the passes of one run log, with their times')
    .argument('[run]', 'a run id, or latest (the default)')
    .option('--sort <key>', 'order the passes by time (default), duration or route')
    .option('--route <glob>', 'only passes whose route matches this glob')
    .option('--slowest <n>', 'only the n slowest passes, slowest first')
    .option('--json', 'print JSON on stdout')
    .action(async (run: string | undefined, _opts: LogsShowOptions, cmd: Command) => {
      setCode(await runLogsShow(run, cmd.optsWithGlobals<LogsShowOptions>(), io));
    });
}
