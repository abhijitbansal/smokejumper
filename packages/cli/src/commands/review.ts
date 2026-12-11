import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { Command } from 'commander';
import { redactDeep, ReportSchema, reviewAnswerJsonSchema, validateReviewAnswer, type Report } from '@smokejumper/core';
import { renderHtml } from '@smokejumper/report';
import type { Io } from '../io';
import { firstLine, plainLine } from '../text';
import { parseViewports } from './crawl';
import { findRun } from './report';
import { buildReviewPack, renderPackMarkdown, runRoutes, runWidths } from './review-pack';
import { guarded, type GlobalOptions } from './shared';

export interface ReviewOptions extends GlobalOptions {
  maxPages?: string;
  widths?: string;
  ingest?: string;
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
function notJson(text: string, error: unknown): string {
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

/**
 * `review --ingest <file>`: redacts the text of the answer an agent wrote like the findings of the report, then checks
 * it against the answer schema and the run (its routes and widths), so the limits apply to the text as it is stored,
 * and adds it to `report.json` as `review`, in place of any earlier one. Every other key of `report.json` is written back as it was read, `report.html` is rendered again
 * with the advisory section, and `summary.md`, `junit.xml` and the exit code of the run are not touched: the review
 * never gates (D233). Nothing is written when the answer is not accepted.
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
  const checked = validateReviewAnswer(redactDeep(answer), { routes: runRoutes(report), widths: runWidths(report), invariants: [] });
  if (!checked.ok) {
    const shown = checked.errors.slice(0, MAX_ERRORS_SHOWN).map((x) => `\n  ${plainLine(x)}`).join('');
    const more = checked.errors.length - MAX_ERRORS_SHOWN;
    return usageError(io, `${plainLine(answerFile)} is not a valid review answer:${shown}${more > 0 ? `\n  and ${more} more` : ''}`);
  }
  const review = { reviewer: checked.answer.reviewer, ingestedAt: new Date().toISOString(), findings: checked.answer.findings };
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
 * `smokejumper review [run]`: writes `<run>/review/pack.md`, `pack.json` and `findings.schema.json` from the run's
 * `report.json` and prints the path of `pack.md`. It reads files only: no browser, no network, no model (D233).
 * Exit 0, or 2 for a bad flag, a missing or invalid report, or a run with no page that has a screenshot.
 * With `--ingest <file>` it attaches an answer to the report instead (`ingestAnswer`); exit 0, or 2 for an answer that is not accepted.
 */
export async function runReview(runArg: string | undefined, options: ReviewOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    // every bad flag is named in one run, so an agent that passed two wrong values fixes both at once
    const flagProblems: string[] = [];
    let maxPages = DEFAULT_MAX_PAGES;
    let widths: number[] | undefined;
    if (options.ingest !== undefined) {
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

    const pack = buildReviewPack(report, dir, { maxPages, ...(widths ? { widths } : {}) });
    if (pack.routes.length === 0) {
      const why = pack.notReviewable.map((n) => `\n  ${plainLine(n.route)}: ${plainLine(n.reason)}`).join('');
      return usageError(io, `no page with a screenshot to review in ${dir}${why}`);
    }

    const reviewDir = join(pack.runDir, 'review');
    await mkdir(reviewDir, { recursive: true });
    await writeFile(join(reviewDir, 'pack.md'), renderPackMarkdown(pack));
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
    .option('--ingest <file>', "attach an agent's answer file to the run's report as an advisory review (replaces an earlier one), instead of writing a pack")
    .action(async (run: string | undefined, _opts: ReviewOptions, cmd: Command) => {
      setCode(await runReview(run, cmd.optsWithGlobals<ReviewOptions>(), io));
    });
}
