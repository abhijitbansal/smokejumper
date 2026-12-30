/**
 * `report --zip` (D416): one zip of a run, to send. The folder is input (D270): only the files and folders named here go in, no
 * symbolic link is followed, every text file goes through the mask on the way in and loses the folders of this machine, and `report.html` and the copy are drawn again in
 * memory from the redacted `report.json`, not taken from the folder. Nothing in the run folder is changed. Everything else is named
 * as left out, but for the places of the texts, which serve this machine alone.
 */
import { randomUUID } from 'node:crypto';
import { link, lstat, open, readdir, realpath, rename, unlink } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { redactDeep, type Report } from '@smokejumper/core';
import { findGitRoot } from '@smokejumper/spec';
import { renderHtml } from '../report-page';
import { listenForInterrupt } from '../auth/interrupt';
import type { Io } from '../io';
import { screensLine, wasSignedIn } from '../screens-note';
import { compactJsonText, firstLine, plainLine } from '../text';
import { writeZip, type ZipEntry } from '../zip';
import { withoutMachinePaths, type MachinePlaces } from './machine-paths';
import { maskedText, MAX_MASKED_BYTES } from './masked-file';
import { buildReportExtras, loadExtrasSources } from './report-extras';
import { loadProjectConfig } from '../project-config';
import { openRunFileAt, readReport, readRunBytesAt, reportFromValue, runFileInfo, RunFileTooLarge, shareCopies, streamOpened } from './run-files';
import type { RunLookup } from './run-ref';
import { withShareCopies } from './share-copy';
import type { GlobalOptions } from './shared';

export interface ZipOptions extends GlobalOptions {
  zip: string | true;
  force?: boolean;
  withTraces?: boolean;
  json?: boolean;
  /** stops the zip before the next file, as a Ctrl-C does; without it the command listens for the signals itself */
  signal?: AbortSignal;
}

export interface ZipLimits {
  maxFiles: number;
  maxBytes: number;
}

/** A zip without zip64 holds 65,535 files and 4 GB; these leave room below both. */
const LIMITS: ZipLimits = { maxFiles: 60_000, maxBytes: 2_000_000_000 };

