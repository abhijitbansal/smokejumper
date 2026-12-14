import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { analysisAnswerJsonSchema, redactDeep, redactText, type Report } from '@smokejumper/core';
import { loadConfig, loadSpecs } from '@smokejumper/spec';
import { pickCompareRun } from '../analyze/compare';
import { buildStats, renderFlagTable } from '../analyze/flags';
import { buildAnalysisPack, renderAnalysisPackMarkdown } from '../analyze/pack';
import { readRunPages } from '../analyze/read-run';
import type { AnalysisStats, CompareHow, CompareResult, PageStats } from '../analyze/types';
import type { Io } from '../io';
import { firstLine, plainLine } from '../text';
import { resolveRunArg, type RunLookup } from './run-ref';
import { readReport, runDirProblem, usageError } from './run-files';
import { listRuns } from './runs';
import { guarded, type GlobalOptions } from './shared';

/** How many of the newest runs are read to find the run to compare with. */
export const COMPARE_SCAN_LIMIT = 200;
const NOT_ANALYZED_SHOWN = 20;

export interface AnalyzeOptions extends GlobalOptions {
  /** `--compare <run>`: the run; `--no-compare`: false */
  compare?: string | false;
  print?: boolean;
  ingest?: string;
  /** both --compare and --no-compare were typed */
  compareConflict?: boolean;
}

/** Commander keeps the last of `--compare <run>` and `--no-compare` (they share a key), so the raw arguments say whether both were typed. */
export function compareFlagConflict(rawArgs: readonly string[]): boolean {
  return rawArgs.includes('--no-compare') && rawArgs.some((arg) => arg === '--compare' || arg.startsWith('--compare='));
}

interface CompareInput {
  run: CompareResult['run'];
  how: CompareHow;
  pages: PageStats[];
}

/** The run to compare with, or why there is none; `label` is what the line on stderr names for a run named with `--compare`. */
type Compared = { ok: true; input: CompareInput | null; note: string; label: string | null } | { ok: false; code: number };

const NO_COMPARE_NOTE = 'comparison switched off (--no-compare)';
const OUTSIDE_NOTE = 'the run directory is outside the runs directory; name one with --compare';
const NO_EARLIER_NOTE = 'no earlier run to compare with; name one with --compare';

const passes = (n: number): string => (n === 1 ? '1 page pass' : `${n} page passes`);

async function sameDirectory(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  try {
    return (await realpath(a)) === (await realpath(b));
  } catch {
    return false;
  }
}

const compareRunOf = (report: Report, ref: string | null): CompareResult['run'] => ({
  id: report.run.id,
  ref,
  command: report.run.command ?? report.run.mode,
  baseURL: report.run.baseURL,
  startedAt: report.run.startedAt,
});

/** The pages of a compare run: its warnings carry the prefix `compare run: `. */
async function comparePagesOf(dir: string, report: Report, warn: (text: string) => void): Promise<PageStats[]> {
  const read = await readRunPages(dir, report);
  for (const text of read.warnings) warn(`compare run: ${text}`);
  return read.pages;
}

async function compareByFlag(run: Extract<RunLookup, { ok: true }>, ref: string, options: AnalyzeOptions, io: Io, warn: (text: string) => void): Promise<Compared> {
  const found = await resolveRunArg(io, options, ref, 'report.json');
  if (!found.ok) return { ok: false, code: usageError(io, `--compare: ${found.message}`) };
  if (await sameDirectory(found.dir, run.dir)) return { ok: false, code: usageError(io, '--compare names the run being analyzed') };
  const read = await readReport(found.dir);
  if ('error' in read) return { ok: false, code: usageError(io, `--compare: ${read.error}`) };
  const report = redactDeep(read.report);
  const pages = await comparePagesOf(found.dir, report, warn);
  return { ok: true, input: { run: compareRunOf(report, found.ref), how: 'flag', pages }, note: '', label: found.ref ?? found.dir };
}

