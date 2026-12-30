/**
 * The answers of picture jobs that a later run may use again, on disk: one JSON file per job in a folder of the runs
 * directory, so it is ignored by git wherever the runs are and goes when they go. The folder is input like a run folder:
 * nothing is read, written or deleted through a link, and an entry counts only when it has the shape the ingest writes.
 */
import { lstat, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { reviewAnswerSchema } from '@smokejumper/core';
import { z } from 'zod';
import { firstLine } from '../text';
import { checkNamedPath } from './review-paths';
import { readRunBytes, writeRunFiles } from './run-files';

/** Its name starts with a dot, so no run name can be it. */
export const STORE_DIR = '.review-answers';
/** Of the shape of an entry and of what goes into its key: another number makes every stored answer unknown. */
export const STORE_FORMAT = 1;

const DAY_MS = 86_400_000;
/** A page that did not change for a quarter is worth a fresh look, and words of a page are not kept for longer than that. */
const MAX_AGE_MS = 90 * DAY_MS;
/** About 2000 answers of 10 KB: far more than the jobs of one site, and less than the pictures of one run. */
const MAX_STORE_BYTES = 20 * 1024 * 1024;
/** One entry: some answers with every finding an answer may hold. */
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
/** One reading per model; more models than anybody compares. */
const MAX_READINGS = 5;

const KEY = /^[0-9a-f]{64}$/;
/** What this module writes, the temporary file of a write that was cut off included. */
const OWN_FILE = /^(?:[0-9a-f]{64}\.json|\.[0-9a-f]{64}\.json\.[0-9a-f-]{36}\.tmp)$/;
/** A picture or a page text as a run names it: no other path can be in an entry. */
const isJobFile = (file: string): boolean => (['screenshot', 'snapshot'] as const).some((kind) => 'path' in (checkNamedPath(file, kind) ?? {}));

export const keySchema = z.string().regex(KEY);
export const jobFilesSchema = z.array(z.string().refine(isJobFile)).min(1).max(200);
/** What of an answer belongs to its job alone. The rest names other files or says something about the run. */
export const jobAnswerSchema = reviewAnswerSchema.pick({ reviewer: true, answers: true, instructions: true, findings: true }).strict();

const readingSchema = z.object({
  /** the run it was read in, `<id>` or `<name>/<id>` */
  run: z.string().min(1).max(200),
  readAt: z.iso.datetime(),
  /** the files the job named in that run, in the order it named them */
  files: jobFilesSchema,
  /** a hash of the bytes of those files, as the ingest found them; absent in an entry of 0.8.0 */
  shown: keySchema.optional(),
  answer: jobAnswerSchema,
}).strict();
const entrySchema = z.object({ version: z.literal(STORE_FORMAT), key: keySchema, readings: z.array(readingSchema).min(1).max(MAX_READINGS) }).strict();

/** One answer to a job; its model is `answer.reviewer.model`. */
export type Reading = z.infer<typeof readingSchema>;

const nameOf = (model: string | undefined): string => (model ?? '').trim().toLowerCase();
export const isModel = (reading: Reading, model: string | undefined): boolean => nameOf(reading.answer.reviewer.model) === nameOf(model);

const fileOf = (key: string): string => `${STORE_DIR}/${key}.json`;
const isInTime = (reading: Reading, now: number): boolean => now - Date.parse(reading.readAt) <= MAX_AGE_MS;

/** The readings of a job that are not too old, the newest first; none when there is no entry, or why it is not used. */
export async function readReadings(runsDir: string, key: string, now: number): Promise<{ readings: Reading[] } | { broken: string }> {
  try {
    const entry = entrySchema.safeParse(JSON.parse((await readRunBytes(runsDir, fileOf(key), MAX_ENTRY_BYTES)).toString('utf8')));
    if (!entry.success) return { broken: 'it is not in the shape the ingest writes' };
    if (entry.data.key !== key) return { broken: 'it is of another job' };
    return { readings: entry.data.readings.filter((reading) => isInTime(reading, now)).sort((a, b) => Date.parse(b.readAt) - Date.parse(a.readAt)) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { readings: [] };
    // the message of the parser quotes the file
    return { broken: e instanceof SyntaxError ? 'it is not valid JSON' : firstLine((e as Error).message) };
  }
}

/** Puts a reading into the entry of its job, in place of the one of the same model for the same pictures: one with other pictures came from a pack that named a key which is not its own. Gives back why it could not. */
export async function keepReading(runsDir: string, key: string, reading: Reading, now: number): Promise<string | undefined> {
  const before = await readReadings(runsDir, key, now);
  const others = 'broken' in before ? [] : before.readings.filter((other) => !isModel(other, reading.answer.reviewer.model) || (other.shown !== undefined && other.shown !== reading.shown));
  const readings = [reading, ...others].slice(0, MAX_READINGS);
  const text = (): string => `${JSON.stringify({ version: STORE_FORMAT, key, readings }, null, 2)}\n`;
  while (readings.length > 1 && Buffer.byteLength(text()) > MAX_ENTRY_BYTES) readings.pop();
  if (Buffer.byteLength(text()) > MAX_ENTRY_BYTES) return 'it is larger than 4 MB';
  const written = await writeRunFiles(runsDir, STORE_DIR, [[`${key}.json`, text()]]);
  return written.ok ? undefined : written.message;
}

/** Deletes the entries that are too old and, past the size of the store, the oldest ones. Only files this module wrote. */
export async function cleanStore(runsDir: string, now: number): Promise<void> {
  const dir = join(runsDir, STORE_DIR);
  // `lstat`: a link in the place of the folder is no folder
  if ((await lstat(dir).catch(() => null))?.isDirectory() !== true) return;
  const own = (await readdir(dir)).filter((name) => OWN_FILE.test(name));
  const found = await Promise.all(own.map(async (name) => ({ path: join(dir, name), info: await lstat(join(dir, name)).catch(() => null) })));
  const files = found.flatMap(({ path, info }) => (info?.isFile() === true ? [{ path, size: info.size, at: info.mtimeMs }] : []));
  let total = 0;
  for (const { path, size, at } of files.sort((a, b) => b.at - a.at)) {
    total += size;
    if (now - at <= MAX_AGE_MS && total <= MAX_STORE_BYTES) continue;
    await unlink(path).catch((e: NodeJS.ErrnoException) => {
      // another process of the tool may have deleted it already
      if (e.code !== 'ENOENT') throw e;
    });
  }
}
