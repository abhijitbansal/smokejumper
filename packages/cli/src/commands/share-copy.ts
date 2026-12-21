/**
 * The files of the copy to send (D416): which of the files a page links to go into it, read from the run folder, within the
 * limit. The folder is input: only the kinds of `shareKindOf`, read by `readRunBytes`, and a picture only if it starts like
 * one. A request log and a page snapshot go in as the bytes on disk, which were redacted when they were written; a draft spec
 * is masked here; `report.json` goes in as the report that the page was drawn from.
 */
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { redactDeep, redactText, type Report } from '@smokejumper/core';
import {
  linkedFiles,
  listedFiles,
  renderShareCopy,
  shareElement,
  shareKindOf,
  shareRankOf,
  SHARE_COPY_LIMIT_BYTES,
  withSendNote,
  type ShareFile,
  type ShareGone,
  type ShareKind,
  type ShareParts,
} from '@smokejumper/report';
import { firstLine, plainLine } from '../text';
import { readRunBytes, readRunFile, reportFromValue, runFileInfo, RunFileTooLarge, shareCopies } from './run-files';

/** At most this many files in one copy; a run with more leaves the rest out as it does for the limit. */
const MAX_FILES = 5000;

const PICTURE_TYPES: ReadonlyArray<readonly [type: string, starts: (bytes: Buffer) => boolean]> = [
  ['image/png', (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/jpeg', (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff],
  ['image/webp', (bytes) => bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'],
];
const LOG_TYPES: Readonly<Record<string, string>> = { json: 'application/json', yml: 'text/yaml', yaml: 'text/yaml', md: 'text/markdown' };

export interface ShareCopy {
  html: string;
  warning?: string;
}

interface Candidate {
  path: string;
  kind: ShareKind;
  rank: number;
  /** of the file; a picture costs a third more than this in the copy */
  size: number;
}

interface Source {
  runDir: string;
  reportJson: string;
}

const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');
const whyNot = (e: unknown): ShareGone => (e instanceof RunFileTooLarge ? 'size' : 'absent');
const bytes = (text: string): number => Buffer.byteLength(text);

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
      found.push({ path, kind, rank: rankOf(path), size });
    } catch (e) {
      gone.set(path, isMissing(e) ? 'absent' : whyNot(e));
    }
  }
  return found.sort((a, b) => a.rank - b.rank || a.size - b.size || (a.path < b.path ? -1 : 1));
}

/** One file as the copy holds it, or why it does not: a picture as it is when it starts like one, a log gzipped. */
async function elementOf(source: Source, file: Candidate): Promise<ShareFile | ShareGone> {
  const read = file.path === 'report.json' ? Buffer.from(source.reportJson) : await readRunBytes(source.runDir, file.path).catch(whyNot);
  if (typeof read === 'string') return read;
  // a draft spec is not masked where it is written (the model's words, the route), so it is masked here
  const content = file.path.startsWith('drafts/') ? Buffer.from(redactText(read.toString('utf8'))) : read;
  if (file.kind === 'picture') {
    const type = PICTURE_TYPES.find(([, starts]) => starts(content))?.[0];
    return type === undefined ? 'never' : { kind: 'picture', element: shareElement(file.path, type, content.toString('base64')) };
  }
  const type = LOG_TYPES[file.path.slice(file.path.lastIndexOf('.') + 1)] ?? 'text/plain';
  return { kind: 'log', element: shareElement(file.path, type, gzipSync(content).toString('base64'), true) };
}

/**
 * Reads the files in the order they are kept and takes them until one does not fit: what is left out is then the end of that
 * order, so no file takes the room of one that is kept before it. A file too large even for a copy that holds nothing else is
 * passed over. A picture that cannot fit is not read.
 */
