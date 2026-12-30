/**
 * The same page gives the same answer: a picture job that shows what an earlier job of the project showed gets the answer of
 * that job, and nobody reads it again. This module knows what "the same" is, when an answer may be kept, and how it is made
 * true of another run; `review-store.ts` keeps it on disk.
 */
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { redactDeep, validateReviewAnswer, type Instruction, type Report, type ReviewAnswer, type StoredReviewStoredAnswer } from '@smokejumper/core';
import { z } from 'zod';
import type { Io } from '../io';
import { firstLine, plainLine } from '../text';
import type { RunPlace } from './report-previous';
import { runSignedIn, type ReviewPack } from './review-pack';
import { isInside } from './review-paths';
import { isTextOnly } from './review-read';
import type { ReadBy } from './review-reuse-text';
import { cleanStore, isModel, jobAnswerSchema, jobFilesSchema, keepReading, keySchema, readReadings, STORE_FORMAT, type Reading } from './review-store';
import { visualAnswerFile } from './review-job-files';
import type { ReviewLevel } from './review-cost';
import { renderJobMarkdown, UNSEEN, type Told, type VisualJob, type VisualPage } from './review-visual';
import { readRunBytes, readRunFile } from './run-files';

type JobAnswer = Reading['answer'];

/** The flags of a pack that say which stored answers count. */
export interface ReuseOptions {
  fresh?: boolean;
  model?: string;
}

/** What is wrong with `--fresh` and `--model`; `beside` is a flag with which no picture job is written. */
export function reuseProblems({ fresh, model }: ReuseOptions, beside?: string): string[] {
  if (beside !== undefined) return [...(fresh === true ? ['--fresh'] : []), ...(model === undefined ? [] : ['--model'])].map((flag) => `${flag} cannot be used with ${beside}`);
  if (model === undefined) return [];
  if (fresh === true) return ['--model cannot be used with --fresh: it names whose stored answer is used, and --fresh uses none'];
  return model.trim() === '' ? ['--model needs the name of a model, as reviewer.model of an answer says it'] : [];
}

/**
 * The runs directory whose store this run may fill and use; none for a run outside it, and for one that was signed in or may
 * have been: what a page says to a user who signed in stays in the folder of its run. A report that does not say counts as one.
 */
async function storeOf(report: Report, place: RunPlace, dir: string): Promise<string | undefined> {
  if (place.id === null || report.run.signedIn !== false || runSignedIn(report)) return undefined;
  const [runs, run] = await Promise.all([place.runsDir, dir].map((path) => realpath(path).catch(() => null)));
  return runs != null && run != null && isInside(runs, run) ? place.runsDir : undefined;
}

const seen = <T extends { source: string }>(lines: readonly T[]): T[] => lines.filter((line) => !UNSEEN.has(line.source));

/** A page of a job with what differs between two runs of the same page taken out; `name` gives each file its neutral name. */
function neutralPage(page: VisualPage, name: (file: string) => string): VisualPage {
  return {
    ...page,
    codeFindings: seen(page.codeFindings),
    ...(page.known === undefined ? {} : { known: { ...page.known, findings: page.known.findings.map((finding) => ({ ...finding, run: '' })) } }),
    widths: page.widths.map((at) => ({
      ...at,
      screen: name(at.screen),
      parts: at.parts.map(name),
      ...(at.whole === undefined ? {} : { whole: name(at.whole) }),
      ...(at.text === undefined ? {} : { text: name(at.text) }),
    })),
  };
}

/** What a job shows, as its reader gets it. */
interface Shown {
  pack: Pick<ReviewPack, 'runDir' | 'runWidths' | 'sharedCodeFindings' | 'instructions'>;
  told: Told;
  /** the hash of a file of the run: both levels ask for every picture of the pack, and it is read once */
  hashOf: (file: string) => Promise<string>;
}

const sha = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

