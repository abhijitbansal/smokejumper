import { isAbsolute, normalize, sep } from 'node:path';
import { plainLine } from '../text';

export const UNSAFE_PATH = 'unsafe path in report.json';
export const OUTSIDE_PATH = 'screenshot path outside the run directory';

// C0 controls (newline and ESC included) and DEL: a path that holds one could start a line of its own in pack.md
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

export type PathProblem = typeof UNSAFE_PATH | typeof OUTSIDE_PATH;
export type PathCheck = { path: string } | { problem: PathProblem } | undefined;

/**
 * A file of the run that the pack may name: a path inside the run directory, with no control character. A report is
 * input from outside, so `../x`, `/etc/x` and a path with a newline in it are dropped, and the problem says which.
 * `undefined` for a file the report does not name.
 */
export function checkRunPath(file: string | undefined): PathCheck {
  if (file === undefined) return undefined;
  if (CONTROL_CHARACTER.test(file)) return { problem: UNSAFE_PATH };
  if (isAbsolute(file)) return { problem: OUTSIDE_PATH };
  const clean = normalize(file);
  return clean === '..' || clean.startsWith(`..${sep}`) ? { problem: OUTSIDE_PATH } : { path: file };
}

/**
 * A value that comes from the site under review (a route, a URL, a message the page made a check print) or from a spec
 * file, as inline code on one line: control characters become spaces (`plainLine`) and a backtick becomes `'`, so the
 * value cannot close the code span, open a fence, start a heading or a list item. Quoted as data, it reads as text to
 * look at, not to follow.
 */
export function siteValue(text: string): string {
  const one = plainLine(text).replace(/`/g, "'");
  return `\`${one.trim() === '' ? '(empty)' : one}\``;
}
