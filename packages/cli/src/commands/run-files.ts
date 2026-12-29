import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, lstat, mkdir, open, readdir, readFile, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { ReportSchema, userSlug, type Report } from '@smokejumper/core';
import type { Io } from '../io';
import { firstLine, plainLine } from '../text';
import { isInside } from './review-paths';

const SCHEMA_ISSUES_SHOWN = 5;

// C0 controls (newline and ESC included) and DEL: a run directory that holds one breaks the commands a pack prints
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

export const usageError = (io: Io, message: string): number => {
  io.err(`error: ${message}\n`);
  return 2;
};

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

/** The largest file of a run folder that `readRunFile` reads (the limit `analyze` puts on a request log). */
export const MAX_RUN_FILE_BYTES = 20 * 1024 * 1024;

/**
 * The text of the file `rel` of the run `runDir`, which may be a downloaded artifact or a hand edit (D270): refused, with an
 * error that says why, when the file is a symbolic link or not a regular file, is over `MAX_RUN_FILE_BYTES`, or has a real
 * path outside the real path of `runDir` (a link in a folder above it). A missing file throws the `ENOENT` of `lstat`, so
 * a caller can tell "missing" from "refused". Never reads through a link, so what a link points at is not copied into an output.
 */
export async function readRunFile(runDir: string, rel: string): Promise<string> {
  if (rel.split(/[\\/]/).includes('..')) throw new Error('it is not inside the run folder');
  const file = join(runDir, rel);
  const info = await lstat(file);
  if (info.isSymbolicLink()) throw new Error('it is a symbolic link; smokejumper does not read through links in a run folder');
  if (!info.isFile()) throw new Error('it is not a regular file');
  if (info.size > MAX_RUN_FILE_BYTES) throw new Error('it is larger than 20 MB');
  const real = await realpath(file);
  if (!isInside(await realpath(runDir), real)) throw new Error('it is not inside the run folder');
  return readFile(real, 'utf8');
}

/** The real path, size and date of the file `rel` of the run, refused as `openRunFile` says; a missing file throws `ENOENT`. Nothing is opened. */
export async function runFileInfo(
  runDir: string,
  rel: string,
  maxBytes = MAX_RUN_FILE_BYTES,
): Promise<{ path: string; size: number; mtime: Date; dev: number; ino: number }> {
  if (rel.split(/[\\/]/).includes('..')) throw new Error('it is not inside the run folder');
  const file = join(runDir, rel);
  const info = await lstat(file);
  if (info.isSymbolicLink()) throw new Error('it is a symbolic link; smokejumper does not read through links in a run folder');
  if (!info.isFile()) throw new Error('it is not a regular file');
  if (info.size > maxBytes) throw new RunFileTooLarge(maxBytes);
  const real = await realpath(file);
  if (real !== join(await realpath(runDir), rel)) throw new Error('it is reached through a link, or it is not inside the run folder');
  return { path: real, size: info.size, mtime: info.mtime, dev: info.dev, ino: info.ino };
}

export class RunFileTooLarge extends Error {
  constructor(limit = MAX_RUN_FILE_BYTES) {
    super(`it is larger than ${Math.round(limit / (1024 * 1024))} MB`);
  }
}

/** A file that was longer when it was read than when it was checked: another process is writing it. */
export class RunFileChanged extends Error {
  /** `name` is the path of the file in the run, so the message says which file it was. */
  constructor(name = 'it') {
    super(`${name} changed while it was read`);
  }
}

/** A file of the run, open and checked: its size is the one it was checked at, and no read goes past it. */
export interface OpenRunFile {
  handle: FileHandle;
  /** the path in the run folder, for a message */
  rel: string;
  /** the real path, for a message */
  path: string;
  size: number;
  mtime: Date;
}

/**
 * Opens the file `rel` of the run for a read that goes into something sent on (the copy, a zip, a page served by `--live`). The path is
 * checked (no link anywhere on it, a regular file, within `maxBytes`, inside the run), then the file is opened without following a link
 * and without blocking, and the open handle is checked again: a file swapped in between is the one refused, not the one read.
 * The caller closes the handle (`readOpened` and `streamOpened` do).
 */