/** The hashes of the files of a run, each worked out when it is first asked for. */
export function fileHashes(runDir: string): Shown['hashOf'] {
  const known = new Map<string, Promise<string>>();
  return (file) => {
    const hash = known.get(file) ?? readRunBytes(runDir, file).then(sha);
    known.set(file, hash);
    return hash;
  };
}

/** One hash for what the files of a job hold, in the order the job names them. */
async function shownBy(files: readonly string[], hashOf: Shown['hashOf']): Promise<{ bytes: string[]; shown: string }> {
  const bytes: string[] = [];
  for (const file of files) bytes.push(await hashOf(file));
  return { bytes, shown: sha(JSON.stringify(bytes)) };
}

/**
 * The key of a job: a hash of its words, of the bytes of every file it names, and of `STORE_FORMAT`. Its words are written as
 * for a job alone in a folder of a fixed name, so they hold no run, no number and no file name; the instructions of the owner
 * are among them. What a small model saw for the economy level has a key of its own, so that it is never taken for an answer of
 * the thorough one. `good` is every key whose answer will do, the best group first and the newest of a group: an answer of the thorough level does for the economy
 * one, and one whose reader was told of no known finding is whole, whatever is known by now. Lines of a check that no picture
 * shows are left out: they hold times, which no two runs share. None when a file cannot be read.
 */
async function keysOf(job: VisualJob, { pack, told, hashOf }: Shown, level: ReviewLevel): Promise<{ key: string; files: string[]; shown: string; good: string[][] } | undefined> {
  const files: string[] = [];
  const pages = job.pages.map((page) => neutralPage(page, (file) => `file-${files.push(file)}`));
  const wordsOf = (shown: VisualPage[], said: Told): string =>
    renderJobMarkdown({ job: 1, of: 1, pages: shown }, { runDir: '/run', sharedCodeFindings: seen(pack.sharedCodeFindings ?? []) }, said, pack.instructions);
  const untold = wordsOf(pages.map(({ known: _known, ...page }) => page), { siteWide: told.siteWide, routes: [] });
  try {
    const { bytes, shown } = await shownBy(files, hashOf);
    const both = [wordsOf(pages, told), untold];
    const thorough = both.map((words) => sha(JSON.stringify([STORE_FORMAT, words, bytes])));
    const own = level === 'thorough' ? thorough : both.map((words) => sha(JSON.stringify([STORE_FORMAT, words, bytes, level])));
    return { key: own[0] as string, files, shown, good: (level === 'thorough' ? [thorough] : [thorough, own]).map((keys) => [...new Set(keys)]) };
  } catch {
    // a picture that cannot be read is said by the job itself; it only means that nothing can be compared
    return undefined;
  }
}

/** The ids of the instructions that a job with these pages shows. */
const idsOf = (instructions: ReadonlyArray<Pick<Instruction, 'id' | 'route'>>, routes: readonly string[]): string[] =>
  instructions.filter((i) => i.route === undefined || routes.includes(i.route)).map((i) => i.id);

/** What is wrong with an answer as one to this job alone: it speaks of the pages of the job and of nothing else. */
function jobProblem(answer: unknown, routes: string[], widths: number[], ids: string[]): string | undefined {
  const shape = jobAnswerSchema.safeParse(answer);
  if (!shape.success) return `${shape.error.issues[0]?.path.join('.') || 'the answer'}: ${shape.error.issues[0]?.message}`;
  const checked = validateReviewAnswer(answer, { routes, widths, invariants: [], pack: { routes: routes.map((route) => ({ route, urls: [] })), widths }, partial: true, visual: true, instructions: ids });
  // the last one: for a wrong route the first line only lists the right ones
  return checked.ok ? undefined : checked.errors.at(-1);
}

/** The words of a finding that may name a file. */
const TEXTS = ['title', 'detail', 'evidence', 'suggestion', 'loss'] as const;

