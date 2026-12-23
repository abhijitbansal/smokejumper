import { SNAPSHOT_MAX_CHARS, type Report } from '@smokejumper/core';
import { checkRunPath } from './review-paths';
import { readRunFile } from './run-files';

/** The mark a run puts after a page text it cut (`savedPageText`, D232). */
const CUT_MARK = '\n[truncated]';
/** What a pack says beside the path of a cut page text. */
export const CUT_NOTE = `(cut at ${SNAPSHOT_MAX_CHARS.toLocaleString('en-US')} characters)`;

/** Whether the run cut this page text: the mark alone is not enough, a short page can end with the same words. */
const isCut = (text: string): boolean => text.length >= SNAPSHOT_MAX_CHARS + CUT_MARK.length && text.endsWith(CUT_MARK);

/**
 * The page texts of the run (of its page passes and judge inputs) that the run cut, as checked paths relative to the run
 * folder. A file is read as every file of a run folder is (`readRunFile`, D270); one that cannot be read is not called cut: the
 * pack names it as before and the reader finds what is wrong with it.
 */
export async function cutSnapshots(report: Report, runDir: string): Promise<Set<string>> {
  const files = new Set([...report.pages.map((p) => p.snapshot), ...(report.judgeInputs ?? []).map((i) => i.snapshot)]);
  const cut = new Set<string>();
  for (const file of files) {
    const checked = checkRunPath(file);
    if (file === undefined || checked === undefined || !('path' in checked)) continue;
    const text = await readRunFile(runDir, checked.path).catch(() => '');
    if (isCut(text)) cut.add(checked.path);
  }
  return cut;
}
