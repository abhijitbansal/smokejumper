/**
 * `--cwd` and `--config` are options of the program, so Commander parses them after any command, and the option table of a command
 * does not list them. A hint adds them to each command it names, and that is right only for a command that uses them: `init`
 * writes its config into the working directory and exits 2 when given `--config`. What a command does with them is not in its
 * options, so it is listed here, with a reason for each command that does not take one, and `next-steps-carry.test.ts` fails when
 * a command of the program is in neither list.
 */
export type GlobalFlag = '--cwd' | '--config';

/** The commands (by path) that find the project's config through `--config` (`loadProjectConfig`, directly or by way of the runs folder). */
export const READS_CONFIG: ReadonlySet<string> = new Set([
  'auth from-chrome', 'auth login', 'crawl', 'impact', 'routes', 'run', 'ci', 'baseline', 'ignore', 'report', 'runs', 'review', 'analyze', 'compare', 'history', 'plan',
  'spec proposals', 'spec accept', 'comment',
]);

/** The commands that do not take `--config`: each says why, and no hint repeats it onto them. */
export const IGNORES_CONFIG: Readonly<Record<string, string>> = {
  init: 'it writes its config into the working directory, and exits 2 when given --config',
  'skills install': 'it copies files and reads no config',
  'skills status': 'it only compares files and reads no config',
  'logs list': 'it reads the tool\'s own log in the home folder, which no config names',
  'logs show': 'it reads the tool\'s own log in the home folder, which no config names',
};

/** The commands that do not take `--cwd`: each says why. Every other command works in the folder it names. */
export const IGNORES_CWD: Readonly<Record<string, string>> = {
  'logs list': 'it reads the tool\'s own log in the home folder, not a project',
  'logs show': 'it reads the tool\'s own log in the home folder, not a project',
};

/** Whether a hint may repeat the global option onto the command at `path`. A command that is in no list is given nothing it may refuse. */
export function takesGlobal(path: string, flag: GlobalFlag): boolean {
  return flag === '--cwd' ? !(path in IGNORES_CWD) : READS_CONFIG.has(path);
}
