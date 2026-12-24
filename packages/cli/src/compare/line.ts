import { lostEnd, shortCounts, type CompareExtras, type ComparedRun } from '@smokejumper/report';
import { plainLine } from '../text';

/**
 * What a next-step hint reads of the same comparison: whether an earlier run exists, and how many findings are new, fixed or now fail
 * the run since the one the page opens on (a problem that was there and now fails the run is a change, though it is neither new nor
 * fixed). The count is 0 when the tool's version differs between the runs (28): nothing is said of better or worse then.
 */
export function compareFacts(compare: CompareExtras | undefined): { earlierRun: boolean; changedSince: number } {
  if (compare === undefined) return { earlierRun: false, changedSince: 0 };
  const run = compare.runs.find((r) => r.ref === compare.selected) ?? compare.runs[0];
  if (run === undefined) return { earlierRun: false, changedSince: 0 };
  return { earlierRun: true, changedSince: run.notes.includes('tool-version') ? 0 : run.fresh.total + run.fixed.total + run.nowGating.total };
}

/**
 * The text after `compare:` in the summary of a run: `2 new findings, 1 fixed, 4 still there since <ref>` (design, section 4), counted as
 * the lists of the Compare tab count (findings matched by group key), with `, 1 now fails the run` before `since` when a problem that was there before now fails the run and did not then.
 * It is the run the page opens on: the one chosen, else the default pick. Undefined when there is no earlier run, or
 * when the major or minor version of the tool differs between the runs: the lists then stand under "the tool changed" and the terminal
 * says nothing of better or worse (28). `--quiet` prints no summary line at all, which the caller decides. The ref goes through `plainLine`.
 */
export function compareText(compare: CompareExtras | undefined): string | undefined {
  if (compare === undefined) return undefined;
  const run = compare.runs.find((r) => r.ref === compare.selected) ?? compare.runs[0];
  if (run === undefined || run.notes.includes('tool-version')) return undefined;
  const failing = run.nowGating.total;
  const nowFails = failing > 0 ? `, ${failing} now ${failing === 1 ? 'fails' : 'fail'} the run` : '';
  return `${run.fresh.total} new ${run.fresh.total === 1 ? 'finding' : 'findings'}, ${run.fixed.total} fixed, ${run.still} still there${nowFails} since ${plainLine(run.ref)}${checkedEnd(run)}${failedEnd(run)}`;
}

/** `; run <ref> failed and also checked ...`, when a failed earlier run says what this comparison does not (D423). */
function failedEnd({ failedBefore }: ComparedRun): string {
  return failedBefore === undefined ? '' : `; ${plainLine(`run ${failedBefore.ref} ${failedBefore.what}`)}`;
}

/**
 * `; checked less: 3 routes, 2 steps` and `; judged more softly: ...` (D419), only for runs that can be compared, then the failing
 * problems that went without being fixed (D423), which is a fact of any two runs.
 */
function checkedEnd({ coverage }: ComparedRun): string {
  if (coverage === undefined) return '';
  const end = (label: string, counts: string): string => (counts === '' ? '' : `; ${label}: ${counts}`);
  const less = coverage.comparable ? `${end('checked less', shortCounts(coverage, 'less'))}${end('judged more softly', shortCounts(coverage, 'softer'))}` : '';
  const lost = lostEnd(coverage);
  return `${less}${lost === '' ? '' : `; ${lost}`}`;
}