/** The files of the run folder that are not drawn again; `report.html`, `report.json` and the copies are (see `runReportZip`). */
const TOP_FILES: ReadonlySet<string> = new Set(['summary.md', 'junit.xml', 'spec-proposals.json']);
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
/** A picture or a trace goes in as it is: it is not text, and there is nothing in it for the mask to read. */
const BINARY = /\.(?:png|jpe?g|webp|zip)$/i;
/** A name that no tool reads as a folder, a drive or a control sequence, that Windows can write, and that does not read backwards. */
const PLAIN_NAME = /^[^\\/:*?"<>|\p{Cc}\p{Cf}]+$/u;
/** The device names of Windows: a file called so, with any extension, cannot be unpacked there. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;
const RUN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/;

const TRACE_WARNING =
  'warning: a browser trace holds the sign-in of the test session (cookies and authorization headers). Whoever gets this zip can use that session. Send it only to someone who may use that account.\n';

type FoundRun = Extract<RunLookup, { ok: true }>;

interface Found {
  rel: string;
  size: number;
  mtime: Date;
  /** a file that goes through the mask, and is read whole */
  text: boolean;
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

/** Whether a file of this name can be unpacked on every system and reads as it is written. */
export function isPlainName(name: string): boolean {
  return PLAIN_NAME.test(name) && !/[. ]$/.test(name) && !WINDOWS_DEVICE.test(name.split('.')[0] as string);
}

async function take(runDir: string, rel: string, contents: Contents): Promise<void> {
  // a text file is read whole to be masked, and the mask searches only so much: a larger one is left out, by name, not cut
  const text = !BINARY.test(rel);
  try {
    contents.files.push({ rel, text, ...(await runFileInfo(runDir, rel, text ? MAX_MASKED_BYTES : LIMITS.maxBytes)) });
  } catch (e) {
    if (e instanceof RunFileTooLarge && !text) throw new Error(`${rel} alone is larger than a zip here takes (${sizeText(LIMITS.maxBytes)})`);
    contents.leftOut.push(rel);
  }
}

async function takeFolder(runDir: string, folder: string, allowed: RegExp, contents: Contents): Promise<void> {
  for (const entry of await readdir(join(runDir, folder), { withFileTypes: true })) {
    const rel = `${folder}/${entry.name}`;
    if (entry.isFile() && isPlainName(entry.name) && allowed.test(entry.name)) await take(runDir, rel, contents);
    // the places of the texts serve `review --ingest` on this machine alone, so nobody misses them
    else if (!(folder === 'snapshots' && entry.name.endsWith('.places.json'))) contents.leftOut.push(`${folder}/${nameOf(entry)}`);
  }
}

/** The files of the run that go into a zip from the folder, and what stays out. `drawn` are the names that are made in memory instead. */
async function zipContents(runDir: string, drawn: ReadonlySet<string>, withTraces: boolean): Promise<Contents> {
  const folders: Readonly<Record<string, RegExp>> = withTraces ? { ...FOLDERS, ...TRACES } : FOLDERS;
  const contents: Contents = { files: [], leftOut: [] };
  for (const entry of await readdir(runDir, { withFileTypes: true })) {
    const allowed = Object.hasOwn(folders, entry.name) ? folders[entry.name] : undefined;
    if (drawn.has(entry.name)) continue;
    if (entry.isDirectory() && allowed !== undefined) await takeFolder(runDir, entry.name, allowed, contents);
    else if (entry.isFile() && TOP_FILES.has(entry.name)) await take(runDir, entry.name, contents);
    else contents.leftOut.push(nameOf(entry));
  }
  contents.leftOut.sort();
  return contents;
}

/** Whether a trace is in the zip: only `--with-traces` lists them, and a run may have none. */
const packsTraces = (contents: Contents): boolean => contents.files.some((file) => file.rel.startsWith('traces/'));

function readme(contents: Contents, copy: string | undefined): Buffer {
  const lines = [
    'Open report.html first: it is the whole report, with the pictures in screenshots/.',
    copy === undefined ? 'This run has no single file to send: send the zip.' : `To send one file and not the zip, send ${copy}: the pictures and logs are inside it.`,
    'report.json is the same result for a program, summary.md the short text.',
    'The pictures and logs show the screens of the app and what its pages said.',
    packsTraces(contents)
      ? 'traces/ holds the sign-in of the test session: keep this zip private. Model logs are not in it.'
      : 'Browser traces and model logs are not in this zip.',
  ];
  return Buffer.from(lines.map((line) => `${line}\r\n`).join(''));
}

/** The name of the folder inside the zip and of the default file: the run id, or the name of the run folder. */
const runName = (report: Report, runDir: string): string => [report.run.id, basename(runDir)].find((name) => RUN_NAME.test(name)) ?? 'run';

/** One file of the folder as an entry: a picture or a trace streamed as it is, a text read at its turn, masked and without the folders of this machine. */
function entryOf(runDir: string, folder: string, file: Found, places: MachinePlaces): ZipEntry {
  const text = async (): Promise<Buffer> => Buffer.from(withoutMachinePaths(maskedText(file.rel, (await readRunBytesAt(runDir, file.rel, file.size)).toString('utf8')), places));
  const open = async (): Promise<Readable> => (file.text ? Readable.from([await text()]) : streamOpened(await openRunFileAt(runDir, file.rel, file.size)));
  return { name: `${folder}/${file.rel}`, mtime: file.mtime, from: { open } };
}

const memoryEntry = (folder: string, name: string, text: string): ZipEntry => ({ name: `${folder}/${name}`, mtime: new Date(), from: { content: Buffer.from(text) } });

/** The zip is there already (and not written over, for want of `--force`). */
class ZipExists extends Error {}

/** Moves `temp` to `file` and never writes over what is there: a hard link that fails when the name is taken, else a rename after a look. */
async function moveInto(temp: string, file: string): Promise<void> {
  try {
    await link(temp, file);
    return;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') throw new ZipExists();
    // a file system with no hard links: the look and the rename are two steps, which is the best it can do
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(code ?? '')) throw e;
  }
  if (await lstat(file).then(() => true, () => false)) throw new ZipExists();
  await rename(temp, file);
}