function withTexts(answer: JobAnswer, change: (text: string) => string): JobAnswer {
  const findings = answer.findings.map((finding) => ({ ...finding, ...Object.fromEntries(TEXTS.flatMap((key) => (finding[key] === undefined ? [] : [[key, change(finding[key])]]))) }));
  return { ...answer, findings };
}

const stemOf = (file: string): string => basename(file, extname(file));

/** Puts the names of `to` in place of those of `from`, each with or without its folder and its ending. */
function renamer(from: readonly string[], to: readonly string[]): (text: string) => string {
  const names = new Map(from.map((file, i) => [stemOf(file), stemOf(to[i] ?? file)]));
  // a name of the tool holds `-` and `@` only, so nothing in it has a meaning of its own; a longer name is not a name of these
  const any = new RegExp(`(?<![\\w@-])(?:${[...names.keys()].join('|')})(?![\\w@-])`, 'g');
  return (text) => text.replace(any, (name) => names.get(name) ?? name);
}

/** The answer of a reading as the answer to this job, or why it is not one. The key was named by the pack of its run, which may be anybody's: the pictures were looked at by the ingest. */
function answerFor(reading: Reading, { files, shown }: { files: readonly string[]; shown: string }, routes: string[], pack: Shown['pack']): { text: string } | { problem: string } {
  if (reading.shown !== undefined && reading.shown !== shown) return { problem: 'it was given to other pictures' };
  if (reading.files.length !== files.length) return { problem: 'it names another number of files' };
  const answer = redactDeep(withTexts(reading.answer, renamer(reading.files, files)));
  const problem = jobProblem(answer, routes, pack.runWidths, idsOf(pack.instructions ?? [], routes));
  return problem === undefined ? { text: `${JSON.stringify(answer, null, 2)}\n` } : { problem };
}

/** What `pack.json` holds beside the files and routes of a job: what the ingest needs to keep its answer, and whose answer it got. */
export interface ReuseRecord {
  key?: string;
  files?: string[];
  stored?: ReadBy;
}
export interface JobReuse {
  record: ReuseRecord;
  /** the answer file of a job that is answered already */
  answer?: readonly [name: string, text: string];
}

/** The store and the choice of the flags, for `reuseJobs`. */
export interface Reuse extends ReuseOptions {
  report: Report;
  place: RunPlace;
  level: ReviewLevel;
}

async function storedAnswer(runsDir: string, key: string, { job, routes, model, pack, now, warn }: { job: { files: readonly string[]; shown: string }; routes: string[]; model: string | undefined; pack: Shown['pack']; now: number; warn: (text: string) => void }): Promise<{ stored: ReadBy; text: string } | undefined> {
  const found = await readReadings(runsDir, key, now);
  if ('broken' in found) {
    warn(`the stored answer ${key}.json is not used: ${found.broken}`);
    return undefined;
  }
  for (const reading of found.readings.filter((one) => model === undefined || isModel(one, model))) {
    const answer = answerFor(reading, job, routes, pack);
    if ('problem' in answer) {
      warn(`the stored answer ${key}.json is not used: ${answer.problem}`);
      continue;
    }
    const by = reading.answer.reviewer.model;
    return { text: answer.text, stored: { ...(by === undefined ? {} : { model: by }), run: reading.run, readAt: reading.readAt } };
  }
  return undefined;
}

