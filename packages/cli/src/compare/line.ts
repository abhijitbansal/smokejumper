import type { CompareExtras } from '@smokejumper/report';
import { plainLine } from '../text';

/**
 * What a next-step hint reads of the same comparison: whether an earlier run exists, and how many problems are new or fixed since the one
 * the page opens on. The count is 0 when the tool's version differs between the runs (28): nothing is said of better or worse then.
 */
export function compareFacts(compare: CompareExtras | undefined): { earlierRun: boolean; changedSince: number } {
  if (compare === undefined) return { earlierRun: false, changedSince: 0 };
  const run = compare.runs.find((r) => r.ref === compare.selected) ?? compare.runs[0];
  if (run === undefined) return { earlierRun: false, changedSince: 0 };
  return { earlierRun: true, changedSince: run.notes.includes('tool-version') ? 0 : run.fresh.total + run.fixed.total };
}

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
