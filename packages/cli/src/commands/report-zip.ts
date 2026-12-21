/**
 * `report --zip` (D416): one zip of a run, to send. The folder is input: only the files and folders named here go in, and no
 * symbolic link is followed. Everything else is named as left out.
 */
import { open, readdir, rename, unlink } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { redactText } from '@smokejumper/core';
import type { Io } from '../io';
import { firstLine, plainLine } from '../text';
import { writeZip, type ZipEntry } from '../zip';
import { MAX_RUN_FILE_BYTES, readReport, runFileInfo, RunFileTooLarge, shareCopies } from './run-files';

export interface ZipOptions {
  zip: string | true;
  force?: boolean;
  withTraces?: boolean;
  json?: boolean;
  quiet?: boolean;
  cwd?: string;
}

export interface ZipLimits {
  maxFiles: number;
  maxBytes: number;
}

/** A zip without zip64 holds 65,535 files and 4 GB; these leave room below both. */
const LIMITS: ZipLimits = { maxFiles: 60_000, maxBytes: 2_000_000_000 };

const TOP_FILES: ReadonlySet<string> = new Set(['report.html', 'report.json', 'summary.md', 'junit.xml', 'compare.json', 'spec-proposals.json']);
const FOLDERS: Readonly<Record<string, RegExp>> = {
  screenshots: /\.(?:png|jpe?g|webp)$/,
  requests: /\.json$/,
  snapshots: /\.yml$/,
  lighthouse: /\.json$/,
  analysis: /\.(?:md|json)$/,
  review: /\.(?:md|json)$/,
  drafts: /\.(?:md|yaml|yml)$/,
};
const TRACES = { traces: /\.zip$/ };
/** A name that no tool reads as a folder, a drive or a control sequence. */
const PLAIN_NAME = /^[^\\/:\p{Cc}]+$/u;
const RUN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;

const TRACE_WARNING =
  'warning: a browser trace holds the sign-in of the test session (cookies and authorization headers). Whoever gets this zip can use that session. Send it only to someone who may use that account.\n';

interface Found {
  rel: string;
  path: string;
  size: number;
  mtime: Date;
}

interface Contents {
  files: Found[];
  /** paths in the run folder, a folder with `/` at its end */
  leftOut: string[];
}

