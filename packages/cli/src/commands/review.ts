import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { Command } from 'commander';
import { ReportSchema, reviewAnswerJsonSchema, type Report } from '@smokejumper/core';
import type { Io } from '../io';
import { firstLine, plainLine } from '../text';
import { parseViewports } from './crawl';
import { findRun } from './report';
import { buildReviewPack, renderPackMarkdown, runWidths } from './review-pack';
import { guarded, type GlobalOptions } from './shared';

export interface ReviewOptions extends GlobalOptions {
  maxPages?: string;
  widths?: string;
}

const DEFAULT_MAX_PAGES = 25;
const MAX_MAX_PAGES = 1000;
const SCHEMA_ISSUES_SHOWN = 5;

const usageError = (io: Io, message: string): number => {
  io.err(`error: ${message}\n`);
  return 2;
};

/** A run argument that names a directory (`./runs/x`, `/abs/x`, `.`), as opposed to a run id or `latest`. */
function isDirectoryArg(arg: string): boolean {
  return arg === '.' || arg === '..' || arg.includes('/') || arg.includes(sep);
}

async function readReport(dir: string): Promise<{ report: Report } | { error: string }> {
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
    return { error: `${file} is not valid JSON: ${firstLine((e as Error).message)}` };
  }
  const parsed = ReportSchema.safeParse(raw);
  if (parsed.success) return { report: parsed.data };
  const issues = parsed.error.issues.slice(0, SCHEMA_ISSUES_SHOWN).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  const more = parsed.error.issues.length - issues.length;
  return { error: `${file} does not match the report schema: ${issues.join('; ')}${more > 0 ? `; and ${more} more` : ''}` };
}

/**
 * `smokejumper review [run]`: writes `<run>/review/pack.md`, `pack.json` and `findings.schema.json` from the run's
 * `report.json` and prints the path of `pack.md`. It reads files only: no browser, no network, no model (D233).
 * Exit 0, or 2 for a bad flag, a missing or invalid report, or a run with no page that has a screenshot.
 */
export async function runReview(runArg: string | undefined, options: ReviewOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    let maxPages = DEFAULT_MAX_PAGES;
    if (options.maxPages !== undefined) {
      if (!/^\d+$/.test(options.maxPages) || Number(options.maxPages) < 1 || Number(options.maxPages) > MAX_MAX_PAGES) {
        return usageError(io, `--max-pages must be a whole number from 1 to ${MAX_MAX_PAGES} (got "${plainLine(options.maxPages)}")`);
      }
      maxPages = Number(options.maxPages);
    }
    let widths: number[] | undefined;
    if (options.widths !== undefined) {
      widths = parseViewports(options.widths) ?? undefined;
      if (widths === undefined) return usageError(io, `--widths must be comma-separated integers from 200 to 4000 (got "${plainLine(options.widths)}")`);
    }

    let dir: string;
    if (runArg !== undefined && isDirectoryArg(runArg)) {
      dir = resolve(io.cwd, options.cwd ?? '.', runArg);
    } else {
      const run = await findRun(io, options, runArg, 'report.json');
      if (!run.ok) return usageError(io, run.message);
      dir = join(run.runsDir, run.id);
    }

    const read = await readReport(dir);
    if ('error' in read) return usageError(io, read.error);
    const { report } = read;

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
    .action(async (run: string | undefined, _opts: ReviewOptions, cmd: Command) => {
      setCode(await runReview(run, cmd.optsWithGlobals<ReviewOptions>(), io));
    });
}