async function compareByDefault(run: Extract<RunLookup, { ok: true }>, report: Report, warn: (text: string) => void): Promise<Compared> {
  if (run.id === null) return { ok: true, input: null, note: OUTSIDE_NOTE, label: null };
  const scan = await listRuns(run.runsDir, { limit: COMPARE_SCAN_LIMIT });
  for (const text of scan.warnings) warn(text);
  const picked = pickCompareRun({ id: run.id, name: run.name, command: report.run.command ?? report.run.mode, baseURL: report.run.baseURL }, scan.runs);
  if (picked === null) return { ok: true, input: null, note: NO_EARLIER_NOTE, label: null };
  const read = await readReport(picked.entry.dir);
  if ('error' in read) {
    warn(`compare run ${picked.entry.ref}: ${read.error}`);
    return { ok: true, input: null, note: `the earlier run ${picked.entry.ref} could not be read`, label: null };
  }
  const earlier = redactDeep(read.report);
  const pages = await comparePagesOf(picked.entry.dir, earlier, warn);
  return { ok: true, input: { run: compareRunOf(earlier, picked.entry.ref), how: picked.how, pages }, note: '', label: null };
}

function chooseCompare(run: Extract<RunLookup, { ok: true }>, report: Report, options: AnalyzeOptions, io: Io, warn: (text: string) => void): Promise<Compared> {
  if (options.compare === false) return Promise.resolve({ ok: true, input: null, note: NO_COMPARE_NOTE, label: null });
  if (typeof options.compare === 'string') return compareByFlag(run, options.compare, options, io, warn);
  return compareByDefault(run, report, warn);
}

/** The one line of stderr that says what was compared. */
function comparedLine(compared: Extract<Compared, { ok: true }>, stats: AnalysisStats): string {
  const input = compared.input;
  if (input === null) return `not compared: ${plainLine(compared.note)}`;
  const ref = plainLine(input.run.ref ?? input.run.id);
  switch (input.how) {
    case 'group':
      return `compared with ${ref} (the previous run of group ${plainLine(stats.run.name ?? '')})`;
    case 'command-and-base-url':
      return `compared with ${ref} (the previous ${plainLine(stats.run.command)} of ${plainLine(stats.run.baseURL)})`;
    case 'flag':
      return `compared with ${plainLine(compared.label ?? ref)} (--compare)`;
  }
}

