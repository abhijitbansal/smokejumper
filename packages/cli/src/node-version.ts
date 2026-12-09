/**
 * The oldest Node that loads the TypeScript config and setup files without a flag. Type stripping is on by default
 * from 22.18, and from 23.6 on the 23 line (23.0 to 23.5 need `--experimental-strip-types`).
 */
const MIN_MAJOR = 22;
const MIN_MINOR = 18;
const MIN_MINOR_ON_23 = 6;

/**
 * The message for a Node that does not strip types by default (older than 22.18, or 23.0 to 23.5), or null when this
 * Node is new enough. A version string that does not start with `<major>.<minor>` cannot be judged, so it passes.
 */
export function nodeVersionProblem(found: string): string | null {
  const match = /^(\d+)\.(\d+)/.exec(found);
  if (match === null) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major === 23) {
    return minor >= MIN_MINOR_ON_23 ? null : `smokejumper needs Node ${MIN_MAJOR}.${MIN_MINOR}, 23.${MIN_MINOR_ON_23} or later (found ${found})`;
  }
  if (major > MIN_MAJOR || (major === MIN_MAJOR && minor >= MIN_MINOR)) return null;
  return `smokejumper needs Node ${MIN_MAJOR}.${MIN_MINOR} or later (found ${found})`;
}
