import { startedAs } from '../next-steps/launcher';
import { readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { analysisAnswerJsonSchema, redactDeep, redactText, ReportSchema, validateAnalysisAnswer, type Finding, type ReadAnomaly, type Report, type StoredAnomaly } from '@smokejumper/core';
import { renderAnomaliesMarkdown, spliceAnomalies } from '@smokejumper/report';
import { loadSpecs } from '@smokejumper/spec';
import { renderHtml } from '../report-page';
import { buildStats, renderFlagTable } from '../analyze/flags';
import { codeRepeatOf } from '../analyze/repeats';
import { buildAnalysisPack, readAnalysisPack, renderAnalysisPackMarkdown, type PackRead } from '../analyze/pack';
import { readJourneyLogs, readRunPages } from '../analyze/read-run';
import { scanFor } from '../compare/extras';
import type { AnalysisStats } from '../analyze/types';
import { givenFlags, type GivenFlag } from '../given-flags';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { loadProjectConfig } from '../project-config';
import { firstLine, plainLine } from '../text';
import { resolveRunArg, type RunLookup } from './run-ref';
import { buildReportExtras, loadExtrasSources } from './report-extras';
import { placeOf, type RunPlace } from './report-previous';
import { runRoutes, runWidths, shellQuote } from './review-pack';
import { sentence } from './review-repeats';
import { siteValue } from './review-paths';
import { analysisStatsOf, comparedPagesOf, comparedRunOf, defaultCompare, type ScanCompare } from './run-scan';
import { notJson, readReport, readRunFile, removedAnswerWarning, runDirProblem, usageError, writeRunFiles } from './run-files';
import { withShareCopies } from './share-copy';
import { withSession } from '../session';
import type { GlobalOptions } from './shared';

const NOT_ANALYZED_SHOWN = 20;

export interface AnalyzeOptions extends GlobalOptions {
  /** `--compare <run>`: the run; `--no-compare`: false */
  compare?: string | false;
  print?: boolean;
  ingest?: string;
  /** both --compare and --no-compare were typed */
  compareConflict?: boolean;
  /** `--compare` was typed (Commander keeps only the last of the two flags that share a key) */
  compareTyped?: boolean;
  /** `--no-compare` was typed */
  noCompareTyped?: boolean;
}

/** Commander keeps the last of `--compare <run>` and `--no-compare` (they share a key), so the raw arguments say what was typed. */
const compareTyped = (rawArgs: readonly string[]): boolean => rawArgs.some((arg) => arg === '--compare' || arg.startsWith('--compare='));
const noCompareTyped = (rawArgs: readonly string[]): boolean => rawArgs.includes('--no-compare');

/** Both were typed. */
export function compareFlagConflict(rawArgs: readonly string[]): boolean {
  return noCompareTyped(rawArgs) && compareTyped(rawArgs);
}

/** The run to compare with, or why there is none; `label` is what the line on stderr names for a run named with `--compare`. */
type Compared = { ok: true; input: ScanCompare | null; note: string; label: string | null } | { ok: false; code: number };

const NO_COMPARE_NOTE = 'comparison switched off (--no-compare)';
const OUTSIDE_NOTE = 'the run directory is outside the runs directory; name one with --compare';

const passes = (n: number): string => (n === 1 ? '1 page pass' : `${n} page passes`);

async function sameDirectory(a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  try {
    return (await realpath(a)) === (await realpath(b));
  } catch {
    return false;
  }
}

async function compareByFlag(run: Extract<RunLookup, { ok: true }>, ref: string, options: AnalyzeOptions, io: Io, warn: (text: string) => void): Promise<Compared> {
  const found = await resolveRunArg(io, options, ref, 'report.json');
  if (!found.ok) return { ok: false, code: usageError(io, `--compare: ${found.message}`) };
  if (await sameDirectory(found.dir, run.dir)) return { ok: false, code: usageError(io, '--compare names the run being analyzed') };
  const read = await readReport(found.dir);
  if ('error' in read) return { ok: false, code: usageError(io, `--compare: ${read.error}`) };
  const report = redactDeep(read.report);
  const pages = await comparedPagesOf(found.dir, report, warn);
  return { ok: true, input: { run: comparedRunOf(report, found.ref), how: 'flag', dir: found.dir, pages }, note: '', label: found.ref ?? found.dir };
}

async function compareByDefault(run: Extract<RunLookup, { ok: true }>, report: Report, warn: (text: string) => void): Promise<Compared> {
  if (run.id === null) return { ok: true, input: null, note: OUTSIDE_NOTE, label: null };
  // the pick of the report and of the terminal line: the first run of the one bounded scan (60 folders, 20 matching runs), by one rule
  const scan = await scanFor(placeOf(run), report);
  for (const text of scan.warnings) warn(text);
  return { ok: true, ...(await defaultCompare(scan, warn)), label: null };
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
    const { config } = await loadProjectConfig(io, options);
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

const MAX_ERRORS_SHOWN = 50;
const SEVERITY_RANK: Record<StoredAnomaly['severity'], number> = { high: 0, medium: 1, low: 2 };

/**
 * Whether the pack of the run was written before an answer named a cause: its answer schema asks for a title and for no
 * cause. An answer written for that pack must still attach. With no schema that says so, a cause is asked for.
 */
async function packAsksNoCause(dir: string): Promise<boolean> {
  try {
    const schema = JSON.parse(await readRunFile(dir, join('analysis', 'anomalies.schema.json'))) as { properties?: { anomalies?: { items?: { properties?: object } } } };
    const fields = schema.properties?.anomalies?.items?.properties;
    return fields !== undefined && 'title' in fields && !('cause' in fields);
  } catch {
    return false;
  }
}

/** The anomalies by severity, high first, then in the order of the answer (`sort` is stable). */
const bySeverity = (anomalies: readonly StoredAnomaly[]): StoredAnomaly[] => [...anomalies].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);

/**
 * `report.html` and `report.json` for a report that gained a key. The page keeps its Network tab and its reference bands: the
 * extras are read again from the run folder and the project as they are now. report.json comes last: it is the report, and the
 * file that is replaced only after the others were.
 */
async function reportFiles(dir: string, place: RunPlace, next: Record<string, unknown>, io: Io, options: AnalyzeOptions): Promise<Array<readonly [string, string]>> {
  const parsed = ReportSchema.parse(next) as Report;
  // the folder is input (D270): the page, and the shareable copies made from it, are drawn from the redacted report (S1)
  const shown = redactDeep(parsed);
  const html = renderHtml(shown, await buildReportExtras(dir, shown, { ...(await loadExtrasSources(io, options)), place, onWarning: (text) => io.err(text) }));
  return [
    ['report.html', html],
    ['report.json', `${JSON.stringify(next, null, 2)}\n`],
  ];
}

type ReadPack = Extract<PackRead, { ok: true }>;

/** The answer file, read and parsed, and the pack the run was analyzed with; an exit code when either cannot be used. */
async function readIngestInputs(dir: string, file: string, io: Io, options: AnalyzeOptions): Promise<{ answerFile: string; answer: unknown; pack: ReadPack } | number> {
  const answerFile = resolve(io.cwd, options.cwd ?? '.', file);
  let text: string;
  try {
    text = await readFile(answerFile, 'utf8');
  } catch (e) {
    return usageError(io, `cannot read ${plainLine(answerFile)}: ${plainLine(firstLine((e as Error).message))}`);
  }
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch (e) {
    return usageError(io, `${plainLine(answerFile)} ${notJson(text, e)}`);
  }
  const packFile = join(dir, 'analysis', 'pack.json');
  let pack: PackRead;
  try {
    pack = await readAnalysisPack(dir);
  } catch (e) {
    // a pack.json that exists and cannot be read (a permission, a directory): "run analyze first" would not cure it
    return usageError(io, `cannot read ${plainLine(packFile)}: ${plainLine(firstLine((e as Error).message))}`);
  }
  if (!pack.ok) {
    const again = `${await startedAs(io)} analyze ${shellQuote(dir)}`;
    return usageError(
      io,
      pack.reason === 'missing'
        ? `${plainLine(join(dir, 'analysis'))} has no pack.json; write one with: ${again}`
        : `${plainLine(packFile)} is not an analysis pack; write it again with: ${again}`,
    );
  }
  return { answerFile, answer, pack };
}

/** `summary.md` of the run, or null when it has none; an exit code when it cannot be read. */
async function readSummary(dir: string, io: Io): Promise<{ summary: string | null } | number> {
  try {
    return { summary: await readRunFile(dir, 'summary.md') };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return usageError(io, `cannot read ${plainLine(join(dir, 'summary.md'))}: ${plainLine(firstLine((e as Error).message))}`);
    return { summary: null };
  }
}

/** A line for each anomaly that a code check of the run also reports (`codeRepeatOf`). */
function alsoReported(anomalies: readonly ReadAnomaly[], findings: readonly Finding[]): string[] {
  return anomalies.flatMap((anomaly, i) => {
    const check = codeRepeatOf(anomaly, findings);
    if (check === undefined) return [];
    return [`anomalies[${i}] "${plainLine(anomaly.title)}" (${plainLine(anomaly.route)}): also reported by check ${check.source}: ${siteValue(check.message)}`];
  });
}

/** An anomaly as report.json holds it: why it happens stands behind what happens, so every reader of the report has it. */
const withCause = ({ cause, evidence, ...anomaly }: ReadAnomaly) => ({ ...anomaly, evidence: cause === undefined ? evidence : `${sentence(evidence)} Why: ${cause}` });

function sayAttached(io: Io, answered: readonly ReadAnomaly[], alsoBy: readonly string[], options: AnalyzeOptions): void {
  if (options.quiet === true) return;
  for (const line of alsoBy) io.err(`${line}\n`);
  const uncaused = answered.filter((a) => a.cause === undefined).length;
  const note = uncaused === 0 ? '' : ` (${uncaused} without a cause: the pack of this run was written before answers named one)`;
  io.err(`attached ${answered.length} ${answered.length === 1 ? 'anomaly' : 'anomalies'}${note}\n`);
}

/**
 * `analyze --ingest <file>`: redacts the answer an agent wrote, then checks it against the answer schema, the run (its routes
 * and widths) and the cite list that `analysis/pack.json` froze (not the statistics, which may have changed since), and adds
 * it to `report.json` as `analysis`, in place of any earlier one. Every other key is written back as it was read. `summary.md`
 * gets the block spliced in when the run has one, `report.html` is rendered again, and `junit.xml` and the exit code of the run
 * are never touched: the analysis never gates (D269). Nothing is written when the answer is not accepted.
 */
async function ingestAnalysis(dir: string, place: RunPlace, report: Report, raw: Record<string, unknown>, file: string, io: Io, options: AnalyzeOptions): Promise<number> {
  const inputs = await readIngestInputs(dir, file, io, options);
  if (typeof inputs === 'number') return inputs;
  const { answerFile, answer, pack } = inputs;
  // Redact before checking: redaction lengthens text ("?key=1" becomes "?key=REDACTED"), and the limits of the answer
  // apply to the text as it is stored, so an over-long field is a normal answer error and not a failure at the write.
  const causeOptional = await packAsksNoCause(dir);
  const checked = validateAnalysisAnswer(redactDeep(answer), { routes: runRoutes(report), widths: runWidths(report), citable: pack.citable, causeOptional });
  if (!checked.ok) {
    const shown = checked.errors.slice(0, MAX_ERRORS_SHOWN).map((x) => `\n  ${plainLine(x)}`).join('');
    const more = checked.errors.length - MAX_ERRORS_SHOWN;
    return usageError(io, `${plainLine(answerFile)} is not a valid analysis answer:${shown}${more > 0 ? `\n  and ${more} more` : ''}`);
  }
  const alsoBy = alsoReported(checked.answer.anomalies, report.findings);
  const analysis = {
    reviewer: checked.answer.reviewer,
    ingestedAt: new Date().toISOString(),
    // pack.json is input too (a downloaded artifact, a hand edit): its text is redacted like the answer's
    compare: pack.compare === null ? null : redactText(pack.compare),
    anomalies: bySeverity(checked.answer.anomalies.map(withCause)),
  };
  const next = { ...raw, analysis };
  const files: Array<readonly [string, string]> = [];
  // summary.md is read before anything is written, so a summary that cannot be read stops the ingest with nothing changed
  const read = await readSummary(dir, io);
  if (typeof read === 'number') return read;
  const { summary } = read;
  if (summary !== null) files.push(['summary.md', spliceAnomalies(summary, renderAnomaliesMarkdown(analysis))]);
  files.push(...(await reportFiles(dir, place, next, io, options)));
  const written = await writeRunFiles(dir, '', await withShareCopies(dir, report.run.id, files, (text) => io.err(`warning: ${text}\n`)));
  if (!written.ok) return usageError(io, written.message);
  // after the write: a failed write must not leave a claim of what was added
  if (summary === null) io.err(`warning: no summary.md in ${plainLine(dir)}: the anomalies were added to report.json and report.html only\n`);
  sayAttached(io, checked.answer.anomalies, alsoBy, options);
  io.out(`${join(dir, 'report.html')}\n`);
  return 0;
}

/** What is wrong with the flags, all of it in one run, so an agent that passed two wrong flags fixes both at once. */
function flagProblemsOf(options: AnalyzeOptions): string[] {
  const flagProblems: string[] = [];
  if (options.compareConflict === true) flagProblems.push('--compare cannot be combined with --no-compare');
  if (options.ingest !== undefined) {
    const typed = [
      ['--print', options.print === true],
      ['--compare', options.compareTyped === true || typeof options.compare === 'string'],
      ['--no-compare', options.noCompareTyped === true || options.compare === false],
    ] as const;
    for (const [flag, isTyped] of typed) {
      if (isTyped) flagProblems.push(`--ingest cannot be combined with ${flag}: it attaches an answer, it does not compute statistics`);
    }
  }
  return flagProblems;
}

/** Writes `analysis/stats.json` and, without `--print`, the pack; with `--print` also records `analysisStats` in `report.json`. An exit code when a write fails. */
async function writeAnalysis(
  run: Extract<RunLookup, { ok: true }>,
  report: Report,
  raw: Record<string, unknown>,
  stats: AnalysisStats,
  compared: ScanCompare | null,
  options: AnalyzeOptions,
  io: Io,
): Promise<number> {
  const print = options.print === true;
  const purposes = print ? new Map<string, string>() : await loadPurposes(io, options, (text) => io.err(`warning: ${plainLine(text)}\n`));
  const files: Array<readonly [string, string]> = [['stats.json', json(stats)]];
  if (!print) {
    const journeys = await readJourneyLogs(run.dir, report);
    for (const text of journeys.warnings) io.err(`warning: ${plainLine(text)}\n`);
    const pack = buildAnalysisPack(stats, run.dir, purposes, compared ?? undefined, journeys.logs, await startedAs(io), report.findings);
    files.push(
      ['pack.md', renderAnalysisPackMarkdown(pack, stats)],
      ['pack.json', json(pack)],
      ['anomalies.schema.json', JSON.stringify(analysisAnswerJsonSchema(), null, 2)],
    );
  }
  // a run folder is input: the files go through temporary files and renames, never through a link (D270)
  // the pack tells the agent to write analysis/answer.json: a link planted there would make that write leave the run (D272)
  const written = await writeRunFiles(run.dir, 'analysis', files, print ? [] : ['answer.json']);
  if (!written.ok) return usageError(io, written.message);
  for (const path of written.removed) io.err(removedAnswerWarning(path));
  if (print) {
    // what the code counted, in the report (D318): after stats.json, which the numbers come from
    const analysisStats = analysisStatsOf(stats, new Date().toISOString());
    const printed = await reportFiles(run.dir, placeOf(run), { ...raw, analysisStats }, io, options);
    const stored = await writeRunFiles(run.dir, '', await withShareCopies(run.dir, report.run.id, printed, (text) => io.err(`warning: ${text}\n`)));
    if (!stored.ok) return usageError(io, stored.message);
  }
  return 0;
}

/** Exit 2 for a run with no page pass that has a request log, listing the passes left out and why. */
function noPagesError(io: Io, dir: string, notAnalyzed: Awaited<ReturnType<typeof readRunPages>>['notAnalyzed']): number {
  const shown = notAnalyzed.slice(0, NOT_ANALYZED_SHOWN).map((n) => `\n  ${plainLine(n.route)} at ${n.viewport}: ${plainLine(n.reason)}`);
  const more = notAnalyzed.length - NOT_ANALYZED_SHOWN;
  return usageError(io, `no page pass with a request log to analyze in ${plainLine(dir)}${shown.join('')}${more > 0 ? `\n  and ${more} more` : ''}`);
}

/**
 * `smokejumper analyze [run]`: reads the request logs of a run (files only: no browser, no network, no model, D269), computes
 * the statistics, compares them with an earlier run and writes `<run>/analysis/stats.json`, and, without `--print`, the pack an
 * agent's model reads (`pack.md`, `pack.json`, `anomalies.schema.json`). With `--print` it also records the counts and the items it
 * flagged in `report.json` as `analysisStats` and renders `report.html` again (D318, D406). It never changes the exit code of the run.
 * With `--ingest <file>` it attaches an answer to the report instead (`ingestAnalysis`).
 * Exit 0, or 2 for a bad flag, a run that cannot be read, one with no page to analyze or an answer that is not accepted.
 */
export async function runAnalyze(runArg: string | undefined, options: AnalyzeOptions, callerIo: Io, flags?: readonly GivenFlag[]): Promise<number> {
  return withSession(callerIo, options, 'analyze', async (session) => {
    // the session's io: what the body prints is also logged (a `warning: ` or `error: ` line)
    const { io } = session;
    setOutcome(io, 'analyze', { mode: options.ingest !== undefined ? 'ingest' : options.print === true ? 'print' : 'pack' });
    const flagProblems = flagProblemsOf(options);
    if (flagProblems.length > 0) {
      for (const problem of flagProblems) io.err(`error: ${problem}\n`);
      return 2;
    }

    const run = await resolveRunArg(io, options, runArg, 'report.json', session);
    if (!run.ok) return usageError(io, run.message);
    setOutcome(io, 'analyze', { runRef: run.ref });
    // the pack names this path in a shell block and in lines of pack.md: a newline would break them
    const dirProblem = runDirProblem(run.dir);
    if (dirProblem !== null) return usageError(io, dirProblem);
    const read = await readReport(run.dir);
    if ('error' in read) return usageError(io, read.error);
    // a report is input: what reaches the statistics and the pack is redacted again
    const report = redactDeep(read.report);
    if (options.ingest !== undefined) return ingestAnalysis(run.dir, placeOf(run), report, read.raw, options.ingest, io, options);

    const warn = (text: string): void => io.err(`warning: ${plainLine(text)}\n`);
    const analyzed = await readRunPages(run.dir, report);
    if (analyzed.pages.length === 0) return noPagesError(io, run.dir, analyzed.notAnalyzed);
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
    const failed = await writeAnalysis(run, report, read.raw, stats, compared.input, options, io);
    if (failed !== 0) return failed;
    const print = options.print === true;
    if (print) io.err(stats.flags.length === 0 ? `no flagged items in ${passes(stats.pages.length)}\n` : renderFlagTable(stats.flags));
    if (options.quiet !== true) io.err(`${comparedLine(compared, stats)}\n`);
    io.out(`${join(run.dir, 'analysis', print ? 'stats.json' : 'pack.md')}\n`);
    return 0;
  }, flags === undefined ? {} : { given: flags });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('analyze')
    .description('compute network and performance statistics for a run, compare them with an earlier run, and write a pack for an agent to find anomalies')
    .argument('[run]', 'a run directory, a run id, <name>, <name>/<id>, or "latest" (default)')
    .option('--compare <run>', 'the run to compare with (default: the previous run of the same group, else of the same command and base URL)')
    .option('--no-compare', 'do not compare with another run')
    .option('--print', 'print the flagged items, write stats.json and record the counts in report.json, with no pack')
    .option('--ingest <file>', "attach an agent's answer file to the run's report as an advisory anomalies section (replaces an earlier one), instead of computing statistics")
    .action(async (run: string | undefined, _opts: AnalyzeOptions, cmd: Command) => {
      // `rawArgs` is set by every parse and is missing from Commander's typings
      const typed = (program as Command & { rawArgs: string[] }).rawArgs;
      const flags = { compareConflict: compareFlagConflict(typed), compareTyped: compareTyped(typed), noCompareTyped: noCompareTyped(typed) };
      setCode(await runAnalyze(run, { ...cmd.optsWithGlobals<AnalyzeOptions>(), ...flags }, io, givenFlags(cmd)));
    });
}
