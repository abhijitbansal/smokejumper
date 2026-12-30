/** Writes the pack of a review into the folder of its run: `pack.md`, `pack.json`, the schema of an answer and the jobs of the helpers. */
import { lstat, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { reviewAnswerJsonSchema, type Report } from '@smokejumper/core';
import type { Spec } from '@smokejumper/spec';
import type { Io } from '../io';
import { plainLine } from '../text';
import { estimateLines, reviewEstimate, type ReviewLevel } from './review-cost';
import { cutSnapshots } from './review-cut';
import { economyLead, pageJobCount, pageJobRecord, pageJobs, renderEconomyMarkdown, renderPageJob, type PageJob, type PageJobText } from './review-economy';
import { isHelperAnswerName, isJobFile, isVisualFile, pageAnswerFile, pageJobFile, readFileName, visualAnswerFile, visualJobFile } from './review-job-files';
import { askedSchema, type OwnSources } from './review-instructions';
import { knownCount } from './review-journeys';
import { judgedPictures } from './review-judge';
import { asksAppVersion, renderJudgeOnlyMarkdown, type buildReviewPack } from './review-pack';
import type { withoutLinkedFiles } from './review-paths';
import { READER_IS, readerLead, readerPageRecords, readersOf, readersSize, renderReader, renderReadersMarkdown, type Reader } from './review-readers';
import { fileHashes, forgetOld, reuseJobs, unchangedAnswers, type Reuse } from './review-reuse';
import { answeredJobMarkdown, answeredNotes } from './review-reuse-text';
import { jobRecord, pagePictures, picturesOf, renderJobMarkdown, visualJobs, type VisualJob } from './review-visual';
import { removedAnswerWarning, usageError, writeRunFiles } from './run-files';
import { specUpdatesJsonSchema } from './spec-refresh-answer';
import { readSpecMarks } from './spec-refresh-write';

/** The most picture jobs of a pack: their files are numbered with three digits. */
const MAX_JOBS = 999;

const counted = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

export interface PackSpecs {
  specs: Spec[] | null;
  configPath: string | null;
  /** the resolved specs folder; undefined when the specs were not loaded */
  specsDir?: string;
  /** the config sends a header or basic auth, `SMOKEJUMPER_HEADERS` of the environment included (D356) */
  access?: boolean;
  /** the config's `review.instructions` (D595) */
  instructions?: string[];
}

/** What a pack is built from: the report without the files that are links out of the run, the specs it offers and why. */
export interface PackPlan {
  linked: Awaited<ReturnType<typeof withoutLinkedFiles>>;
  judgeOnly: boolean;
  refreshing: boolean;
  tags: string[];
  /** a pack with routes writes the visual pass too, unless `--no-visual` (D443) */
  visual: boolean;
  judge: PackSpecs;
  /** the specs that carry a tag of `--tag`, when it was given */
  tagged: Spec[] | undefined;
  /** the config's instructions and the specs whose `review` key holds more (D595); undefined where neither was read */
  own: OwnSources | undefined;
  /** the report the pack is built from: with `--tag`, only the invariants of the tagged specs */
  scoped: Report;
  level: ReviewLevel;
  /** `--max-pictures`: the most pictures a picture job may hold */
  maxPictures?: number;
}

/**
 * The JSON Schema of an answer for `findings.schema.json`: the review answer's and the `specUpdates` property of D332, for
 * every pack. A pack that offers no spec still lists it; the ingest, not the schema, refuses `specUpdates` for it.
 */
function answerJsonSchema(): object {
  const schema = reviewAnswerJsonSchema() as { properties?: Record<string, unknown> };
  return { ...schema, properties: { ...schema.properties, specUpdates: specUpdatesJsonSchema() } };
}

/**
 * Removes what an earlier pack left of its jobs, whatever it is: its answers (they answered other pictures) and the job
 * files this pack does not write (`written`). Removing a link removes the link. `writeRunFiles` has checked the folder, and a
 * name that is a folder stays. One warning counts and names what was removed, the answers first: they were a reader's work.
 */
async function clearJobs(runDir: string, written: ReadonlySet<string>, io: Io): Promise<void> {
  const names = (await readdir(join(runDir, 'review'))).filter((n) => isJobFile(n) && !written.has(n)).sort();
  const removed: string[] = [];
  for (const name of [...names.filter(isHelperAnswerName), ...names.filter((n) => !isHelperAnswerName(n))]) {
    const path = join(runDir, 'review', name);
    const info = await lstat(path).catch(() => null);
    if (info === null || info.isDirectory()) continue;
    await unlink(path);
    removed.push(plainLine(path));
  }
  const of = names.every(isVisualFile) ? 'an earlier visual pass' : 'an earlier pack';
  if (removed.length > 0) io.err(`warning: removed ${counted(removed.length, 'file')} of ${of}: ${removed.join(', ')}\n`);
}

/** Writes `review/pack.md`, `pack.json`, `findings.schema.json` and, with a visual pass, its jobs, and prints the path of `pack.md`. */
export async function writePack(pack: ReturnType<typeof buildReviewPack>, note: string | undefined, plan: PackPlan, reuse: Reuse, io: Io, quiet: boolean): Promise<number> {
  // the marks say which fields of an offered draft are the user's, for the section of pack.md; they are not part of pack.json
  const marks = pack.refreshable.length > 0 && plan.judge.specs !== null ? await readSpecMarks(plan.judge.specs) : undefined;
  const cut = await cutSnapshots(plan.linked.report, pack.runDir);
  // pack.md names the slices too, with --no-visual as well; a judge-only pack has no route
  const pictures = await pagePictures(plan.linked.report, pack, cut);
  const jobs = plan.visual ? visualJobs(pictures, pack.widths, plan.maxPictures) : [];
  if (jobs.length > MAX_JOBS) return usageError(io, `the pack would have ${jobs.length} picture jobs, and ${MAX_JOBS} is the most: raise --max-pictures or lower --max-pages`);
  const checked = { ...pack, invariants: await judgedPictures(pack.invariants, pack.runDir) };
  const told = { siteWide: plan.linked.report.siteWide, routes: pack.routes };
  await forgetOld(reuse.place, io);
  const shown = { pack, told, hashOf: fileHashes(pack.runDir) };
  const reused = await reuseJobs(jobs, shown, reuse, io);
  const records = jobs.map((job, i) => ({ ...jobRecord(job), ...reused[i]?.record }));
  // the store holds the answers of a small model apart, so what is left to read differs by level; the look for the other level says nothing
  const other: ReviewLevel = plan.level === 'economy' ? 'thorough' : 'economy';
  const elsewhere = pack.judgeOnly ? [] : await reuseJobs(jobs, shown, { ...reuse, level: other }, { ...io, err: () => undefined });
  const storedAt = (level: ReviewLevel): ReadonlySet<number> => new Set((level === plan.level ? reused : elsewhere).flatMap(({ record }, i) => (record.stored === undefined ? [] : [(jobs[i] as VisualJob).job])));
  // the readers are worked out for an economy pack too: its estimate says what they would take
  const allReaders = pack.judgeOnly ? [] : readersOf(checked, jobs, storedAt('thorough'), pictures);
  const readers = plan.level === 'thorough' ? allReaders : [];
  const estimate = pack.judgeOnly ? undefined : reviewEstimate({
    thorough: readersSize(allReaders),
    economy: {
      pages: pack.routes.reduce((sum, route) => sum + 1 + (route.variants?.length ?? 0), 0),
      pageJobs: pageJobCount(pack.routes.length),
      pictures: jobs.filter(({ job }) => !storedAt('economy').has(job)).map(picturesOf),
    },
  });
  const sized = estimate === undefined ? checked : { ...checked, level: plan.level, estimate };
  const looked = jobs.length > 0 ? { ...sized, visualJobs: records } : sized;
  const pageWork = plan.level === 'economy' ? pageJobs(looked) : readers.flatMap(({ page }) => (page === undefined ? [] : [page]));
  const whole = pack.judgeOnly ? looked : plan.level === 'economy' ? { ...looked, pageJobs: pageWork.map(pageJobRecord) } : { ...looked, pageJobs: readerPageRecords(readers), readers: true as const };
  const jobFiles = jobs.map((job, i) => {
    const { routes, stored } = records[i] as (typeof records)[number];
    return [visualJobFile(job.job), stored === undefined ? renderJobMarkdown(job, pack, told, pack.instructions) : answeredJobMarkdown({ ...job, routes, stored, own: pack.run.id })] as const;
  });
  const asksVersion = asksAppVersion(plan.linked.report, plan.judgeOnly);
  const pageFiles = pageTexts(pageWork, readers, jobs.length > 0, { asksVersion, cut, pictures, ...(marks === undefined ? {} : { marks }) });
  const readFiles = readers.map((reader) => [readFileName(reader.n), renderReader(reader, readers.length, pack)] as const);
  const packText = pack.judgeOnly ? renderJudgeOnlyMarkdown(whole, note, cut) : plan.level === 'economy' ? renderEconomyMarkdown(whole, pageWork, note) : renderReadersMarkdown(whole, readers, note);
  const unchanged = await unchangedAnswers(pack.runDir, reused);
  const schema = askedSchema(answerJsonSchema(), { instructions: pack.instructions !== undefined, ideas: !pack.judgeOnly });
  // a run folder is input: the files go through temporary files and renames, never through a link (D270)
  // the pack tells the agent to write review/answer.json: a link planted there would make that write leave the run (D272)
  const written = await writeRunFiles(
    pack.runDir,
    'review',
    [
      ['pack.md', packText],
      ['pack.json', `${JSON.stringify(whole, null, 2)}\n`],
      ['findings.schema.json', JSON.stringify(schema, null, 2)],
      ...jobFiles,
      ...pageFiles,
      ...readFiles,
    ],
    ['answer.json', ...pageWork.map((job) => pageAnswerFile(job.job)), ...jobs.map((job) => visualAnswerFile(job.job))],
  );
  if (!written.ok) return usageError(io, written.message);
  for (const path of written.removed) io.err(removedAnswerWarning(path));
  await clearJobs(pack.runDir, new Set([...[...jobFiles, ...pageFiles, ...readFiles].map(([name]) => name), ...unchanged]), io);
  // after the answers of an earlier pack are gone, so that one a reader wrote is named before it is replaced
  const answers = await writeRunFiles(pack.runDir, 'review', reused.flatMap(({ answer }) => (answer === undefined ? [] : [answer])));
  if (!answers.ok) return usageError(io, answers.message);
  const costs = estimate === undefined ? [] : estimateLines(estimate, plan.level);
  if (!quiet) for (const line of [packedLine(pack, jobs.length, pageWork.length, readers.length), ...answeredNotes(records, pack.run.id), ...costs]) io.err(`${line}\n`);
  io.out(`${join(pack.runDir, 'review', 'pack.md')}\n`);
  return 0;
}

/** The text of each page job, with what its reader or helper is told of the pictures. */
function pageTexts(pageWork: readonly PageJob[], readers: readonly Reader[], hasPictureJobs: boolean, shown: PageJobText): Array<readonly [string, string]> {
  return pageWork.map((job) => {
    const reader = readers.find(({ page }) => page === job);
    const lead = reader !== undefined ? readerLead(reader) : hasPictureJobs ? economyLead(job.pack) : undefined;
    return [pageJobFile(job.job), renderPageJob(job, { ...shown, ...(lead === undefined ? {} : { lead }), ...(reader === undefined ? {} : { reviewer: READER_IS }) })];
  });
}

/** What the pack holds, in numbers: the size of the work before the file is opened (D533). */
function packedLine(pack: ReturnType<typeof buildReviewPack>, jobs: number, pageWork: number, readers: number): string {
  const all = pack.routes.length + (pack.unchangedRoutes?.length ?? 0) + pack.leftOutRoutes.length;
  const routes = all > pack.routes.length ? `${pack.routes.length} of ${counted(all, 'route')}` : counted(pack.routes.length, 'route');
  const known = pack.routes.reduce((sum, r) => sum + knownCount(r), 0);
  const parts = [
    ...(pack.routes.length > 0 ? [routes] : []),
    ...(jobs > 0 ? [counted(jobs, 'picture job')] : []),
    ...(pageWork > 0 ? [counted(pageWork, 'page job')] : []),
    ...(readers > 0 ? [counted(readers, 'reader')] : []),
    ...(known > 0 ? [`${known} known ${known === 1 ? 'finding' : 'findings'}`] : []),
    ...(pack.invariants.length > 0 ? [`the invariants of ${counted(pack.invariants.length, 'page')}`] : []),
  ];
  return `packed ${parts.join(', ')}`;
}