export async function openRunFile(runDir: string, rel: string, maxBytes = MAX_RUN_FILE_BYTES): Promise<OpenRunFile> {
  const info = await runFileInfo(runDir, rel, maxBytes);
  const handle = await open(info.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile()) throw new Error('it is not a regular file');
    if (opened.size > maxBytes) throw new RunFileTooLarge(maxBytes);
    if (info.ino !== 0 && (opened.ino !== info.ino || opened.dev !== info.dev)) throw new RunFileChanged(rel);
    return { handle, rel, path: info.path, size: opened.size, mtime: info.mtime };
  } catch (e) {
    await handle.close().catch(() => undefined);
    throw e;
  }
}

/** The whole content of an open file, which is then closed. Over its checked size is `RunFileChanged`. */
export async function readOpened(file: OpenRunFile): Promise<Buffer> {
  try {
    const bytes = Buffer.alloc(file.size + 1);
    let have = 0;
    while (have < bytes.length) {
      const { bytesRead } = await file.handle.read(bytes, have, bytes.length - have, have);
      if (bytesRead === 0) break;
      have += bytesRead;
    }
    if (have > file.size) throw new RunFileChanged(file.rel);
    return bytes.subarray(0, have);
  } finally {
    await file.handle.close().catch(() => undefined);
  }
}

const STREAM_CHUNK_BYTES = 64 * 1024;

async function* chunksOf(file: OpenRunFile): AsyncGenerator<Buffer> {
  try {
    const chunk = Buffer.alloc(STREAM_CHUNK_BYTES);
    let total = 0;
    for (;;) {
      const { bytesRead } = await file.handle.read(chunk, 0, chunk.length, total);
      if (bytesRead === 0) return;
      total += bytesRead;
      if (total > file.size) throw new RunFileChanged(file.rel);
      yield Buffer.from(chunk.subarray(0, bytesRead));
    }
  } finally {
    await file.handle.close().catch(() => undefined);
  }
}

/** The content of an open file as a stream, which closes it at the end or on an error. Over its checked size is `RunFileChanged`. */
export const streamOpened = (file: OpenRunFile): Readable => Readable.from(chunksOf(file));

/**
 * `readRunFile` for bytes, for a file that goes whole into something that is sent (the copy, a zip, `--live`). The same refusals,
 * and more: no symbolic link anywhere below the run folder, the file opened without following a link and checked on the handle.
 */
export async function readRunBytes(runDir: string, rel: string, maxBytes = MAX_RUN_FILE_BYTES): Promise<Buffer> {
  return readOpened(await openRunFile(runDir, rel, maxBytes));
}

/** `openRunFile` for a file that was listed at `size` bytes: one that is larger now is `RunFileChanged` with its name, not "larger than 0 MB". */
export async function openRunFileAt(runDir: string, rel: string, size: number): Promise<OpenRunFile> {
  try {
    return await openRunFile(runDir, rel, size);
  } catch (e) {
    throw e instanceof RunFileTooLarge ? new RunFileChanged(rel) : e;
  }
}

/** `readRunBytes` for a file that was listed at `size` bytes (`openRunFileAt`). */
export async function readRunBytesAt(runDir: string, rel: string, size: number): Promise<Buffer> {
  return readOpened(await openRunFileAt(runDir, rel, size));
}

