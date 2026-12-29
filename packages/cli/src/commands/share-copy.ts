/**
 * The files of the copy to send (D416): which of the files a page links to go into it, read from the run folder, within the
 * limit. The folder is input (D270): only the kinds of `shareKindOf`, read by `readRunBytes`, and a picture only if it starts
 * like one. Every text file (a request log, a page snapshot, a draft spec) goes through the mask as it is added, whatever wrote
 * it, and one too large for the mask is left out by name; `report.json` goes in as the report that the page was drawn from. The
 * bytes read in all are limited, and the files are packed without stopping the process.
 */
import { promisify } from 'node:util';
import { join } from 'node:path';
import { gzip } from 'node:zlib';
import { redactDeep, type Report } from '@smokejumper/core';
import {
  linkedFiles,
  listedFiles,
  renderShareCopy,
  shareElement,
  shareKindOf,
  shareRankOf,
  sizeText,
  SHARE_COPY_LIMIT_BYTES,
  withSendNote,
  type ShareFile,
  type ShareGone,
  type ShareKind,
  type ShareParts,
} from '@smokejumper/report';
import { firstLine, plainLine } from '../text';
import { maskedBytes, MAX_MASKED_BYTES } from './masked-file';
import { readRunBytes, readRunFile, reportFromValue, runFileInfo, RunFileTooLarge, shareCopies } from './run-files';

const packed = promisify(gzip);

/** At most this many files in one copy; a run with more leaves the rest out as it does for the limit. */
const MAX_FILES = 5000;

/** The most bytes read from a run folder for one copy, the files together: a folder of many large files does not keep the command busy. */
export const SHARE_READ_LIMIT_BYTES = 100_000_000;

