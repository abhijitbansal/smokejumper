import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { MAX_COVERAGE_LEFT_OUT, redactDeep, redactText, ReportSchema, reviewAnswerJsonSchema, validateReviewAnswer, type Report, type ReviewedEntry, type ReviewJudgment, type StoredReviewCoverage, type StoredReviewJudgment } from '@smokejumper/core';
import { renderHtml, renderReviewLine, spliceReview } from '@smokejumper/report';
import { loadConfig, loadSpecs, type Spec } from '@smokejumper/spec';
import type { Io } from '../io';
import { firstLine, plainLine } from '../text';
import { parseViewports } from './crawl';
import { withoutLinkedFiles } from './review-paths';
import { resolveRunArg } from './run-ref';
import { buildJudgeSection, readPackedJudge, type PackedJudge } from './review-judge';
import { buildReviewPack, renderPackMarkdown, runRoutes, runWidths } from './review-pack';
import { notJson, readReport, readRunFile, removedAnswerWarning, runDirProblem, usageError, writeRunFiles } from './run-files';
import { buildReportExtras, loadExtrasSources } from './report-extras';
import { guarded, type GlobalOptions } from './shared';

export interface ReviewOptions extends GlobalOptions {
  maxPages?: string;
  widths?: string;
  ingest?: string;
  judgeOnly?: boolean;
  variants?: string;
  notRun?: string;
}

/** The reasons `--not-run` takes (D315), in the order the error lists them. */
const NOT_RUN_REASONS = ['unattended', 'declined'] as const;
type NotRunReason = (typeof NOT_RUN_REASONS)[number];
const isNotRunReason = (value: string): value is NotRunReason => (NOT_RUN_REASONS as readonly string[]).includes(value);

const DEFAULT_MAX_PAGES = 25;
const MAX_MAX_PAGES = 1000;
const MAX_VARIANTS = 5;
const MAX_ERRORS_SHOWN = 50;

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
 * What the review covered, as `report.json` stores it (D314): the routes and URLs the pack offered, its widths and the widths
 * of the run, the routes it could not review, the routes it left out (the first 200 names, `leftOutMore` counts the rest) and,
 * when the answer has one, `reviewed` as the reviewer wrote it. The reviewer's list is its own statement and is not verified.
 */
function storedCoverage(packed: PackedJudge, reviewed: ReviewedEntry[] | undefined): StoredReviewCoverage | undefined {
  // a pack that says nothing of the routes it left out has no coverage to store: "nothing left out" would be a claim it never made
  if (packed.unreviewed === undefined) return undefined;
  const { leftOut, leftOutTotal, notReviewable, runWidths } = packed.unreviewed;
  const kept = leftOut.slice(0, MAX_COVERAGE_LEFT_OUT);
  return redactDeep({
    offered: packed.offered.routes,
    widths: packed.offered.widths,
    runWidths,
    notReviewable,
    leftOut: kept,
    leftOutMore: Math.max(0, leftOutTotal - kept.length),
    ...(reviewed === undefined ? {} : { reviewed }),
  });
}

/**
 * `review --ingest <file>`: redacts the text of the answer an agent wrote like the findings of the report, then checks
 * it against the answer schema and the run (its routes and widths) and, for the verdicts, against the invariants that
 * `review/pack.json` froze (not the spec files, which may have changed since), so the limits apply to the text as it is
 * stored, and adds it to `report.json` as `review`, in place of any earlier one, with its `kind` and the `coverage` of the
 * pack (D314). A judge-only pack (D236) keeps the findings, the coverage and the kind of an earlier review and replaces only the judgments. Every other key of `report.json` is written back as it
 * was read, `report.html` is rendered again with the advisory section, and `summary.md` gets the one AI review line between its
 * markers (D317) and nothing else; `junit.xml` and the exit code of the run are not touched: the review never gates (D233).
 * Nothing is written when the answer is not accepted.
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
  const checked = validateReviewAnswer(redactDeep(answer), {
    routes: runRoutes(report),
    widths: runWidths(report),
    invariants,
    ...(packed === undefined ? {} : { pack: packed.offered }),
  });
  const problems: string[] = checked.ok ? [] : [...checked.errors];
  if (checked.ok && packed?.judgeOnly === true && checked.answer.findings.length > 0) {
    problems.push('findings: a judge-only pack has no routes to review; write "findings": []');
  }
  if (!checked.ok || problems.length > 0) {
    const shown = problems.slice(0, MAX_ERRORS_SHOWN).map((x) => `\n  ${plainLine(x)}`).join('');
    const more = problems.length - MAX_ERRORS_SHOWN;
    return usageError(io, `${plainLine(answerFile)} is not a valid review answer:${shown}${more > 0 ? `\n  and ${more} more` : ''}`);
  }
  // a judge-only answer holds no findings and looked at no page: it keeps the findings, the coverage and the kind that an
  // earlier review stored, as they were read, and with none it is a judge-only review with no coverage (D314)
  const earlier = raw.review as { kind?: unknown; findings?: unknown; coverage?: unknown } | undefined;
  const judgeOnly = packed?.judgeOnly === true;
  const findings = judgeOnly ? (Array.isArray(earlier?.findings) ? earlier.findings : []) : checked.answer.findings;
  const kind = judgeOnly ? (earlier === undefined ? 'judge-only' : earlier.kind) : 'pages';
  const coverage = judgeOnly ? earlier?.coverage : packed === undefined ? undefined : storedCoverage(packed, checked.answer.reviewed);
  const review = {
    reviewer: checked.answer.reviewer,
    ingestedAt: new Date().toISOString(),
    ...(kind === undefined ? {} : { kind }),
    findings,
    ...(coverage === undefined ? {} : { coverage }),
    ...(packed !== undefined && packed.entries.length > 0 ? { judgments: storedJudgments(checked.answer.judgments ?? [], packed) } : {}),
  };
  const next: Record<string, unknown> = { ...raw, review };
  // a review of the pages answers "why is there none" (D315); a judge-only one looked at no page, so a recorded status still holds
  if (!judgeOnly) delete next.reviewStatus;
  return writeReport(dir, next, io, options);
}

/**
 * Writes `next` as `report.json` and renders `report.html` again from it: the page keeps its Network tab and its reference
 * bands, because the extras are read again from the run folder and the project as they are now. When the run has a `summary.md`
 * the AI review line is spliced into it (D317). `report.json` goes last: it is the report, and the file that is replaced only
 * after the others were. Prints the path of `report.html`.
 */