export async function readReport(dir: string): Promise<{ report: Report; raw: Record<string, unknown> } | { error: string }> {
  const file = join(dir, 'report.json');
  let text: string;
  try {
    text = await readRunFile(dir, 'report.json');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { error: `no report.json in ${dir}` };
    return { error: `cannot read ${plainLine(file)}: ${plainLine(firstLine((e as Error).message))}` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { error: `${plainLine(file)} ${notJson(text, e)}` };
  }
  return reportFromValue(raw, file);
}

/** The report of a parsed `report.json` (`file` names it in the error), or why it does not match the report schema. */
export function reportFromValue(raw: unknown, file: string): { report: Report; raw: Record<string, unknown> } | { error: string } {
  const parsed = ReportSchema.safeParse(raw);
  if (parsed.success) return { report: parsed.data, raw: raw as Record<string, unknown> };
  const issues = parsed.error.issues.slice(0, SCHEMA_ISSUES_SHOWN).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  const more = parsed.error.issues.length - issues.length;
  // a key of the report is in the path and the file is a downloaded one: both reach a terminal, so the line is plain (S4)
  return { error: plainLine(`${file} does not match the report schema: ${issues.join('; ')}${more > 0 ? `; and ${more} more` : ''}`) };
}

/**
 * Writes every text to a temporary file in `dir`, then renames each over its file, so a failed write (a full disk)
 * never leaves a half-written `report.json`; a temporary file that is left over is removed. The renames are one after
 * the other: a failure at the second leaves the first replaced, and the same `--ingest` again repairs it.
 */
export async function replaceFiles(dir: string, files: ReadonlyArray<readonly [name: string, text: string]>): Promise<void> {
  const temps = files.map(([name]) => join(dir, `.${name}.${randomUUID()}.tmp`));
  try {
    // `wx`: a temporary file is always new; an entry already at that name (a link included) is an error, not written through
    await Promise.all(files.map(([, text], i) => writeFile(temps[i] as string, text, { flag: 'wx' })));
    for (const [i, [name]] of files.entries()) await rename(temps[i] as string, join(dir, name));
  } finally {
    await Promise.all(temps.map((temp) => rm(temp, { force: true })));
  }
}

/** The stderr line for each answer file `writeRunFiles` removed. */
export const removedAnswerWarning = (path: string): string =>
  `warning: ${plainLine(path)} was a symbolic link, a pipe or a hard link, not a plain file of this run; it was removed, so an answer written there stays in the run folder\n`;

/** `removed`: the paths of the answer files (`writeRunFiles`' last argument) that were not plain files and were taken away. */
export type RunFilesWrite = { ok: true; removed: string[] } | { ok: false; message: string };

/** The folder `subdir` of a run, made when it is missing, or why it cannot be written to: a link, not a folder, or a real path outside the run. */
async function runSubdir(runDir: string, realRun: string, subdir: string): Promise<{ ok: true; dir: string } | { ok: false; message: string }> {
  if (subdir === '') return { ok: true, dir: realRun };
  const target = join(runDir, subdir);
  try {
    await mkdir(target);
  } catch (e) {
    // an existing entry (a folder, a file or a link) is checked below; any other failure is a real one
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  const info = await lstat(target);
  if (info.isSymbolicLink()) return { ok: false, message: `${plainLine(target)} is a symbolic link; smokejumper does not write through links in a run folder` };
  if (!info.isDirectory()) return { ok: false, message: `${plainLine(target)} is not a folder; smokejumper cannot write its files there` };
  // A second guard: `subdir` is one name that `lstat` just showed to be a real folder, so its real path is under the real path of
  // the run and this cannot fail today (no test reaches it). It keeps the rule if `subdir` ever has several names.
  const real = await realpath(target);
  if (!isInside(realRun, real)) {
    return { ok: false, message: `${plainLine(target)} is outside the run folder ${plainLine(runDir)}; smokejumper does not write there` };
  }
  return { ok: true, dir: real };
}

/** A name of `files` that is a folder: a rename over it fails half way, so it is refused before anything is written. */
export async function folderAmong(dir: string, names: readonly string[]): Promise<string | null> {
  for (const name of names) {
    const info = await lstat(join(dir, name)).catch(() => null);
    if (info?.isDirectory() === true) return name;
  }
  return null;
}

/**
 * Writes `files` into the folder `subdir` of the run `runDir` (`''` for the run folder itself) without following a symbolic
 * link (D270): the run folder may be a downloaded artifact or a hand edit. `subdir` is made when it is missing; it is refused
 * when it is a link, is not a folder, or has a real path outside the real path of `runDir`, and a file name that is a folder is
 * refused too; then nothing is written. Each file is written to a temporary file and renamed over its name (`replaceFiles`),
 * so a file that is a link is replaced by a regular file and what it pointed at is not written. A `runDir` that is itself a
 * link is followed: the user named it, and every check is against its real path.
 *
 * `answerFiles` are names in the folder that smokejumper does not write but tells an agent to write (`answer.json`, D272). An
 * entry there that is a symbolic link, a pipe or another special file, or a regular file with a second hard link, is removed
 * (removing it touches nothing outside the run), so the agent's `writeFile` makes a new file of the run and never follows a
 * planted link out of it; a plain file stays (it may be the agent's earlier answer) and a folder is refused like a file name
 * that is a folder.
 */
export async function writeRunFiles(
  runDir: string,
  subdir: string,
  files: ReadonlyArray<readonly [name: string, text: string]>,
  answerFiles: readonly string[] = [],
): Promise<RunFilesWrite> {
  const target = await runSubdir(runDir, await realpath(runDir), subdir);
  if (!target.ok) return target;
  const folder = await folderAmong(target.dir, [...files.map(([name]) => name), ...answerFiles]);
  if (folder !== null) return { ok: false, message: `${plainLine(join(runDir, subdir, folder))} is a folder; smokejumper cannot replace it with a file` };
  await replaceFiles(target.dir, files);
  const removed: string[] = [];
  for (const name of answerFiles) {
    const info = await lstat(join(target.dir, name)).catch(() => null);
    if (info === null || (info.isFile() && info.nlink === 1)) continue;
    await unlink(join(target.dir, name));
    removed.push(join(runDir, subdir, name));
  }
  return { ok: true, removed };
}

/** The longest name part of the name of a shareable copy (in 0.3, a computer name: the longest label a DNS host name may have). */
const SHARE_USER_MAX = 63;
const SHARE_SLUG = /^[a-z0-9-]{1,63}$/;

/** The user part of a run id that has one: `20261219-221500-<user>-a1b2` (D409). */
const RUN_ID_USER = /^\d{8}-\d{6}-(.+)-[0-9a-f]{4}$/;

/**
 * `smokejumper-<run id>.html` when the run id holds the user name already (the id has it cut shorter), so the name says it
 * once (D416); else `smokejumper-<userSlug(user, 63)>-<run id>.html`, or `smokejumper-<run id>.html` when `user` is null or
 * has no slug. The run id is in the name as it is (D339).
 */
export function shareName(runId: string, user: string | null): string {
  const slug = user === null ? null : userSlug(user, SHARE_USER_MAX);
  const inId = RUN_ID_USER.exec(runId)?.[1];
  const said = slug === null || (inId !== undefined && slug.startsWith(inId));
  return `smokejumper-${said ? '' : `${slug}-`}${runId}.html`;
}

/**
 * The shareable copies a run folder holds: regular files (never a link) named `smokejumper-<run id>.html` or
 * `smokejumper-<1 to 63 of [a-z0-9-]>-<run id>.html`, by name. What the folder holds decides, never who runs the command or where:
 * a review attached by another user or on another computer leaves no stale copy and no second one. A folder that is not there holds none.
 */
export async function shareCopies(runDir: string, runId: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(runDir, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const plain = `smokejumper-${runId}.html`;
  const tail = `-${runId}.html`;
  return entries
    .filter((entry) => {
      if (!entry.isFile()) return false;
      if (entry.name === plain) return true;
      if (!entry.name.startsWith('smokejumper-') || !entry.name.endsWith(tail)) return false;
      return SHARE_SLUG.test(entry.name.slice('smokejumper-'.length, entry.name.length - tail.length));
    })
    .map((entry) => entry.name)
    .sort();
}

/**
 * The message `review` prints for a run directory that holds a control character, or null. A pack names the path in a shell
 * block and in lines of its Markdown: a newline would break them.
 */
export function runDirProblem(dir: string): string | null {
  return CONTROL_CHARACTER.test(dir)
    ? `the run directory ${plainLine(dir)} holds a control character (a newline, a tab or similar); rename it, or change runsDir or --cwd to a path that has none`
    : null;
}