/** The purpose of each route, from the spec files of the project; a failure is a warning and an empty map. A crawl has no config, which is no warning. */
async function loadPurposes(io: Io, options: AnalyzeOptions, warn: (text: string) => void): Promise<Map<string, string>> {
  const purposes = new Map<string, string>();
  try {
    const config = await loadConfig(resolve(io.cwd, options.cwd ?? '.'), options.config);
    if (config === null) return purposes;
    const loaded = await loadSpecs(resolve(config.root, config.specsDir), config.root);
    if (loaded.errors.length > 0) warn(`${loaded.errors.length} spec file(s) in ${config.specsDir} are invalid and were not read: their purposes are not in the pack`);
    for (const spec of [...loaded.specs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
      if (!purposes.has(spec.frontmatter.route)) purposes.set(spec.frontmatter.route, redactText(spec.frontmatter.purpose));
    }
    return purposes;
  } catch (e) {
    // redacted: a config error can name a URL with user info or a token
    warn(`purposes left out of the pack: ${redactText(firstLine((e as Error).message))}`);
    return new Map();
  }
}

const json = (value: unknown): string => `${JSON.stringify(redactDeep(value), null, 2)}\n`;

/**
 * `smokejumper analyze [run]`: reads the request logs of a run (files only: no browser, no network, no model, D269), computes
 * the statistics, compares them with an earlier run and writes `<run>/analysis/stats.json`, and, without `--print`, the pack an
 * agent's model reads (`pack.md`, `pack.json`, `anomalies.schema.json`). It never changes `report.json` or the exit code of the run.
 * Exit 0, or 2 for a bad flag, a run that cannot be read or one with no page to analyze.
 */
export async function runAnalyze(runArg: string | undefined, options: AnalyzeOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    // every flag problem is named in one run, so an agent that passed two wrong flags fixes both at once
    const flagProblems: string[] = [];
    if (options.compareConflict === true) flagProblems.push('--compare cannot be combined with --no-compare');
    if (flagProblems.length > 0) {
      for (const problem of flagProblems) io.err(`error: ${problem}\n`);
      return 2;
    }

    const run = await resolveRunArg(io, options, runArg, 'report.json');
    if (!run.ok) return usageError(io, run.message);
    // the pack names this path in a shell block and in lines of pack.md: a newline would break them
    const dirProblem = runDirProblem(run.dir);
    if (dirProblem !== null) return usageError(io, dirProblem);
    const read = await readReport(run.dir);
    if ('error' in read) return usageError(io, read.error);
    // a report is input: what reaches the statistics and the pack is redacted again
    const report = redactDeep(read.report);

    const warn = (text: string): void => io.err(`warning: ${plainLine(text)}\n`);
    const analyzed = await readRunPages(run.dir, report);
    if (analyzed.pages.length === 0) {
      const shown = analyzed.notAnalyzed.slice(0, NOT_ANALYZED_SHOWN).map((n) => `\n  ${plainLine(n.route)} at ${n.viewport}: ${plainLine(n.reason)}`);
      const more = analyzed.notAnalyzed.length - NOT_ANALYZED_SHOWN;
      return usageError(io, `no page pass with a request log to analyze in ${plainLine(run.dir)}${shown.join('')}${more > 0 ? `\n  and ${more} more` : ''}`);
    }
    for (const text of analyzed.warnings) warn(text);

    const compared = await chooseCompare(run, report, options, io, warn);
    if (!compared.ok) return compared.code;

    const stats = buildStats({
      report,
      name: run.name,
      ref: run.ref,
      pages: analyzed.pages,
      notAnalyzed: analyzed.notAnalyzed,
      compare: compared.input,
      ...(compared.input === null ? { compareNote: compared.note } : {}),
    });
    const print = options.print === true;
    const purposes = print ? new Map<string, string>() : await loadPurposes(io, options, warn);

    const analysisDir = join(run.dir, 'analysis');
    await mkdir(analysisDir, { recursive: true });
    await writeFile(join(analysisDir, 'stats.json'), json(stats));
    if (print) {
      io.err(stats.flags.length === 0 ? `no flagged items in ${passes(stats.pages.length)}\n` : renderFlagTable(stats.flags));
    } else {
      const pack = buildAnalysisPack(stats, run.dir, purposes);
      await writeFile(join(analysisDir, 'pack.md'), renderAnalysisPackMarkdown(pack, stats));
      await writeFile(join(analysisDir, 'pack.json'), json(pack));
      await writeFile(join(analysisDir, 'anomalies.schema.json'), JSON.stringify(analysisAnswerJsonSchema(), null, 2));
    }
    if (options.quiet !== true) io.err(`${comparedLine(compared, stats)}\n`);
    io.out(`${join(analysisDir, print ? 'stats.json' : 'pack.md')}\n`);
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('analyze')
    .description('compute network and performance statistics for a run, compare them with an earlier run, and write a pack for an agent to find anomalies')
    .argument('[run]', 'a run directory, a run id, <name>, <name>/<id>, or "latest" (default)')
    .option('--compare <run>', 'the run to compare with (default: the previous run of the same group, else of the same command and base URL)')
    .option('--no-compare', 'do not compare with another run')
    .option('--print', 'print the flagged items and write stats.json only, with no pack')
    .action(async (run: string | undefined, _opts: AnalyzeOptions, cmd: Command) => {
      // `rawArgs` is set by every parse and is missing from Commander's typings
      const typed = (program as Command & { rawArgs: string[] }).rawArgs;
      setCode(await runAnalyze(run, { ...cmd.optsWithGlobals<AnalyzeOptions>(), compareConflict: compareFlagConflict(typed) }, io));
    });
}
