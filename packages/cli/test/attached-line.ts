/**
 * `stderr` without the line an accepted `--ingest` prints for what it attached (D441), and the one a pack prints for what it holds (D533). The helpers of the ingest tests use it,
 * so a test of another line stays exact; `review-attached.test.ts` and the tests named `attached` assert the line itself.
 */
export const withoutAttachedLine = (stderr: string): string => withoutMissing(withoutEstimate(stderr)).replace(/^(?:attached|packed) \d+ [^\n]*\n/m, '');

/** `stderr` without the lines a pack prints on what its review takes; `review-cost.test.ts` asserts those. */
export const withoutEstimate = (stderr: string): string => stderr.replace(/^estimate[,:] [^\n]*\n/gm, '');

/** `stderr` without the warnings that name the answers a test leaves out, because it is about another thing; `review-missing.test.ts` asserts those. */
export const withoutMissing = (stderr: string): string => stderr.replace(/^warning: (?:no answer of (?:page|picture) job \d+|answer\.json) is (?:not )?attached: [^\n]*\n/gm, '');
