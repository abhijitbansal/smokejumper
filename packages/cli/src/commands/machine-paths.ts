/**
 * A text of a run folder without the folders of this machine, for a zip that is sent on: a pack and a picture job name their
 * files by full path, because a reader starts in a folder of its own, and such a path holds the name of the user. Pure.
 */
export interface MachinePlaces {
  /** the run folder, as it was given and as the disk names it */
  runDirs: readonly string[];
  home: string;
  /** the project's folder and the one the command stands in, which may lie outside the home folder */
  projects?: readonly string[];
}

/** Folders of a user that stands for no person, which an app may well have as routes. */
const NOBODYS = /^\/(?:home\/(?:node|user)|var\/www)\/?$/;

/**
 * Whether a folder can be told from an address of the app: the root of a disk and a home such as `/app`, `/root` or
 * `/home/node` are paths of pages too, and name no user.
 */
const isTelling = (folder: string): boolean => !NOBODYS.test(folder) && folder.split(/[\\/]/).filter((part) => part !== '').length > 1;

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Where a path can begin: not inside a word, an address or another path. After a line break of JSON it can, after the colour of
 * a terminal, and in an address that is made of a path: of a file, a source map, an editor, or what a dev server serves by `/@fs`.
 */
const BEFORE = '(?<=^|[^\\w./\\\\-]|[\\w-]:///?|file://localhost/?|\\w://file/?|/@fs/?|\\\\[nrt]|(?:\\x1b|\\\\u001b)\\[[\\d;]*m)';
/** Where the name of its last folder ends: `run-1` is not `run-10`, and a full stop may close a sentence. */
const AFTER = '(?![\\w-]|\\.\\w)';

function replaced(text: string, given: string, by: string): string {
  if (!isTelling(given)) return text;
  const folder = given.replace(/[\\/]+$/, '');
  const slashed = folder.replaceAll('\\', '/');
  // JSON writes a backslash of a Windows path twice, an address a slash for it and a space as %20
  const written = [...new Set([JSON.stringify(folder).slice(1, -1), folder, slashed, encodeURI(slashed)])];
  const plain = text.replace(new RegExp(`${BEFORE}(?:${written.map(literal).join('|')})${AFTER}`, 'gm'), () => by);
  // with its slashes encoded it is a value, and no path of the app
  const encoded = [...new Set([folder, slashed].map(encodeURIComponent))].map(literal).join('|');
  return plain.replace(new RegExp(`(?:${encoded})${AFTER}`, 'gi'), () => by);
}

/** The run folder as `.`, the home folder as `~`, and a project outside both as `[project]`. */
export function withoutMachinePaths(text: string, { runDirs, home, projects = [] }: MachinePlaces): string {
  const inside = [...new Set(runDirs)].reduce((rest, dir) => replaced(rest, dir, '.'), text);
  return [...new Set(projects)].reduce((rest, dir) => replaced(rest, dir, '[project]'), replaced(inside, home, '~'));
}
