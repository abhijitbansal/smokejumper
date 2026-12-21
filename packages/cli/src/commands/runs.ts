import { join } from 'node:path';
import type { Command } from 'commander';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { plainLine } from '../text';
import { scanFor } from '../compare/extras';
import { placeOf } from './report-previous';
import { resolveRunRef, runsDirOf, scanRuns, type RunLocation } from './run-ref';
import { readReport, readRunFile } from './run-files';
import { guarded, type GlobalOptions } from './shared';

export interface RunEntry extends RunLocation {
  command: 'run' | 'crawl' | 'baseline' | 'plan';
  /** exit 0, 1, 2 or 3 as report.html shows it; null for a plan pack */
  verdict: 'PASS' | 'FAIL' | 'INCOMPLETE' | null;
  exitCode: 0 | 1 | 2 | 3 | null;
  /** summary.pages; the number of routes for a plan pack */
  pages: number;
  /** null for a plan pack */
  findings: number | null;
  /** run.startedAt; for a plan pack the UTC time in the run id */
  startedAt: string;
  baseURL: string;
}

export interface RunsOptions extends GlobalOptions {
  json?: boolean;
  limit?: string;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 1000;
const REPORT_COMMANDS: readonly string[] = ['run', 'crawl', 'baseline'];
const VERDICTS = ['PASS', 'FAIL', 'INCOMPLETE', 'INCOMPLETE'] as const;
const HEADER = ['ID', 'NAME', 'COMMAND', 'VERDICT', 'EXIT', 'PAGES', 'FINDINGS', 'STARTED'];
const RUN_ID_TIME = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-/;

type Read = { state: 'missing' } | { state: 'unreadable' } | { state: 'ok'; value: unknown };

/**
 * A JSON file of a run, told apart as absent (`ENOENT`) or unreadable (not JSON, a directory, a permission, and what
 * `readRunFile` refuses: a link, a pipe or other file that is not a regular file, one over 20 MB, one that resolves outside
 * the run). A run folder may be a downloaded artifact: a pipe must not hang the listing (D270).
 */
async function readJson(dir: string, rel: string): Promise<Read> {
  let text: string;
  try {
    text = await readRunFile(dir, rel);
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'missing' } : { state: 'unreadable' };
  }
  try {
    return { state: 'ok', value: JSON.parse(text) as unknown };
  } catch {
    return { state: 'unreadable' };
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A run entry from the fields of a report.json, read without `ReportSchema` so an old or partly written report still lists; null when a field is missing or of the wrong type. */
function entryFromReport(location: RunLocation, value: unknown): RunEntry | null {
  if (!isRecord(value)) return null;
  const { run, summary } = value;
  if (!isRecord(run) || !isRecord(summary)) return null;
  const command = run.command ?? run.mode;
  const { exitCode, pages, findings } = summary;
  if (typeof command !== 'string' || !REPORT_COMMANDS.includes(command)) return null;
  if (exitCode !== 0 && exitCode !== 1 && exitCode !== 2 && exitCode !== 3) return null;
  if (!isCount(pages) || !isCount(findings)) return null;
  if (typeof run.startedAt !== 'string' || typeof run.baseURL !== 'string') return null;
  return { ...location, command: command as RunEntry['command'], verdict: VERDICTS[exitCode], exitCode, pages, findings, startedAt: run.startedAt, baseURL: run.baseURL };
}

/** The UTC time in a run id (`20261212-090000-0002`) as an ISO string. */
function startedAtOfId(id: string): string {
  const [, year, month, day, hour, minute, second] = RUN_ID_TIME.exec(id) ?? [];
  return `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
}

function entryFromPack(location: RunLocation, value: unknown): RunEntry | null {
  if (!isRecord(value) || typeof value.baseURL !== 'string' || !Array.isArray(value.routes)) return null;
  return { ...location, command: 'plan', verdict: null, exitCode: null, pages: value.routes.length, findings: null, startedAt: startedAtOfId(location.id), baseURL: value.baseURL };
}

type Found = { kind: 'entry'; entry: RunEntry; value: unknown } | { kind: 'warning'; text: string } | { kind: 'skip' };

/** One run directory: its report.json, else its plan pack, else nothing (a run in progress, or the model log of a plain `plan`). */
async function readRun(location: RunLocation): Promise<Found> {
  const report = await readJson(location.dir, 'report.json');
  if (report.state !== 'missing') {
    const got = entryOfRead(report, (value) => entryFromReport(location, value));
    return got === null ? { kind: 'warning', text: `${location.ref}: report.json could not be read` } : { kind: 'entry', ...got };
  }
  const pack = await readJson(location.dir, join('plan', 'pack.json'));
  if (pack.state === 'missing') return { kind: 'skip' };
  const got = entryOfRead(pack, (value) => entryFromPack(location, value));
  return got === null ? { kind: 'warning', text: `${location.ref}: plan/pack.json could not be read` } : { kind: 'entry', ...got };
}

/** The entry and the JSON it came from, or null when the file could not be read or holds no entry. */
function entryOfRead(read: Read, make: (value: unknown) => RunEntry | null): { entry: RunEntry; value: unknown } | null {
  if (read.state !== 'ok') return null;
  const entry = make(read.value);
  return entry === null ? null : { entry, value: read.value };
}

export interface ListRunsOptions {
  /** stop once this many entries are collected; a run that is skipped or cannot be read does not count */
  limit?: number;
  /** stop after this many run folders were opened, whatever they held: a folder that cannot be read counts, so the work has a bound */
  maxFolders?: number;
  /** called with each entry and the parsed JSON it was made from (`report.json`, or the plan pack), so a caller that needs the file does not read it again */
  onEntry?: (entry: RunEntry, value: unknown) => void;
}

/**
 * The runs under `runsDir`, newest first. Runs are read one at a time and the read stops once `limit` entries are
 * collected or `maxFolders` folders were opened, so only the newest reports are opened; a run that is skipped does not
 * count towards `limit`. No limit means every run.
 */
export async function listRuns(runsDir: string, options: ListRunsOptions = {}): Promise<{ runs: RunEntry[]; warnings: string[] }> {
  const runs: RunEntry[] = [];
  const warnings: string[] = [];
  let opened = 0;
  for (const location of await scanRuns(runsDir)) {
    if (options.limit !== undefined && runs.length >= options.limit) break;
    if (options.maxFolders !== undefined && opened >= options.maxFolders) break;
    opened++;
    const found = await readRun(location);
    if (found.kind === 'entry') {
      runs.push(found.entry);
      options.onEntry?.(found.entry, found.value);
    } else if (found.kind === 'warning') warnings.push(found.text);
  }
  return { runs, warnings };
}

/** The `--limit` value as a number, or null when it is not a whole number from 1 to MAX_LIMIT. */
function parseLimit(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n >= 1 && n <= MAX_LIMIT ? n : null;
}

const cell = (value: string | number | null): string => (value === null ? '-' : plainLine(String(value)));

function renderTable(runs: RunEntry[]): string {
  const rows = [HEADER, ...runs.map((r) => [r.id, r.name, r.command, r.verdict, r.exitCode, r.pages, r.findings, r.startedAt].map(cell))];
  const widths = HEADER.map((_, i) => Math.max(...rows.map((row) => row[i]?.length ?? 0)));
  return rows.map((row) => row.map((text, i) => (i === row.length - 1 ? text : text.padEnd(widths[i] ?? 0))).join('  ')).join('\n') + '\n';
}

/**
 * The run `report` with no argument opens: the lookup it makes (the latest run that has a report.html, or the one `latest.txt` names).
 * Null when it finds none, as for a folder that holds only a plan pack, or when the folder cannot be read (H2).
 */
async function latestReportOf(io: Io, runsDir: string): Promise<string | null> {
  try {
    const found = await resolveRunRef({ runsDir, cwd: io.cwd, ref: undefined, file: 'report.html' });
    return found.ok ? found.ref : null;
  } catch {
    return null;
  }
}

/**
 * Whether `compare` with no argument would find an earlier run for the latest one: the same scan that command and the report make
 * (the group, else the same command and address), so two runs of two sites are not "two runs to compare" (M10). False when it cannot be read.
 */
async function latestHasEarlier(io: Io, runsDir: string): Promise<boolean> {
  try {
    const found = await resolveRunRef({ runsDir, cwd: io.cwd, ref: undefined, file: 'report.json' });
    if (!found.ok) return false;
    const read = await readReport(found.dir);
    if ('error' in read) return false;
    return (await scanFor(placeOf(found), read.report)).runs.length > 0;
  } catch {
    return false;
  }
}

export async function runRuns(options: RunsOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    let limit = DEFAULT_LIMIT;
    if (options.limit !== undefined) {
      const parsed = parseLimit(options.limit);
      if (parsed === null) {
        io.err(`error: --limit must be a whole number from 1 to ${MAX_LIMIT} (got "${plainLine(options.limit)}")\n`);
        return 2;
      }
      limit = parsed;
    }
    const runsDir = await runsDirOf(io, options);
    const { runs, warnings } = await listRuns(runsDir, { limit });
    for (const warning of warnings) io.err(`warning: ${plainLine(warning)}\n`);
    setOutcome(io, 'runs', {
      runs: runs.length,
      comparable: !options.json && runs.length > 0 && (await latestHasEarlier(io, runsDir)),
      latestReport: await latestReportOf(io, runsDir),
      unreadable: warnings.length,
    });
    if (options.json) {
      io.out(`${JSON.stringify({ runsDir, runs }, null, 2)}\n`);
    } else if (runs.length === 0) {
      io.err(`no runs found in ${plainLine(runsDir)}\n`);
    } else {
      io.out(renderTable(runs));
    }
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('runs')
    .description('list the runs in the runs directory, newest first')
    .option('--json', 'print the list as JSON on stdout')
    .option('--limit <n>', `list at most this many runs (default ${DEFAULT_LIMIT})`)
    .action(async (_opts: RunsOptions, cmd: Command) => {
      setCode(await runRuns(cmd.optsWithGlobals<RunsOptions>(), io));
    });
}