async function writeReport(dir: string, next: Record<string, unknown>, io: Io, options: ReviewOptions): Promise<number> {
  const parsed = ReportSchema.parse(next) as Report;
  // summary.md is read before anything is written, so a summary that cannot be read stops the command with nothing changed
  let summary: string | null = null;
  try {
    summary = await readRunFile(dir, 'summary.md');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return usageError(io, `cannot read ${plainLine(join(dir, 'summary.md'))}: ${plainLine(firstLine((e as Error).message))}`);
  }
  const html = renderHtml(parsed, await buildReportExtras(dir, redactDeep(parsed), await loadExtrasSources(io, options)));
  const files: Array<readonly [string, string]> = [];
  // the one AI review line (D317); a run with no summary.md gets none, and no summary.md is created
  if (summary !== null) files.push(['summary.md', spliceReview(summary, renderReviewLine(parsed))]);
  files.push(['report.html', html], ['report.json', `${JSON.stringify(next, null, 2)}\n`]);
  const written = await writeRunFiles(dir, '', files);
  if (!written.ok) return usageError(io, written.message);
  io.out(`${join(dir, 'report.html')}\n`);
  return 0;
}

/**
 * `review --not-run <reason>` (D315): records in `report.json` as `reviewStatus` why this run has no AI page review, and renders
 * `report.html` again. It reads no pack and writes none. The skill writes it; the CLI never detects CI. A run that already has a
 * page review (`kind: pages`, or a review stored before 0.3.0 with no kind) refuses: the status would contradict it.
 */
