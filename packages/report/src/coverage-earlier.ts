/**
 * A failed earlier run that the comparison the page opens on does not show (D423). Two reduced runs in a row compare as equal, so the
 * second would say nothing of what the failed full run before them checked. Then one neutral line names that run: never a warning,
 * and read only from the comparisons the data holds already. Plain text, as `coverage-words`.
 */
import { coverageHeadline, shortCounts, type CoverageVerdict } from './coverage-words';
import type { ComparedRun, CoverageChange, CoverageDiff, CoverageKind, FailedRun } from './html/extras';

/** What a run can have more of than another; a setting or a flag is not a thing it checked. */
const COUNTABLE: ReadonlySet<CoverageKind> = new Set(['route', 'size', 'check', 'rule', 'spec', 'flow', 'step', 'expect', 'invariant']);

/** `also checked 1 route that this run does not`, of the changes that took something from the later run. */
function checkedMore(coverage: CoverageDiff): string {
  const countable = coverage.changes.filter((c: CoverageChange) => c.effect === 'less' && COUNTABLE.has(c.kind));
  if (countable.length === 0) return 'checked more than this run';
  const counts = shortCounts({ ...coverage, changes: countable, totals: { ...coverage.totals, less: countable.length } }, 'less');
  return `also ${countable.every((c) => c.kind === 'check') ? 'ran' : 'checked'} ${counts} that this run does not`;
}

/** What follows `Run <ref> ` for a comparison that has a headline. */
function said(coverage: CoverageDiff): string {
  if (coverage.totals.less > 0) return `failed and ${checkedMore(coverage)}`;
  if (coverage.totals.softer > 0) return 'failed and was judged more strictly than this run';
  const n = coverage.softened.total;
  return `failed, with ${n} ${n === 1 ? 'problem' : 'problems'} that ${n === 1 ? 'does' : 'do'} not fail this run and ${n === 1 ? 'is' : 'are'} not fixed`;
}

/**
 * The newest failed run of `runs` whose comparison has a headline, when the comparison with `selected` has none; else undefined.
 * `now` is the verdict of this run.
 */
export function failedRunOf(runs: readonly ComparedRun[], selected: ComparedRun, now: CoverageVerdict): FailedRun | undefined {
  const headed = (run: ComparedRun): boolean => coverageHeadline(run.coverage, run.verdict, now) !== null;
  if (headed(selected)) return undefined;
  const failed = [...runs].filter((run) => run.ref !== selected.ref && run.verdict === 'FAIL').sort((a, b) => b.startedAt.localeCompare(a.startedAt)).find(headed);
  return failed === undefined ? undefined : { ref: failed.ref, what: said(failed.coverage as CoverageDiff) };
}
