/**
 * `Click "Start" (nth 2)`: which of the elements of one name a step means, 1 being the first in page order. Only a number
 * or a sign after `nth` says so: `(nth degree)` is words of the step. The pattern takes no white space before the bracket,
 * which a pattern that does so would try again from every one of a long run of spaces.
 */
const SUFFIX = /\(nth\b\s*([\d+-][^()]*)\)(\.?)$/i;

/** A step without that ending, and its number when it has one; null when the number is not a whole number from 1 to 9999. */
export function splitNth(step: string): { text: string; nth?: number } | null {
  const trimmed = step.trim();
  const found = SUFFIX.exec(trimmed);
  if (found === null) return { text: trimmed };
  const written = (found[1] as string).trim();
  return /^[1-9]\d{0,3}$/.test(written) ? { text: `${trimmed.slice(0, found.index).trimEnd()}${found[2]}`, nth: Number(written) } : null;
}