export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(0)} KB`;
  return bytes < 1_000_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

export function zipRefusal(files: ReadonlyArray<{ size: number }>, limits: ZipLimits): string | null {
  if (files.length > limits.maxFiles) return `the run holds ${files.length} files, and a zip here takes at most ${limits.maxFiles}`;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  return total > limits.maxBytes ? `the run holds ${sizeText(total)}, and a zip here takes at most ${sizeText(limits.maxBytes)}` : null;
}

const nameOf = (entry: Dirent): string => (entry.isDirectory() ? `${entry.name}/` : entry.name);

/** What a model or an agent wrote (draft specs, answer files) is not masked where it is written, so it is masked on the way in. */
const WRITTEN_BY_A_MODEL = /^(?:drafts|analysis|review)\//;

async function take(runDir: string, rel: string, contents: Contents): Promise<void> {
  // a file that is masked is read whole, so it has the limit of such a file and is left out over it
  const masked = WRITTEN_BY_A_MODEL.test(rel);
  try {
    contents.files.push({ rel, ...(await runFileInfo(runDir, rel, masked ? MAX_RUN_FILE_BYTES : LIMITS.maxBytes)) });
  } catch (e) {
    if (e instanceof RunFileTooLarge && !masked) throw new Error(`${rel} alone is larger than a zip here takes (${sizeText(LIMITS.maxBytes)})`);
    contents.leftOut.push(rel);
  }
}

async function takeFolder(runDir: string, folder: string, allowed: RegExp, contents: Contents): Promise<void> {
  for (const entry of await readdir(join(runDir, folder), { withFileTypes: true })) {
    const rel = `${folder}/${entry.name}`;
    if (entry.isFile() && PLAIN_NAME.test(entry.name) && allowed.test(entry.name)) await take(runDir, rel, contents);
    else contents.leftOut.push(`${folder}/${nameOf(entry)}`);
  }
}

/** The files of the run that go into a zip, and what stays out. */
async function zipContents(runDir: string, runId: string, withTraces: boolean): Promise<Contents> {
  const folders: Readonly<Record<string, RegExp>> = withTraces ? { ...FOLDERS, ...TRACES } : FOLDERS;
  const copies = new Set(await shareCopies(runDir, runId));
  const contents: Contents = { files: [], leftOut: [] };
  for (const entry of await readdir(runDir, { withFileTypes: true })) {
    const allowed = Object.hasOwn(folders, entry.name) ? folders[entry.name] : undefined;
    if (entry.isDirectory() && allowed !== undefined) await takeFolder(runDir, entry.name, allowed, contents);
    else if (entry.isFile() && (TOP_FILES.has(entry.name) || copies.has(entry.name))) await take(runDir, entry.name, contents);
    else contents.leftOut.push(nameOf(entry));
  }
  contents.leftOut.sort();
  return contents;
}

function readme(contents: Contents, copy: string | undefined, withTraces: boolean): Buffer {
  const lines = [
    'Open report.html first: it is the whole report, with the pictures in screenshots/.',
    copy === undefined ? 'This run has no single file to send: send the zip.' : `To send one file and not the zip, send ${copy}: the pictures and logs are inside it.`,
    'report.json is the same result for a program, summary.md the short text.',
    'The pictures and logs show the screens of the app and what its pages said.',
    withTraces && contents.files.some((file) => file.rel.startsWith('traces/'))
      ? 'traces/ holds the sign-in of the test session: keep this zip private. Model logs are not in it.'
      : 'Browser traces and model logs are not in this zip.',
  ];
  return Buffer.from(lines.map((line) => `${line}\r\n`).join(''));
}

/** The name of the folder inside the zip and of the default file: the run id, or the name of the run folder. */
async function runName(runDir: string): Promise<string> {
  const read = await readReport(runDir);
  const names = ['error' in read ? undefined : read.report.run.id, basename(runDir)];
  return names.find((name): name is string => name !== undefined && RUN_NAME.test(name)) ?? 'run';
}

/** The zip at `file`: a new file, or with `force` over an old one only when the new one is whole. */
async function save(file: string, entries: readonly ZipEntry[], force: boolean): Promise<number> {
  const target = force ? `${file}.${process.pid}.tmp` : file;
  const handle = await open(target, 'wx');
  try {
    const bytes = await writeZip(handle, entries);
    await handle.close();
    if (force) await rename(target, file);
    return bytes;
  } catch (e) {
    await handle.close().catch(() => undefined);
    await unlink(target).catch(() => undefined);
    throw e;
  }
}

const maskedText = (content: Buffer): Buffer => Buffer.from(redactText(content.toString('utf8')));

function entryOf(folder: string, file: Found): ZipEntry {
  const from = { path: file.path, ...(WRITTEN_BY_A_MODEL.test(file.rel) ? { change: maskedText } : {}) };
  return { name: `${folder}/${file.rel}`, mtime: file.mtime, from };
}

async function entriesOf(runDir: string, name: string, contents: Contents, withTraces: boolean): Promise<ZipEntry[]> {
  const [copy] = await shareCopies(runDir, name);
  const files = contents.files.map((file) => entryOf(`smokejumper-${name}`, file));
  const note: ZipEntry = { name: `smokejumper-${name}/README.txt`, mtime: new Date(), from: { content: readme(contents, copy, withTraces) } };
  return [...files, note].sort((a, b) => (a.name < b.name ? -1 : 1));
}

function printResult(io: Io, options: ZipOptions, result: { file: string; bytes: number; files: number; leftOut: string[] }): void {
  if (options.json) return io.out(`${JSON.stringify(result)}\n`);
  io.out(`zip: ${result.file}\n`);
  if (options.quiet) return;
  io.out(`size: ${sizeText(result.bytes)}, ${result.files} files\n`);
  if (result.leftOut.length === 0) return;
  const shown = result.leftOut.slice(0, 8).map(plainLine);
  const more = result.leftOut.length - shown.length;
  io.out(`not in it: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}\n`);
}

const refused = (io: Io, message: string): number => {
  io.err(`error: ${message}\n`);
  return 2;
};

/** Writes the zip of the run in `runDir` and prints where it is. */
export async function runReportZip(runDir: string, options: ZipOptions, io: Io): Promise<number> {
  const name = await runName(runDir);
  const file = resolve(io.cwd, options.cwd ?? '.', options.zip === true ? `smokejumper-${name}.zip` : options.zip);
  const withTraces = options.withTraces === true;
  const contents = await zipContents(runDir, name, withTraces);
  const tooBig = zipRefusal(contents.files, LIMITS);
  if (tooBig !== null) return refused(io, `${tooBig}. Nothing was written.`);
  const entries = await entriesOf(runDir, name, contents, withTraces);
  if (withTraces) io.err(TRACE_WARNING);
  let bytes: number;
  try {
    bytes = await save(file, entries, options.force === true);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return refused(io, `${plainLine(file)} is there already; add --force to write over it, or name another file: --zip <file>`);
    return refused(io, `the zip could not be written: ${plainLine(firstLine((e as Error).message))}`);
  }
  printResult(io, options, { file, bytes, files: entries.length, leftOut: contents.leftOut });
  return 0;
}
