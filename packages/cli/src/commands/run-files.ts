import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ReportSchema, type Report } from '@smokejumper/core';
import type { Io } from '../io';
import { firstLine, plainLine } from '../text';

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

export async function readReport(dir: string): Promise<{ report: Report; raw: Record<string, unknown> } | { error: string }> {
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
    return { error: `${plainLine(file)} ${notJson(text, e)}` };
  }
  const parsed = ReportSchema.safeParse(raw);
  if (parsed.success) return { report: parsed.data, raw: raw as Record<string, unknown> };
  const issues = parsed.error.issues.slice(0, SCHEMA_ISSUES_SHOWN).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  const more = parsed.error.issues.length - issues.length;
  return { error: `${file} does not match the report schema: ${issues.join('; ')}${more > 0 ? `; and ${more} more` : ''}` };
}

/**
 * Writes every text to a temporary file in `dir`, then renames each over its file, so a failed write (a full disk)
 * never leaves a half-written `report.json`; a temporary file that is left over is removed. The renames are one after
 * the other: a failure at the second leaves the first replaced, and the same `--ingest` again repairs it.
 */
export async function replaceFiles(dir: string, files: ReadonlyArray<readonly [name: string, text: string]>): Promise<void> {
  const temps = files.map(([name]) => join(dir, `.${name}.${randomUUID()}.tmp`));
  try {
    await Promise.all(files.map(([, text], i) => writeFile(temps[i] as string, text)));
    for (const [i, [name]] of files.entries()) await rename(temps[i] as string, join(dir, name));
  } finally {
    await Promise.all(temps.map((temp) => rm(temp, { force: true })));
  }
}

export type RunFilesWrite = { ok: true } | { ok: false; message: string };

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
  const real = await realpath(target);
  const rel = relative(realRun, real);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    return { ok: false, message: `${plainLine(target)} is outside the run folder ${plainLine(runDir)}; smokejumper does not write there` };
  }
  return { ok: true, dir: real };
}

/**
 * Writes `files` into the folder `subdir` of the run `runDir` (`''` for the run folder itself) without following a symbolic
 * link (D270): the run folder may be a downloaded artifact or a hand edit. `subdir` is made when it is missing; it is refused
 * when it is a link, is not a folder, or has a real path outside the real path of `runDir`, and then nothing is written. Each
 * file is written to a temporary file and renamed over its name (`replaceFiles`), so a file that is a link is replaced by a
 * regular file and what it pointed at is not written.
 */
export async function writeRunFiles(runDir: string, subdir: string, files: ReadonlyArray<readonly [name: string, text: string]>): Promise<RunFilesWrite> {
  const target = await runSubdir(runDir, await realpath(runDir), subdir);
  if (!target.ok) return target;
  await replaceFiles(target.dir, files);
  return { ok: true };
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
