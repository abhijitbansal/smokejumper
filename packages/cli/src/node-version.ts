/** The oldest Node that loads the TypeScript config and setup files without a flag: 22.18 strips types by default. */
const MIN_MAJOR = 22;
const MIN_MINOR = 18;

/**
 * The message for a Node older than 22.18, or null when this Node is new enough. A version string that
 * does not start with `<major>.<minor>` cannot be judged, so it passes.
 */
export function nodeVersionProblem(found: string): string | null {
  const match = /^(\d+)\.(\d+)/.exec(found);
  if (match === null) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major > MIN_MAJOR || (major === MIN_MAJOR && minor >= MIN_MINOR)) return null;
  return `smokejumper needs Node ${MIN_MAJOR}.${MIN_MINOR} or later (found ${found})`;
}