async function take(source: Source, candidates: readonly Candidate[], room: number, gone: Map<string, ShareGone>): Promise<Map<string, ShareFile>> {
  const files = new Map<string, ShareFile>();
  let left = room;
  let full = false;
  for (const file of candidates) {
    const least = file.kind === 'picture' ? (file.size * 4) / 3 : 0;
    const made = full || files.size >= MAX_FILES || least > left ? 'size' : await elementOf(source, file);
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

/** The copy with `files`, and then without the file kept last as long as it is over the limit. */
function fitted(page: string, parts: ShareParts & { files: Map<string, ShareFile>; gone: Map<string, ShareGone> }, limit: number): string {
  let html = renderShareCopy(page, parts);
  for (const path of [...parts.files.keys()].reverse()) {
    if (bytes(html) <= limit) break;
    parts.files.delete(path);
    parts.gone.set(path, 'size');
    html = renderShareCopy(page, parts);
  }
  return html;
}

async function build(source: Source, page: string, report: Report, limit: number): Promise<string> {
  const listed = listedFiles(report);
  const paths = [...new Set([...linkedFiles(page), ...listed.flatMap((group) => group.files.map((file) => file.path))])];
  const gone = new Map<string, ShareGone>();
  const candidates = await candidatesOf(source, paths, shareRankOf(report), gone);
  // the page with every file in it and nothing in the files: the room that is left is for their elements
  const empty = new Map(candidates.map((c) => [c.path, { kind: c.kind, element: '' }]));
  const room = limit - bytes(renderShareCopy(page, { files: empty, gone, listed }));
  const files = await take(source, candidates, room, gone);
  return fitted(page, { files, gone, listed }, limit);
}

/**
 * The copy of `page`, holding the files of the run that it links to, within `limit` bytes. A file that cannot be added is
 * said in the copy. If the files cannot be added at all, the copy says that and holds none: it never fails the run.
 */
export async function shareCopyOf(runDir: string, page: string, report: Report, reportJson: string, limit = SHARE_COPY_LIMIT_BYTES): Promise<ShareCopy> {
  try {
    return { html: await build({ runDir, reportJson }, page, report, limit) };
  } catch (e) {
    const warning = `the pictures and logs could not be added to the shareable copy: ${plainLine(firstLine((e as Error).message))}`;
    try {
      return { html: renderShareCopy(page, { files: new Map(), gone: new Map(), listed: [], failed: true }), warning };
    } catch {
      return { html: page, warning };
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

async function redrawnCopy(runDir: string, page: string, json: string | undefined): Promise<ShareCopy> {
  try {
    const { report, json: redacted } = await redrawnReport(runDir, json);
    return await shareCopyOf(runDir, page, report, redacted);
  } catch (e) {
    const warning = `the pictures and logs could not be added to the shareable copy: ${plainLine(firstLine((e as Error).message))}`;
    return { html: renderShareCopy(page, { files: new Map(), gone: new Map(), listed: [], failed: true }), warning };
  }
}

/**
 * `files` with every shareable copy the run folder holds drawn again beside `report.html` (before `report.json`, which stays
 * last), and `report.html` naming the copy to send. Nothing is added when `files` holds no `report.html`; a copy that is not
 * in the folder is never made here (D339).
 */
export async function withShareCopies(
  runDir: string,
  runId: string,
  files: ReadonlyArray<readonly [name: string, text: string]>,
  warn?: (text: string) => void,
): Promise<Array<readonly [name: string, text: string]>> {
  const page = files.find(([name]) => name === 'report.html');
  const names = page === undefined ? [] : await shareCopies(runDir, runId);
  const [first] = names;
  if (page === undefined || first === undefined) return [...files];
  const copy = await redrawnCopy(runDir, page[1], files.find(([name]) => name === 'report.json')?.[1]);
  if (copy.warning !== undefined) warn?.(copy.warning);
  const drawn = [['report.html', withSendNote(page[1], first)] as const, ...names.map((name) => [name, copy.html] as const)];
  return files.flatMap((file) => (file[0] === 'report.html' ? drawn : [file]));
}