const PICTURE_TYPES: ReadonlyArray<readonly [type: string, starts: (bytes: Buffer) => boolean]> = [
  ['image/png', (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/jpeg', (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff],
  ['image/webp', (bytes) => bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'],
];
const LOG_TYPES: Readonly<Record<string, string>> = { json: 'application/json', yml: 'text/yaml', yaml: 'text/yaml', md: 'text/markdown' };

export interface ShareCopy {
  html: string;
  warning?: string;
  /** how many files of the run the copy holds, `report.json` (the result, drawn from memory) not counted: 0 for a copy over the limit or one that failed */
  held: number;
}

interface Candidate {
  path: string;
  kind: ShareKind;
  rank: number;
  /** of the file; a picture costs a third more than this in the copy */
  size: number;
}

/** A text of the run folder as the one who gets the copy may read it. */
type Clean = (text: string) => string;

interface Source {
  runDir: string;
  reportJson: string;
  /** what else is taken out of a masked text before it is packed: no later look at the page sees into it */
  clean: Clean;
}

const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');
const bytes = (text: string): number => Buffer.byteLength(text);
/** A text file of the run: the mask reads it, so a limit of its own applies. `report.json` is the report as it was drawn, not a file read. */
const isMaskedText = (file: { kind: ShareKind; path: string }): boolean => file.kind === 'log' && file.path !== 'report.json';
/** The most bytes that are read of a file of this kind. */
const readLimitOf = (kind: ShareKind): number | undefined => (kind === 'log' ? MAX_MASKED_BYTES : undefined);
/** Why a file that cannot be read is left out: too large for the mask or for a copy, not there, or there and refused (a link, a change while read). */
const whyNot =
  (kind: ShareKind) =>
  (e: unknown): ShareGone => {
    if (e instanceof RunFileTooLarge) return kind === 'log' ? 'unchecked' : 'size';
    return isMissing(e) ? 'absent' : 'unreadable';
  };

/** The files the copy may hold, in the order they are kept: by rank, then the smallest first, so that the limit leaves out few. */
async function candidatesOf(source: Source, paths: readonly string[], rankOf: (path: string) => number, gone: Map<string, ShareGone>): Promise<Candidate[]> {
  const found: Candidate[] = [];
  for (const path of paths) {
    const kind = shareKindOf(path);
    if (kind === null) {
      gone.set(path, 'never');
      continue;
    }
    try {
      const size = path === 'report.json' ? bytes(source.reportJson) : (await runFileInfo(source.runDir, path)).size;
      if (isMaskedText({ kind, path }) && size > MAX_MASKED_BYTES) throw new RunFileTooLarge(MAX_MASKED_BYTES);
      found.push({ path, kind, rank: rankOf(path), size });
    } catch (e) {
      gone.set(path, whyNot(kind)(e));
    }
  }
  return found.sort((a, b) => a.rank - b.rank || a.size - b.size || (a.path < b.path ? -1 : 1));
}

/** One file as the copy holds it, or why it does not: a picture as it is when it starts like one, a text masked and gzipped. */
async function elementOf(source: Source, file: Candidate): Promise<ShareFile | ShareGone> {
  const read = file.path === 'report.json' ? Buffer.from(source.reportJson) : await readRunBytes(source.runDir, file.path, readLimitOf(file.kind)).catch(whyNot(file.kind));
  if (typeof read === 'string') return read;
  if (file.kind === 'picture') {
    const type = PICTURE_TYPES.find(([, starts]) => starts(read))?.[0];
    return type === undefined ? 'never' : { kind: 'picture', element: shareElement(file.path, type, read.toString('base64')) };
  }
  const content = isMaskedText(file) ? source.clean(maskedBytes(file.path, read).toString('utf8')) : read;
  const type = LOG_TYPES[file.path.slice(file.path.lastIndexOf('.') + 1)] ?? 'text/plain';
  return { kind: 'log', element: shareElement(file.path, type, (await packed(content)).toString('base64'), true) };
}

/**
 * Reads the files in the order they are kept and takes them until one does not fit: what is left out is then the end of that
 * order, so no file takes the room of one that is kept before it. A file too large even for a copy that holds nothing else is
 * passed over. A picture that cannot fit is not read. Once the bytes read would pass `readLimit`, no file is read: the rest is
 * left out, so that a run folder of many large files cannot keep the command busy.
 */
async function take(source: Source, candidates: readonly Candidate[], room: number, readLimit: number, gone: Map<string, ShareGone>): Promise<Map<string, ShareFile>> {
  const files = new Map<string, ShareFile>();
  let left = room;
  let full = false;
  let read = 0;
  let spent = false;
  for (const file of candidates) {
    const least = file.kind === 'picture' ? (file.size * 4) / 3 : 0;
    const onDisk = file.path === 'report.json' ? 0 : file.size;
    const skipped: ShareGone | null = full
      ? 'size'
      : spent
        ? 'unread'
        : files.size >= MAX_FILES || least > left
          ? 'size'
          : read + onDisk > readLimit
            ? 'unread'
            : null;
    if (skipped === 'unread') spent = true;
    if (skipped === null) read += onDisk;
    const made = skipped ?? (await elementOf(source, file));
    const size = typeof made === 'string' ? 0 : bytes(made.element);
    if (typeof made !== 'string' && size <= left) {
      files.set(file.path, made);
      left -= size;
      continue;
    }
    gone.set(file.path, typeof made === 'string' ? made : 'size');
    if (gone.get(file.path) === 'size' && Math.max(least, size) <= room) full = true;
  }
  return files;
}

type Drawn = ShareParts & { files: Map<string, ShareFile>; gone: Map<string, ShareGone> };

/**
 * The copy with `files`, and then without the file kept last as long as it is over the limit. When the page alone is over it
 * no file is left to take out: the copy then says how large it really is (`over`), as large as the file that results.
 */
function fitted(page: string, parts: Drawn, limit: number): { html: string; over?: number } {
  let html = renderShareCopy(page, parts);
  for (const path of [...parts.files.keys()].reverse()) {
    if (bytes(html) <= limit) break;
    parts.files.delete(path);
    parts.gone.set(path, 'size');
    html = renderShareCopy(page, parts);
  }
  if (bytes(html) <= limit) return { html };
  // the size it says is in the words that make it larger: draw again until the words are the size of the file they are in
  for (let tries = 0; tries < 4; tries += 1) {
    const size = bytes(html);
    if (parts.over !== undefined && sizeText(parts.over, 'up') === sizeText(size, 'up')) break;
    parts.over = size;
    html = renderShareCopy(page, parts);
  }
  return { html, over: bytes(html) };
}

async function build(source: Source, page: string, report: Report, limit: number, readLimit: number): Promise<ShareCopy> {
  const listed = listedFiles(report);
  const paths = [...new Set([...linkedFiles(page), ...listed.flatMap((group) => group.files.map((file) => file.path))])];
  const gone = new Map<string, ShareGone>();
  const candidates = await candidatesOf(source, paths, shareRankOf(report), gone);
  // the page with every file in it and nothing in the files: the room that is left is for their elements
  const empty = new Map(candidates.map((c) => [c.path, { kind: c.kind, element: '' }]));
  const room = limit - bytes(renderShareCopy(page, { files: empty, gone, listed, limit }));
  const files = await take(source, candidates, room, readLimit, gone);
  const { html, over } = fitted(page, { files, gone, listed, limit }, limit);
  const held = [...files.keys()].filter((path) => path !== 'report.json').length;
  if (over === undefined) return { html, held };
  return { html, held, warning: `the shareable copy is ${sizeText(over, 'up')}, over the limit of ${sizeText(limit, 'down')}: the report page alone is that large, so it holds no pictures or logs` };
}

/**
 * The copy of `page`, holding the files of the run that it links to, within `limit` bytes. A file that cannot be added is
 * said in the copy. If the files cannot be added at all, the copy says that and holds none: it never fails the run. When the
 * page alone is over `limit` the copy is the page, says how large it is and holds none, and the warning says so too.
 */
export async function shareCopyOf(
  runDir: string,
  page: string,
  report: Report,
  reportJson: string,
  limit = SHARE_COPY_LIMIT_BYTES,
  readLimit = SHARE_READ_LIMIT_BYTES,
  clean: Clean = (text) => text,
): Promise<ShareCopy> {
  try {
    return await build({ runDir, reportJson, clean }, page, report, limit, readLimit);
  } catch (e) {
    const warning = `the pictures and logs could not be added to the shareable copy: ${plainLine(firstLine((e as Error).message))}`;
    try {
      return { html: renderShareCopy(page, { files: new Map(), gone: new Map(), listed: [], failed: true }), held: 0, warning };
    } catch {
      return { html: page, held: 0, warning };
    }
  }
}

/** The report of a redraw, redacted, and its text: `text` is the `report.json` about to be written, else the one on disk. */
async function redrawnReport(runDir: string, text: string | undefined): Promise<{ report: Report; json: string }> {
  const raw: unknown = JSON.parse(text ?? (await readRunFile(runDir, 'report.json')));
  const parsed = reportFromValue(redactDeep(raw), join(runDir, 'report.json'));
  if ('error' in parsed) throw new Error(parsed.error);
  return { report: parsed.report, json: `${JSON.stringify(parsed.raw, null, 2)}\n` };
}

async function redrawnCopy(runDir: string, page: string, json: string | undefined, clean?: Clean): Promise<ShareCopy> {
  try {
    const { report, json: redacted } = await redrawnReport(runDir, json);
    return await shareCopyOf(runDir, page, report, redacted, undefined, undefined, clean);
  } catch (e) {
    const warning = `the pictures and logs could not be added to the shareable copy: ${plainLine(firstLine((e as Error).message))}`;
    return { html: renderShareCopy(page, { files: new Map(), gone: new Map(), listed: [], failed: true }), held: 0, warning };
  }
}

/**
 * `files` with every shareable copy the run folder holds drawn again beside `report.html` (before `report.json`, which stays
 * last), and `report.html` naming the copy to send. Nothing is added when `files` holds no `report.html`; a copy that is not
 * in the folder is never made here (D339). `clean` goes over each text file that the copy packs.
 */
export async function withShareCopies(
  runDir: string,
  runId: string,
  files: ReadonlyArray<readonly [name: string, text: string]>,
  warn?: (text: string) => void,
  clean?: Clean,
): Promise<Array<readonly [name: string, text: string]>> {
  const page = files.find(([name]) => name === 'report.html');
  const names = page === undefined ? [] : await shareCopies(runDir, runId);
  const [first] = names;
  if (page === undefined || first === undefined) return [...files];
  const copy = await redrawnCopy(runDir, page[1], files.find(([name]) => name === 'report.json')?.[1], clean);
  if (copy.warning !== undefined) warn?.(copy.warning);
  const drawn = [['report.html', withSendNote(page[1], first, bytes(copy.html), copy.held > 0)] as const, ...names.map((name) => [name, copy.html] as const)];
  return files.flatMap((file) => (file[0] === 'report.html' ? drawn : [file]));
}
