/**
 * A text of a run folder without the folders of this machine, for a zip that is sent on: a pack and a picture job name their
 * files by full path, because a reader starts in a folder of its own, and such a path holds the name of the user. Pure.
 */
export interface MachinePlaces {
  /** the run folder, as it was given and as the disk names it */
  runDirs: readonly string[];
  home: string;
}

/** A folder shorter than this is the root of a disk: it would match every address path of the app. */
const SHORTEST = 4;

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where a path can begin: not inside a word, an address or another path; after a file address and a line break of JSON it can. */
const BEFORE = '(?<=^|[^\\w./\\\\-]|file://|\\\\[nrt])';
/** Where the name of its last folder ends: `run-1` is not `run-10`, and a full stop may close a sentence. */
const AFTER = '(?![\\w-]|\\.\\w)';

function replaced(text: string, folder: string, by: string): string {
  if (folder.length < SHORTEST) return text;
  // JSON writes a backslash of a Windows path twice
  const written = [...new Set([JSON.stringify(folder).slice(1, -1), folder])];
  return text.replace(new RegExp(`${BEFORE}(?:${written.map(literal).join('|')})${AFTER}`, 'gm'), () => by);
}

/** The run folder as `.` and the home folder as `~`. */
export function withoutMachinePaths(text: string, { runDirs, home }: MachinePlaces): string {
  const inside = [...new Set(runDirs)].reduce((rest, dir) => replaced(rest, dir, '.'), text);
  return replaced(inside, home, '~');
}
