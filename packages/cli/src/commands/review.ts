import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { Command } from 'commander';
import { redactDeep, redactText, ReportSchema, reviewAnswerJsonSchema, validateReviewAnswer, type Report, type ReviewJudgment, type StoredReviewJudgment } from '@smokejumper/core';
import { renderHtml } from '@smokejumper/report';
import { loadConfig, loadSpecs, type Spec } from '@smokejumper/spec';
import type { Io } from '../io';
import { firstLine, plainLine } from '../text';
import { parseViewports } from './crawl';
import { findRun } from './report';
import { buildJudgeSection, readPackedJudge, type PackedJudge } from './review-judge';
import { buildReviewPack, renderPackMarkdown, runRoutes, runWidths } from './review-pack';
import { guarded, type GlobalOptions } from './shared';

export interface ReviewOptions extends GlobalOptions {
  maxPages?: string;
  widths?: string;
  ingest?: string;
  judgeOnly?: boolean;
}

const DEFAULT_MAX_PAGES = 25;
const MAX_MAX_PAGES = 1000;
const SCHEMA_ISSUES_SHOWN = 5;
const MAX_ERRORS_SHOWN = 50;

const usageError = (io: Io, message: string): number => {
  io.err(`error: ${message}\n`);
  return 2;
};

/** A run argument that names a directory (`./runs/x`, `/abs/x`, `.`), as opposed to a run id or `latest`. */
function isDirectoryArg(arg: string): boolean {
  return arg === '.' || arg === '..' || arg.includes('/') || arg.includes(sep);
}

// C0 controls (newline and ESC included) and DEL: a run directory that holds one breaks the commands pack.md prints
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

/**
 * `is not valid JSON`, with the line and column of the first problem when the parser says where it is. Never the parser's
 * own message: it quotes a snippet of the file, and a file given by mistake (a `.env`) must not be echoed to a log (D233).
 */
export function notJson(text: string, error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  // anchored to the end: the snippet form of the message quotes the file, which may itself say "JSON at position 2"
  const at = /JSON at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(message);
  const position = at !== null ? Number(at[1]) : /^Unexpected end of JSON input$/.test(message) ? text.length : undefined;
  if (position === undefined || position > text.length) return 'is not valid JSON';
  const before = text.slice(0, position);
  return `is not valid JSON (line ${before.split('\n').length}, column ${position - before.lastIndexOf('\n')})`;
}