async function recordNotRun(dir: string, report: Report, raw: Record<string, unknown>, reason: NotRunReason, io: Io, options: ReviewOptions): Promise<number> {
  if (report.review !== undefined && report.review.kind !== 'judge-only') {
    return usageError(io, 'this run already has an AI page review; --not-run records nothing');
  }
  return writeReport(dir, { ...raw, reviewStatus: { state: 'not-run', reason, recordedAt: new Date().toISOString() } }, io, options);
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
    let variants = 1;
    if (options.notRun !== undefined) {
      if (!isNotRunReason(options.notRun)) flagProblems.push(`--not-run "${plainLine(options.notRun)}": accepted reasons: ${NOT_RUN_REASONS.join(', ')}`);
      const shaping = [['--ingest', options.ingest], ['--judge-only', options.judgeOnly === true ? 'set' : undefined], ['--variants', options.variants], ['--max-pages', options.maxPages], ['--widths', options.widths]] as const;
      for (const [flag, value] of shaping) {
        if (value !== undefined) flagProblems.push(`--not-run cannot be used with ${flag}`);
      }
    } else if (options.judgeOnly === true) {
      for (const [flag, value] of [['--max-pages', options.maxPages], ['--widths', options.widths], ['--ingest', options.ingest]] as const) {
        if (value !== undefined) flagProblems.push(`--judge-only cannot be combined with ${flag}: ${flag === '--ingest' ? 'it builds a pack, the ingest reads the kind of pack from pack.json' : 'it builds a pack with no routes to review'}`);
      }
      if (options.variants !== undefined) flagProblems.push('--variants cannot be used with --judge-only');
    } else if (options.ingest !== undefined) {
      for (const [flag, value] of [['--max-pages', options.maxPages], ['--widths', options.widths]] as const) {
        if (value !== undefined) flagProblems.push(`--ingest cannot be combined with ${flag}: it attaches an answer, it does not build a pack`);
      }
      if (options.variants !== undefined) flagProblems.push('--variants cannot be used with --ingest');
    } else {
      if (options.variants !== undefined) {
        if (!/^\d+$/.test(options.variants) || Number(options.variants) < 1 || Number(options.variants) > MAX_VARIANTS) {
          flagProblems.push(`--variants must be a whole number from 1 to ${MAX_VARIANTS} (got "${plainLine(options.variants)}")`);
        } else {
          variants = Number(options.variants);
        }
      }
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

    const run = await resolveRunArg(io, options, runArg, 'report.json');
    if (!run.ok) return usageError(io, run.message);
    const dir = run.dir;

    // the pack and the ingest command name this path in a shell block and in lines of pack.md: a newline would break them
    const dirProblem = runDirProblem(dir);
    if (dirProblem !== null) return usageError(io, dirProblem);

    const read = await readReport(dir);
    if ('error' in read) return usageError(io, read.error);
    const { report } = read;
    if (options.notRun !== undefined) return recordNotRun(dir, report, read.raw, options.notRun as NotRunReason, io, options);
    if (options.ingest !== undefined) return ingestAnswer(dir, report, read.raw, options.ingest, io, options);

    const inRun = runWidths(report);
    const missing = (widths ?? []).filter((w) => !inRun.includes(w));
    if (missing.length > 0) {
      return usageError(io, `--widths: the run has no page at ${missing.join(', ')} (widths in this run: ${inRun.join(', ') || 'none'})`);
    }

    // a file that is a link out of the run is never named in the pack: the agent is told to open every file it names (D270)
    const linked = await withoutLinkedFiles(report, dir);
    for (const text of linked.warnings) io.err(`warning: ${plainLine(text)}\n`);
    const judge = (report.judgeInputs ?? []).length > 0 ? await loadPackSpecs(io, options) : { specs: null, configPath: null };
    const judgeOnly = options.judgeOnly === true;
    const pack = buildReviewPack(linked.report, dir, { maxPages, variants, ...(widths ? { widths } : {}), specs: judge.specs, configPath: judge.configPath, judgeOnly });
    // why there is no invariants section, when that is not a spec's reason: it goes to pack.md and the error, not to pack.json
    const note = buildJudgeSection(linked.report, dir, judge.specs).note;
    if (judgeOnly && pack.invariants.length === 0) {
      const why = note !== undefined ? ` ${note}` : pack.notJudgeable.map((n) => `\n  ${plainLine(n.specId)} (${plainLine(n.route)}): ${plainLine(n.reason)}`).join('');
      return usageError(io, `nothing to judge:${why}`);
    }
    if (!judgeOnly && pack.routes.length === 0) {
      const why = pack.notReviewable.map((n) => `\n  ${plainLine(n.route)}: ${plainLine(n.reason)}`).join('');
      return usageError(io, `no page with a screenshot to review in ${dir}${why}`);
    }

    // a run folder is input: the files go through temporary files and renames, never through a link (D270)
    // the pack tells the agent to write review/answer.json: a link planted there would make that write leave the run (D272)
    const written = await writeRunFiles(
      pack.runDir,
      'review',
      [
        ['pack.md', renderPackMarkdown(pack, note)],
        ['pack.json', `${JSON.stringify(pack, null, 2)}\n`],
        ['findings.schema.json', JSON.stringify(reviewAnswerJsonSchema(), null, 2)],
      ],
      ['answer.json'],
    );
    if (!written.ok) return usageError(io, written.message);
    for (const path of written.removed) io.err(removedAnswerWarning(path));
    io.out(`${join(pack.runDir, 'review', 'pack.md')}\n`);
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('review')
    .description('write a review pack for a run: screenshots, page text and what the code checks found, for an agent to review like a manual tester')
    .argument('[run]', 'a run directory, a run id, <name>, <name>/<id>, or "latest" (default)')
    .option('--max-pages <n>', `review at most this many routes (default ${DEFAULT_MAX_PAGES})`)
    .option('--widths <w,w>', 'viewport widths to review, comma-separated (default: the smallest and the largest of the run)')
    .option('--variants <n>', `offer up to this many URLs of a route that has several, 1 to ${MAX_VARIANTS} (default 1)`)
    .option('--judge-only', 'write a pack of the invariants the run could not judge with a model, with no routes to review')
    .option('--ingest <file>', "attach an agent's answer file to the run's report as an advisory review (replaces an earlier one), instead of writing a pack")
    .option('--not-run <reason>', `record why no AI review ran (${NOT_RUN_REASONS.join(' or ')}) in the run's report, instead of writing a pack`)
    .action(async (run: string | undefined, _opts: ReviewOptions, cmd: Command) => {
      setCode(await runReview(run, cmd.optsWithGlobals<ReviewOptions>(), io));
    });
}