/** For each job of a pack: its key, and the stored answer when there is one and the flags allow it. */
export async function reuseJobs(jobs: readonly VisualJob[], shown: Shown, { report, place, fresh, model, level }: Reuse, io: Io): Promise<JobReuse[]> {
  const none = jobs.map((): JobReuse => ({ record: {} }));
  const runsDir = jobs.length === 0 ? undefined : await storeOf(report, place, shown.pack.runDir);
  if (runsDir === undefined) return none;
  const warn = (text: string): void => io.err(`warning: ${plainLine(text)}\n`);
  const now = Date.now();
  const out: JobReuse[] = [];
  for (const job of jobs) {
    const hashed = await keysOf(job, shown, level);
    const known = hashed === undefined ? {} : { key: hashed.key, files: hashed.files };
    const routes = job.pages.map((page) => page.route);
    let found: Awaited<ReturnType<typeof storedAnswer>>;
    for (const keys of hashed === undefined || fresh === true ? [] : hashed.good) {
      if (hashed === undefined || found !== undefined) break;
      for (const key of keys) {
        const next = await storedAnswer(runsDir, key, { job: hashed, routes, model, pack: shown.pack, now, warn });
        if (next !== undefined && (found === undefined || Date.parse(next.stored.readAt) > Date.parse(found.stored.readAt))) found = next;
      }
    }
    out.push({ record: { ...known, ...(found === undefined ? {} : { stored: found.stored }) }, ...(found === undefined ? {} : { answer: [visualAnswerFile(job.job), found.text] as const }) });
  }
  return out;
}

/** The answer files of this pack that hold what it would write: made by an earlier pack of the run, and no reader's work. */
export async function unchangedAnswers(runDir: string, reuse: readonly JobReuse[]): Promise<string[]> {
  const same = await Promise.all(reuse.map(async ({ answer }) => (answer !== undefined && (await readRunFile(runDir, `review/${answer[0]}`).catch(() => null)) === answer[1] ? [answer[0]] : [])));
  return same.flat();
}

const jobSchema = z.object({
  job: z.string().regex(/^review\/visual-[1-9]\d{0,2}\.md$/),
  answer: z.string().regex(/^review\/visual-answer-[1-9]\d{0,2}\.json$/),
  routes: z.array(z.string()),
  key: keySchema.optional(),
  files: jobFilesSchema.optional(),
  stored: z.object({ model: z.string().optional(), run: z.string(), readAt: z.string() }).optional(),
});
export type PackedJob = z.infer<typeof jobSchema>;

const pageJobSchema = z.object({
  job: z.string().regex(/^review\/pages-[1-9]\d{0,2}\.md$/),
  answer: z.string().regex(/^review\/pages-answer-[1-9]\d{0,2}\.json$/),
  routes: z.array(z.string()),
  elsewhere: z.array(z.object({ route: z.string(), widths: z.array(z.number()) })).optional(),
});

/** The picture jobs and the page jobs of `review/pack.json`; an entry that is not in the shape a pack writes is left out. */
export async function packedJobs(runDir: string): Promise<{ pictures: PackedJob[]; pages: Array<z.infer<typeof pageJobSchema>> }> {
  let pack: unknown;
  try {
    pack = JSON.parse(await readRunFile(runDir, 'review/pack.json'));
  } catch {
    // the ingest has read the same file before and has said what is wrong with it
    return { pictures: [], pages: [] };
  }
  const { visualJobs, pageJobs } = (pack ?? {}) as { visualJobs?: unknown; pageJobs?: unknown };
  const read = <T>(jobs: unknown, schema: z.ZodType<T>): T[] => (Array.isArray(jobs) ? jobs : []).flatMap((job: unknown) => schema.safeParse(job).data ?? []);
  return { pictures: read(visualJobs, jobSchema), pages: read(pageJobs, pageJobSchema) };
}

/** The routes that more than one job of the pack shows: `--max-pictures` gave their widths to several readers. */
export function splitRoutes(jobs: readonly PackedJob[]): Set<string> {
  const all = jobs.flatMap((job) => [...new Set(job.routes)]);
  return new Set(all.filter((route, i) => all.indexOf(route) !== i));
}

/**
 * The review with the jobs whose answer was read in an earlier run. A file counts by its name, wherever it lies, and also when
 * somebody changed it: the pack gave it, so it is no reading of this run. A judge-only ingest keeps what was there.
 */
