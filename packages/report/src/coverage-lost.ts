/**
 * The words for the problems that failed the earlier run, do not fail this one and are not fixed (D423). A comparison says that there
 * are such problems in its headline, or in neutral words where it draws none. Plain text, as `coverage-words`.
 */
import type { CoverageDiff, LostReason } from './html/extras';

/** The reasons a sentence tells apart; the row of each problem says more. */
type Bucket = 'baseline' | 'ignored' | 'not-looked' | 'other';

const BUCKETS: readonly Bucket[] = ['baseline', 'ignored', 'not-looked', 'other'];

const BUCKET_OF: Record<LostReason, Bucket> = {
  baseline: 'baseline',
  ignored: 'ignored',
  exclude: 'not-looked',
  page: 'not-looked',
  width: 'not-looked',
  check: 'not-looked',
  rule: 'not-looked',
  flow: 'not-looked',
  spec: 'not-looked',
  'spec-auth': 'not-looked',
  scheme: 'not-looked',
  auth: 'not-looked',
  'http-access': 'not-looked',
  unchecked: 'not-looked',
  draft: 'other',
  setting: 'other',
  unknown: 'other',
  'not-compared': 'other',
};

/** After `1 finding that failed the earlier run` and after `3 findings that failed the earlier run`. */
const SAID: Record<Bucket, [one: string, many: string]> = {
  baseline: ['was accepted in the baseline', 'were accepted in the baseline'],
  ignored: ['is ignored now', 'are ignored now'],
  'not-looked': ['was not looked for', 'were not looked for'],
  other: ['no longer fails the run', 'no longer fail the run'],
};

const COUNTED: Record<Bucket, string> = { baseline: 'accepted in the baseline', ignored: 'ignored now', 'not-looked': 'not looked for', other: 'for another reason' };

/** The start of the end of the closing line when one reason stands for all. */
const END: Record<Bucket, string> = { baseline: 'accepted in the baseline', ignored: 'ignored now', 'not-looked': 'not checked', other: 'no longer failing' };

const findings = (n: number): string => `${n} ${n === 1 ? 'finding' : 'findings'}`;

/** Whether a change already says that something is ignored now: the sentence does not say that cause a second time. */
const namesAnIgnore = ({ changes }: CoverageDiff): boolean =>
  changes.some((c) => c.effect === 'softer' && (c.kind === 'ignore' || (c.kind === 'setting' && c.subject === 'ignore')));

/** How many of the problems each bucket holds; counted from the rows when the data gives no count by reason. */
function counted({ softened }: CoverageDiff, merge: Partial<Record<Bucket, Bucket>> = {}): Array<[Bucket, number]> {
  const by = new Map<Bucket, number>();
  const add = (reason: LostReason, n: number): void => {
    const bucket = BUCKET_OF[reason] ?? 'other';
    const at = merge[bucket] ?? bucket;
    by.set(at, (by.get(at) ?? 0) + n);
  };
  if (softened.by === undefined) for (const row of softened.rows) add(row.because, 1);
  else for (const [reason, n] of Object.entries(softened.by)) add(reason as LostReason, n);
  return BUCKETS.flatMap((bucket): Array<[Bucket, number]> => (by.has(bucket) ? [[bucket, by.get(bucket) as number]] : []));
}

/** `2 findings that failed the earlier run were not looked for.`; `''` when there is no such finding. */
export function lostSentence(coverage: CoverageDiff): string {
  const total = coverage.softened.total;
  const buckets = total === 0 ? [] : counted(coverage, namesAnIgnore(coverage) ? { ignored: 'other' } : {});
  const [first] = buckets;
  if (first === undefined) return '';
  const start = `${findings(total)} that failed the earlier run`;
  if (buckets.length === 1) return `${start} ${SAID[first[0]][total === 1 ? 0 : 1]}.`;
  return `${start} no longer fail: ${buckets.map(([bucket, n]) => `${n} ${COUNTED[bucket]}`).join(', ')}.`;
}

/** Whether the headline holds the sentence: the runs can be compared, and this one was not narrowed to some specs on purpose. */
export const lostMakesHeadline = (coverage: CoverageDiff): boolean => coverage.comparable && coverage.totals.narrowed === 0;

/** The sentence in neutral words, for a comparison whose headline does not hold it; else null. */
export function lostNote(coverage: CoverageDiff): string | null {
  const said = lostSentence(coverage);
  return said === '' || lostMakesHeadline(coverage) ? null : said;
}

/** `not checked: 1 finding that failed then`, the end of the closing line; `''` when there is no such finding. */
export function lostEnd(coverage: CoverageDiff): string {
  const total = coverage.softened.total;
  const buckets = total === 0 ? [] : counted(coverage);
  const [first] = buckets;
  if (first === undefined) return '';
  return `${buckets.length === 1 ? END[first[0]] : 'no longer failing, not fixed'}: ${findings(total)} that failed then`;
}