/**
 * The zip at `file`, made under a temporary name in the same folder and moved into place at the end, so the name never holds half a
 * zip. Without `force` the move does not write over anything (a link at the name included); with it a rename replaces the name itself.
 */
async function save(file: string, entries: readonly ZipEntry[], force: boolean, signal: AbortSignal): Promise<number> {
  const temp = join(dirname(file), `.smokejumper-zip-${randomUUID()}.tmp`);
  const handle = await open(temp, 'wx');
  try {
    const bytes = await writeZip(handle, entries, signal);
    await handle.close();
    if (force) await rename(temp, file);
    else await moveInto(temp, file);
    return bytes;
  } catch (e) {
    await handle.close().catch(() => undefined);
    throw e;
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

function printResult(io: Io, options: ZipOptions, result: { file: string; bytes: number; files: number; leftOut: string[] }): void {
  if (options.json) return io.out(`${compactJsonText(result)}\n`);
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

/** `value` without what names another run of the folder (its id holds a time and a user name); the rest is kept as it is. */
function withoutOtherRuns<T>(value: T): T {
  const stats = (value as { analysisStats?: Record<string, unknown> }).analysisStats;
  if (stats === undefined) return value;
  const { comparedWith: _named, compareNote: _why, ...own } = stats;
  return { ...value, analysisStats: own };
}

/** Every text in `value`, a key too, without the folders of this machine, before a page writes one with its `&` as `&amp;`. */
function withoutPlaces(value: unknown, places: MachinePlaces): unknown {
  if (typeof value === 'string') return withoutMachinePaths(value, places);
  if (Array.isArray(value)) return value.map((one) => withoutPlaces(one, places));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [withoutMachinePaths(key, places), withoutPlaces(one, places)]));
}

/** Every page address that the report names, by the keys that hold one. */
function routesIn(value: unknown, key = ''): string[] {
  if (typeof value === 'string') return ['route', 'routes', 'newRoutes', 'alsoOn'].includes(key) ? [value] : [];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([name, one]) => routesIn(one, Array.isArray(value) ? key : name));
}

interface OwnReport {
  report: Report;
  json: string;
  /** what is taken out of every file: a project folder that a page of the app begins with cannot be told from it, and stays */
  places: MachinePlaces;
  keptAsPages: string[];
}

/** The report of the folder, redacted and without the names of other runs and the folders of this machine, and its text; or why `report` would not read it. */
async function redactedReportOf(runDir: string, all: MachinePlaces): Promise<OwnReport | string> {
  const read = await readReport(runDir);
  if ('error' in read) return read.error;
  const routes = routesIn(read.raw);
  const beginsAPage = (folder: string): boolean => routes.some((route) => route === folder || route.startsWith(`${folder}/`));
  const places = { ...all, projects: all.projects?.filter((folder) => !beginsAPage(folder)) };
  const parsed = reportFromValue(withoutPlaces(redactDeep(read.raw), places), join(runDir, 'report.json'));
  if ('error' in parsed) return parsed.error;
  const keptAsPages = [...new Set(all.projects?.filter(beginsAPage))];
  return { report: withoutOtherRuns(parsed.report), json: `${JSON.stringify(withoutOtherRuns(parsed.raw), null, 2)}\n`, places, keptAsPages };
}

/** What the zip holds and has to say, once the report is read. */
async function zipPlan(io: Io, found: FoundRun, options: ZipOptions, own: { report: Report; json: string }, places: MachinePlaces) {
  const { report, json } = own;
  const runDir = found.dir;
  // the pages are drawn from the redacted report; the folder's own pages are never read. With no `place`, so with no Compare and no
  // "previous run" facts: the findings and routes of the other runs of the folder are not the receiver's to see
  // a run folder from outside this project's runs (it has no place in them) is not described by the specs and settings here
  const sources = found.ref === null ? {} : await loadExtrasSources(io, options);
  // the page also holds files of the run folder: page texts, request logs, the setup; the copy packs more of them
  const clean = (text: string): string => withoutMachinePaths(text, places);
  const page = clean(renderHtml(report, await buildReportExtras(runDir, report, sources)));
  const drawn = await withShareCopies(runDir, report.run.id, [['report.html', page], ['report.json', json]], (text) => io.err(`warning: ${text}\n`), clean);
  const contents = await zipContents(runDir, new Set(drawn.map(([name]) => name).concat(['report.html', 'report.json'])), options.withTraces === true);
  const memory = drawn.map(([name, text]) => ({ name, text, size: Buffer.byteLength(text) }));
  return { contents, memory, refusal: zipRefusal([...contents.files, ...memory], LIMITS) };
}