export function withStoredAnswers(review: Record<string, unknown>, jobs: readonly PackedJob[], files: readonly string[], earlier: unknown): Record<string, unknown> {
  const names = new Set(files.map((file) => basename(file)));
  const used = jobs.flatMap(({ job, answer, routes, stored }): StoredReviewStoredAnswer[] => (stored !== undefined && names.has(basename(answer)) ? [{ job, routes, ...stored }] : []));
  const before = (earlier as { storedAnswers?: unknown } | undefined)?.storedAnswers;
  const kept = used.length > 0 ? redactDeep(used) : before;
  return kept === undefined ? review : { ...review, storedAnswers: kept };
}

/** Deletes the stored answers that are too old, for a pack: a project that attaches no more answers would keep the words of its pages for good. */
export async function forgetOld(place: RunPlace, io: Io): Promise<void> {
  if (place.id === null) return;
  try {
    await cleanStore(place.runsDir, Date.now());
  } catch (e) {
    io.err(`warning: old picture answers could not be deleted: ${plainLine(firstLine((e as Error).message))}\n`);
  }
}

/** An answer as it is kept: masked by the ingest, without the folder of its run and without addresses, which no job shows. */
function toKeep(rest: unknown, runDirs: readonly string[]): unknown {
  const shape = jobAnswerSchema.safeParse(rest);
  if (!shape.success) return rest;
  const bare = withTexts(shape.data, (text) => runDirs.reduce((out, dir) => out.replaceAll(`${dir}/`, ''), text));
  return { ...bare, findings: bare.findings.map(({ url: _url, ...finding }) => finding) };
}

interface Kept {
  dir: string;
  place: RunPlace;
  report: Report;
  jobs: readonly PackedJob[];
  /** the answer files as the ingest read and masked them */
  parts: ReadonlyArray<{ file: string; rest: unknown }>;
  instructions: ReadonlyArray<Pick<Instruction, 'id' | 'route'>>;
  widths: number[];
}

/**
 * Keeps the answers of an ingest that succeeded, each under the key its pack gave it. An answer that was itself taken from the
 * store is not kept again, or it would never grow old. Nothing here fails the ingest: what could not be kept is said.
 */
export async function keepAnswers({ dir, place, report, jobs, parts, instructions, widths }: Kept, { io, quiet }: { io: Io; quiet: boolean }): Promise<void> {
  const runsDir = await storeOf(report, place, dir);
  const run = place.name === null ? place.id : `${place.name}/${place.id}`;
  if (runsDir === undefined || run === null || jobs.length === 0) return;
  const real = await realpath(dir);
  const now = Date.now();
  const hashOf = fileHashes(dir);
  const failure = (e: unknown): string => plainLine(firstLine((e as Error).message));
  for (const { file, rest } of parts) {
    // one that cannot be kept, such as one whose picture is gone, leaves the others alone
    try {
      const at = await realpath(file).catch(() => file);
      const job = jobs.find((one) => join(real, one.answer) === at);
      if (job?.key === undefined || job.files === undefined || job.stored !== undefined) continue;
      // the next run would take the word of a reader who saw no picture for a look at them
      if (isTextOnly(rest as ReviewAnswer)) continue;
      const answer = toKeep(rest, [dir, real]);
      const problem = jobProblem(answer, job.routes, widths, idsOf(instructions, job.routes));
      const failed = problem ?? (await keepReading(runsDir, job.key, { run, readAt: new Date(now).toISOString(), files: job.files, shown: (await shownBy(job.files, hashOf)).shown, answer: answer as JobAnswer }, now));
      if (failed !== undefined && !quiet) io.err(`${plainLine(`the answer ${basename(file)} is attached, and not kept for a later run: ${failed}`)}\n`);
    } catch (e) {
      io.err(`warning: the answer ${plainLine(basename(file))} could not be kept for a later run: ${failure(e)}\n`);
    }
  }
  await forgetOld(place, io);
}