async function readReport(dir: string): Promise<{ report: Report; raw: Record<string, unknown> } | { error: string }> {
  const file = join(dir, 'report.json');
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { error: `no report.json in ${dir}` };
    return { error: `cannot read ${file}: ${firstLine((e as Error).message)}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { error: `${plainLine(file)} ${notJson(text, e)}` };
  }
  const parsed = ReportSchema.safeParse(raw);
  if (parsed.success) return { report: parsed.data, raw: raw as Record<string, unknown> };
  const issues = parsed.error.issues.slice(0, SCHEMA_ISSUES_SHOWN).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  const more = parsed.error.issues.length - issues.length;
  return { error: `${file} does not match the report schema: ${issues.join('; ')}${more > 0 ? `; and ${more} more` : ''}` };
}

/** An answer that names verdicts: a non-empty `judgments` array. Any other value is left to the answer schema, which says what is wrong with it. */
const hasJudgments = (answer: unknown): boolean => {
  const judgments = typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? (answer as { judgments?: unknown }).judgments : undefined;
  return Array.isArray(judgments) && judgments.length > 0;
};

/** The verdicts of an accepted answer as `report.json` stores them, in (spec, index) order, with the route and the text of each invariant from the pack. */
function storedJudgments(judgments: ReviewJudgment[], packed: PackedJudge): StoredReviewJudgment[] {
  const entries = new Map(packed.entries.map((e) => [e.specId, e]));
  return [...judgments]
    .sort((a, b) => (a.specId < b.specId ? -1 : a.specId > b.specId ? 1 : a.index - b.index))
    .map((j) => {
      const entry = entries.get(j.specId) as PackedJudge['entries'][number];
      return redactDeep({
        specId: j.specId,
        route: entry.route,
        invariant: entry.invariants[j.index] as string,
        verdict: j.verdict,
        reason: j.reason,
        ...(j.evidence === undefined ? {} : { evidence: j.evidence }),
      });
    });
}

/**
 * `review --ingest <file>`: redacts the text of the answer an agent wrote like the findings of the report, then checks
 * it against the answer schema and the run (its routes and widths) and, for the verdicts, against the invariants that
 * `review/pack.json` froze (not the spec files, which may have changed since), so the limits apply to the text as it is
 * stored, and adds it to `report.json` as `review`, in place of any earlier one. A judge-only pack (D236) keeps the
 * findings of an earlier review and replaces only the judgments. Every other key of `report.json` is written back as it
 * was read, `report.html` is rendered again with the advisory section, and `summary.md`, `junit.xml` and the exit code of
 * the run are not touched: the review never gates (D233). Nothing is written when the answer is not accepted.
 */
async function ingestAnswer(dir: string, report: Report, raw: Record<string, unknown>, file: string, io: Io, options: ReviewOptions): Promise<number> {
  const answerFile = resolve(io.cwd, options.cwd ?? '.', file);
  let text: string;
  try {
    text = await readFile(answerFile, 'utf8');
  } catch (e) {
    return usageError(io, `cannot read ${plainLine(answerFile)}: ${firstLine((e as Error).message)}`);
  }
  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch (e) {
    return usageError(io, `${plainLine(answerFile)} ${notJson(text, e)}`);
  }
  // Redact before checking: redaction lengthens text ("?key=1" becomes "?key=REDACTED"), and the limits of the answer
  // apply to the text as it is stored, so an over-long field is a normal answer error and not a failure at the write.
  let packed: PackedJudge | undefined;
  try {
    packed = await readPackedJudge(dir);
  } catch (e) {
    // a pack.json that exists and cannot be read (a permission, a directory): "run review first" would not cure it
    return usageError(io, `cannot read ${plainLine(join(dir, 'review', 'pack.json'))}: ${plainLine(firstLine((e as Error).message))}`);
  }
  if (packed === undefined && hasJudgments(answer)) {
    return usageError(io, `run "smokejumper review" for this run first: ${plainLine(join(dir, 'review'))} has no pack.json with the invariants to judge`);
  }
  const invariants = (packed?.entries ?? []).map((e) => ({ specId: e.specId, count: e.invariants.length }));
  const checked = validateReviewAnswer(redactDeep(answer), { routes: runRoutes(report), widths: runWidths(report), invariants });
  const problems: string[] = checked.ok ? [] : [...checked.errors];
  if (checked.ok && packed?.judgeOnly === true && checked.answer.findings.length > 0) {
    problems.push('findings: a judge-only pack has no routes to review; write "findings": []');
  }
  if (!checked.ok || problems.length > 0) {
    const shown = problems.slice(0, MAX_ERRORS_SHOWN).map((x) => `\n  ${plainLine(x)}`).join('');
    const more = problems.length - MAX_ERRORS_SHOWN;
    return usageError(io, `${plainLine(answerFile)} is not a valid review answer:${shown}${more > 0 ? `\n  and ${more} more` : ''}`);
  }
  // a judge-only answer holds no findings: it keeps the ones an earlier review stored, as they were read
  const keptFindings = (raw.review as { findings?: unknown } | undefined)?.findings;
  const findings = packed?.judgeOnly === true ? (Array.isArray(keptFindings) ? keptFindings : []) : checked.answer.findings;
  const review = {
    reviewer: checked.answer.reviewer,
    ingestedAt: new Date().toISOString(),
    findings,
    ...(packed !== undefined && packed.entries.length > 0 ? { judgments: storedJudgments(checked.answer.judgments ?? [], packed) } : {}),
  };
  const next = { ...raw, review };
  const html = renderHtml(ReportSchema.parse(next) as Report);
  // report.json last: it is the report, and the file that is replaced only after the other one was
  await replaceFiles(dir, [
    ['report.html', html],
    ['report.json', `${JSON.stringify(next, null, 2)}\n`],
  ]);
  io.out(`${join(dir, 'report.html')}\n`);
  return 0;
}

/**
 * Writes every text to a temporary file in `dir`, then renames each over its file, so a failed write (a full disk)
 * never leaves a half-written `report.json`; a temporary file that is left over is removed. The renames are one after
 * the other: a failure at the second leaves the first replaced, and the same `--ingest` again repairs it.
 */
async function replaceFiles(dir: string, files: ReadonlyArray<readonly [name: string, text: string]>): Promise<void> {
  const temps = files.map(([name]) => join(dir, `.${name}.${randomUUID()}.tmp`));
  try {
    await Promise.all(files.map(([, text], i) => writeFile(temps[i] as string, text)));
    for (const [i, [name]] of files.entries()) await rename(temps[i] as string, join(dir, name));
  } finally {
    await Promise.all(temps.map((temp) => rm(temp, { force: true })));
  }
}

/**
 * The specs the pack reads the invariant texts from, through the config found from `--cwd` and `--config`. A config or a spec
 * folder that cannot be read is a warning and `specs: null`: the pack is still built, without the invariants section.
 */
async function loadPackSpecs(io: Io, options: ReviewOptions): Promise<{ specs: Spec[] | null; configPath: string | null }> {
  const cwd = resolve(io.cwd, options.cwd ?? '.');
  try {
    const config = await loadConfig(cwd, options.config);
    if (config === null) throw new Error(`no smokejumper.config.{ts,mts,mjs,js} found in ${cwd}`);
    const loaded = await loadSpecs(resolve(config.root, config.specsDir), config.root);
    if (loaded.errors.length > 0) io.err(`warning: ${loaded.errors.length} spec file(s) in ${plainLine(config.specsDir)} are invalid and were not read: their invariants are not judgeable\n`);
    return { specs: loaded.specs, configPath: config.file };
  } catch (e) {
    // redacted: a config error can name a URL with user info or a token (the same text of report.json goes through redactText)
    io.err(`warning: invariants not judged: ${plainLine(redactText(firstLine((e as Error).message)))}\n`);
    return { specs: null, configPath: null };
  }
}

/**
 * `smokejumper review [run]`: writes `<run>/review/pack.md`, `pack.json` and `findings.schema.json` from the run's
 * `report.json` and prints the path of `pack.md`. It reads files only (the run's and, when the run has `judgeInputs`, the
 * project's config and spec files, which it loads and runs): no browser, no network, no model (D233, D236).
 * Exit 0, or 2 for a bad flag, a missing or invalid report, or a run with no page that has a screenshot.
 * With `--ingest <file>` it attaches an answer to the report instead (`ingestAnswer`); exit 0, or 2 for an answer that is not accepted.
 */
export async function runReview(runArg: string | undefined, options: ReviewOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    // every bad flag is named in one run, so an agent that passed two wrong values fixes both at once
    const flagProblems: string[] = [];
    let maxPages = DEFAULT_MAX_PAGES;
    let widths: number[] | undefined;
    if (options.judgeOnly === true) {
      for (const [flag, value] of [['--max-pages', options.maxPages], ['--widths', options.widths], ['--ingest', options.ingest]] as const) {
        if (value !== undefined) flagProblems.push(`--judge-only cannot be combined with ${flag}: ${flag === '--ingest' ? 'it builds a pack, the ingest reads the kind of pack from pack.json' : 'it builds a pack with no routes to review'}`);
      }
    } else if (options.ingest !== undefined) {
      for (const [flag, value] of [['--max-pages', options.maxPages], ['--widths', options.widths]] as const) {
        if (value !== undefined) flagProblems.push(`--ingest cannot be combined with ${flag}: it attaches an answer, it does not build a pack`);
      }
    } else {
      if (options.maxPages !== undefined) {
        if (!/^\d+$/.test(options.maxPages) || Number(options.maxPages) < 1 || Number(options.maxPages) > MAX_MAX_PAGES) {
          flagProblems.push(`--max-pages must be a whole number from 1 to ${MAX_MAX_PAGES} (got "${plainLine(options.maxPages)}")`);
        } else {
          maxPages = Number(options.maxPages);
        }
      }
      if (options.widths !== undefined) {
        widths = parseViewports(options.widths) ?? undefined;
        if (widths === undefined) flagProblems.push(`--widths must be comma-separated integers from 200 to 4000 (got "${plainLine(options.widths)}")`);
      }
    }
    if (flagProblems.length > 0) {
      for (const problem of flagProblems) io.err(`error: ${problem}\n`);
      return 2;
    }

    let dir: string;
    if (runArg !== undefined && isDirectoryArg(runArg)) {
      dir = resolve(io.cwd, options.cwd ?? '.', runArg);
    } else {
      const run = await findRun(io, options, runArg, 'report.json');
      if (!run.ok) return usageError(io, run.message);
      dir = join(run.runsDir, run.id);
    }

    // the pack and the ingest command name this path in a shell block and in lines of pack.md: a newline would break them
    if (CONTROL_CHARACTER.test(dir)) {
      return usageError(io, `the run directory ${plainLine(dir)} holds a control character (a newline, a tab or similar); rename it, or copy the run to a folder whose path has none`);
    }

    const read = await readReport(dir);
    if ('error' in read) return usageError(io, read.error);
    const { report } = read;
    if (options.ingest !== undefined) return ingestAnswer(dir, report, read.raw, options.ingest, io, options);

    const inRun = runWidths(report);
    const missing = (widths ?? []).filter((w) => !inRun.includes(w));
    if (missing.length > 0) {
      return usageError(io, `--widths: the run has no page at ${missing.join(', ')} (widths in this run: ${inRun.join(', ') || 'none'})`);
    }

    const judge = (report.judgeInputs ?? []).length > 0 ? await loadPackSpecs(io, options) : { specs: null, configPath: null };
    const judgeOnly = options.judgeOnly === true;
    const pack = buildReviewPack(report, dir, { maxPages, ...(widths ? { widths } : {}), specs: judge.specs, configPath: judge.configPath, judgeOnly });
    // why there is no invariants section, when that is not a spec's reason: it goes to pack.md and the error, not to pack.json
    const note = buildJudgeSection(report, dir, judge.specs).note;
    if (judgeOnly && pack.invariants.length === 0) {
      const why = note !== undefined ? ` ${note}` : pack.notJudgeable.map((n) => `\n  ${plainLine(n.specId)} (${plainLine(n.route)}): ${plainLine(n.reason)}`).join('');
      return usageError(io, `nothing to judge:${why}`);
    }
    if (!judgeOnly && pack.routes.length === 0) {
      const why = pack.notReviewable.map((n) => `\n  ${plainLine(n.route)}: ${plainLine(n.reason)}`).join('');
      return usageError(io, `no page with a screenshot to review in ${dir}${why}`);
    }

    const reviewDir = join(pack.runDir, 'review');
    await mkdir(reviewDir, { recursive: true });
    await writeFile(join(reviewDir, 'pack.md'), renderPackMarkdown(pack, note));
    await writeFile(join(reviewDir, 'pack.json'), `${JSON.stringify(pack, null, 2)}\n`);
    await writeFile(join(reviewDir, 'findings.schema.json'), JSON.stringify(reviewAnswerJsonSchema(), null, 2));
    io.out(`${join(reviewDir, 'pack.md')}\n`);
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('review')
    .description('write a review pack for a run: screenshots, page text and what the code checks found, for an agent to review like a manual tester')
    .argument('[run]', 'a run directory, a run id, or "latest" (default)')
    .option('--max-pages <n>', `review at most this many routes (default ${DEFAULT_MAX_PAGES})`)
    .option('--widths <w,w>', 'viewport widths to review, comma-separated (default: the smallest and the largest of the run)')
    .option('--judge-only', 'write a pack of the invariants the run could not judge with a model, with no routes to review')
    .option('--ingest <file>', "attach an agent's answer file to the run's report as an advisory review (replaces an earlier one), instead of writing a pack")
    .action(async (run: string | undefined, _opts: ReviewOptions, cmd: Command) => {
      setCode(await runReview(run, cmd.optsWithGlobals<ReviewOptions>(), io));
    });
}
