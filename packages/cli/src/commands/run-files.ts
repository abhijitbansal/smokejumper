import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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

/**
 * The message `review` prints for a run directory that holds a control character, or null. A pack names the path in a shell
 * block and in lines of its Markdown: a newline would break them.
 */
export function runDirProblem(dir: string): string | null {
  return CONTROL_CHARACTER.test(dir)
    ? `the run directory ${plainLine(dir)} holds a control character (a newline, a tab or similar); rename it, or change runsDir or --cwd to a path that has none`
    : null;
}
