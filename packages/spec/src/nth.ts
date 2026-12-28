/** `Click "Start" (nth 2)`: which of the elements of one name a step means, 1 being the first in page order. */
const SUFFIX = /\s*\(nth\b([^()]*)\)(\.?)$/i;

/** A step without that ending, and its number when it has one; null when the number is not a whole number from 1. */
export function splitNth(step: string): { text: string; nth?: number } | null {
  const trimmed = step.trim();
  const found = SUFFIX.exec(trimmed);
  if (found === null) return { text: trimmed };
  const written = (found[1] as string).trim();
  return /^[1-9]\d*$/.test(written) ? { text: `${trimmed.slice(0, found.index)}${found[2]}`, nth: Number(written) } : null;
}