/**
 * The project's folder, the one the command stands in, the repository around the project (a monorepo has more beside it) and
 * the same two of the project that the run lies in, which may be another: a warning or an error text may hold their full paths.
 */
async function projectFolders(io: Io, options: ZipOptions, runDir: string): Promise<string[]> {
  const here = resolve(io.cwd, options.cwd ?? '.');
  let root = here;
  try {
    root = (await loadProjectConfig(io, { ...options, quiet: true })).config?.root ?? here;
  } catch {
    // a config that does not load names no folder; the one the command stands in is still taken out
  }
  // the project's first, so that a folder below it is named from it
  const around = (folder: string): Promise<string | null> => findGitRoot(folder).then((found) => found.root, () => null);
  const ofRun = /^(.+)[\\/]\.smokejumper[\\/]runs[\\/]/.exec(resolve(runDir))?.[1];
  const folders = [root, here, await around(root), ofRun, ofRun === undefined ? null : await around(ofRun)].filter((folder) => typeof folder === 'string');
  return [...folders, ...(await Promise.all(folders.map((folder) => realpath(folder).catch(() => folder))))];
}

/** Writes the zip of the run in `found` and prints where it is. */
export async function runReportZip(found: FoundRun, options: ZipOptions, io: Io): Promise<number> {
  const runDir = found.dir;
  const places = { runDirs: [resolve(runDir), await realpath(runDir)], home: homedir(), projects: await projectFolders(io, options, runDir) };
  const own = await redactedReportOf(runDir, places);
  if (typeof own === 'string') return refused(io, own);
  const name = runName(own.report, runDir);
  const file = resolve(io.cwd, options.cwd ?? '.', options.zip === true ? `smokejumper-${name}.zip` : options.zip);
  const plan = await zipPlan(io, found, options, own, own.places);
  if (plan.refusal !== null) return refused(io, `${plan.refusal}. Nothing was written.`);
  const [copy] = await shareCopies(runDir, own.report.run.id);
  const folder = `smokejumper-${name}`;
  const note: ZipEntry = { name: `${folder}/README.txt`, mtime: new Date(), from: { content: readme(plan.contents, copy) } };
  const entries = [...plan.memory.map((m) => memoryEntry(folder, m.name, m.text)), ...plan.contents.files.map((f) => entryOf(runDir, folder, f, own.places)), note].sort((a, b) => (a.name < b.name ? -1 : 1));
  if (packsTraces(plan.contents)) io.err(TRACE_WARNING);
  if (own.keptAsPages.length > 0) io.err(`warning: left as it is written, since a page of your app has the same address: ${own.keptAsPages.map(plainLine).join(', ')}\n`);
  const interrupt = options.signal === undefined ? listenForInterrupt() : undefined;
  const signal = options.signal ?? (interrupt as ReturnType<typeof listenForInterrupt>).signal;
  let bytes: number;
  try {
    bytes = await save(file, entries, options.force === true, signal);
  } catch (e) {
    if (signal.aborted) return refused(io, 'stopped by a signal; no zip was written');
    if (e instanceof ZipExists) return refused(io, `${plainLine(file)} is there already; add --force to write over it, or name another file: --zip <file>`);
    return refused(io, `the zip could not be written: ${plainLine(firstLine((e as Error).message))}`);
  } finally {
    interrupt?.release();
  }
  printResult(io, options, { file, bytes, files: entries.length, leftOut: plan.contents.leftOut });
  io.err(`${screensLine('zip', wasSignedIn(own.report))}\n`);
  return 0;
}
