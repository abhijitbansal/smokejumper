/**
 * `stderr` without the line an accepted `--ingest` prints for what it attached (D441). The helpers of the ingest tests use it,
 * so a test of another line stays exact; `review-attached.test.ts` and the tests named `attached` assert the line itself.
 */
export const withoutAttachedLine = (stderr: string): string => stderr.replace(/^attached \d+ [^\n]*\n/m, '');
