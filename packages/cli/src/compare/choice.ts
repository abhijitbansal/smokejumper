import { z } from 'zod';
import { notJson, readReport, readRunFile } from '../commands/run-files';
import { parseRunRef, resolveRunRef } from '../commands/run-ref';
import { firstLine, plainLine } from '../text';
import { recordOf } from './record';
import type { EarlierRun, ScanResult } from './scan';

/** The file of a run folder that keeps which earlier run the page compares with, so a later `review` or `analyze` draws the same page (D337). */
export const CHOICE_FILE = 'compare.json';

const ChoiceSchema = z.object({ schemaVersion: z.literal(1), with: z.string().min(1).max(200) }).strict();

/** The text of `compare.json`: the ref of the older run, a place in the runs directory (`<id>` or `<group>/<id>`), never a path. */
export const choiceText = (ref: string): string => `${JSON.stringify({ schemaVersion: 1, with: ref }, null, 2)}\n`;

/** The ref of a text that names a place in the runs directory; null for anything else (a path, a group name, 'latest'). */
function refIn(text: string): string | null {
  const parsed = parseRunRef(text);
  return parsed.kind === 'id' || parsed.kind === 'group-run' ? text : null;
}

interface Input {
  runsDir: string;
  /** the folder of the run the page is of: its `compare.json` is read */
  runDir: string;
  now: { runId: string };
  scan: Pick<ScanResult, 'runs'>;
  /** called once, with a sentence for stderr, when the file cannot be used */
  warn: (text: string) => void;
}

/** The text of `compare.json`, null when the run has none, or the reason it cannot be used. */
async function read(runDir: string): Promise<{ text: string } | { none: true } | { why: string }> {
  try {
    return { text: await readRunFile(runDir, CHOICE_FILE) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { none: true };
    return { why: `was not read: ${plainLine(firstLine((e as Error).message))}` };
  }
}

/** The ref that a valid `compare.json` text names, or why not. */
function refOf(text: string): { ref: string } | { why: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { why: notJson(text, e) };
  }
  const parsed = ChoiceSchema.safeParse(value);
  const ref = parsed.success ? refIn(parsed.data.with) : null;
  return ref === null ? { why: 'does not name a run of the runs directory (it holds {"schemaVersion":1,"with":"<run>"})' } : { ref };
}

/**
 * The earlier run that `compare.json` of the run folder names, or null. The file is input (D270): read only by `readRunFile` (no
 * link, at most 20 MB, inside the run), strictly checked, and its `with` must be a place in the runs directory (`<id>` or
 * `<group>/<id>`), found by `resolveRunRef` (never through a link out of the runs directory) and older than the run. A run of the
 * scan is used as it is; any other is read once, through `readReport`, and reduced to its digest. A file that is there and cannot be
 * used is one warning and the default pick, never an error: a run that is gone must not cost the page.
 */
export async function resolveChoice({ runsDir, runDir, now, scan, warn }: Input): Promise<EarlierRun | null> {
  const refuse = (why: string): null => {
    warn(`warning: ${CHOICE_FILE} ${why}; the comparison is with the run the report would pick\n`);
    return null;
  };
  const file = await read(runDir);
  if ('none' in file) return null;
  if ('why' in file) return refuse(file.why);
  const named = refOf(file.text);
  if ('why' in named) return refuse(named.why);
  const known = scan.runs.find((run) => run.rec.ref === named.ref);
  if (known !== undefined) return known;
  const shown = plainLine(named.ref);
  const found = await resolveRunRef({ runsDir, cwd: runsDir, ref: named.ref, file: 'report.json' });
  if (!found.ok) return refuse(`names ${shown}, which is not there`);
  const report = await readReport(found.dir);
  if ('error' in report) return refuse(`names ${shown}, whose report.json cannot be read`);
  const rec = recordOf(report.report);
  if (rec.runId >= now.runId) return refuse(`names ${shown}, which is not older than this run`);
  return { rec, dir: found.dir };
}
