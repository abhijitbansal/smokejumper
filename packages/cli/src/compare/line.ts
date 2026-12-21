import type { CompareExtras } from '@smokejumper/report';
import { plainLine } from '../text';

/**
 * The text after `compare:` in the summary of a run: `2 new, 1 fixed, 4 still there since <ref>` (design, section 4), counted as the page
 * counts problems. It is the run the page opens on: the one chosen, else the default pick. Undefined when there is no earlier run, or
 * when the major or minor version of the tool differs between the runs: the lists then stand under "the tool changed" and the terminal
 * says nothing of better or worse (28). `--quiet` prints no summary line at all, which the caller decides. The ref goes through `plainLine`.
 */
export function compareText(compare: CompareExtras | undefined): string | undefined {
  if (compare === undefined) return undefined;
  const run = compare.runs.find((r) => r.ref === compare.selected) ?? compare.runs[0];
  if (run === undefined || run.notes.includes('tool-version')) return undefined;
  return `${run.fresh.total} new, ${run.fixed.total} fixed, ${run.still} still there since ${plainLine(run.ref)}`;
}
