import { resolve } from 'node:path';
import { explicitConfigFile, findConfig, loadConfigFile, type ConfigSearch, type ConfigSeams, type ResolvedConfig } from '@smokejumper/spec';
import type { Io } from './io';
import { plainLine } from './text';

export interface ProjectConfig {
  /** `--cwd` against the working directory: where the config is looked for, and what a "no config" message names */
  cwd: string;
  /** null: no config file there */
  config: ResolvedConfig | null;
  /** where the config was looked for and found, and why the lookup stopped when a safety rule said so: what `noConfigMessage` words */
  search: ConfigSearch;
}

/** What the helper reads of the machine: the io's own platform, environment and user id, over which a test lays its seams. */
type ProjectIo = Pick<Io, 'cwd' | 'invocation' | 'err' | 'env' | 'platform' | 'uid'>;

/**
 * The one place a command reads its config: it finds the file (`--config` names it and is never searched for; otherwise the working
 * directory first, then the folders up to the one that holds `.git`, `findConfig`), says which file it is about to run, and only then
 * loads it. It loads on every call, as the commands that read the config twice always did, and tells the invocation what it found:
 * `configFound` for the outcome, and the file in `configAnnounced` once, however many times it is loaded.
 *
 * The line `config: <path>` goes to stderr before the file runs, once per command line, and only for a file that was found above the
 * working directory (one the person did not point at, and that runs when any command is typed in a repository); `--quiet` hides the
 * line and nothing else, and a command with a run log records the file whatever the flags say. A file that was found and refused
 * (another user owns it) is a warning, and the command goes on with no config. Throws what loading throws, and records nothing then.
 */
export async function loadProjectConfig(io: ProjectIo, options: { config?: string | undefined; cwd?: string | undefined; quiet?: boolean | undefined }, seams: ConfigSeams = {}): Promise<ProjectConfig> {
  const cwd = resolve(io.cwd, options.cwd ?? '.');
  const search: ConfigSearch =
    options.config !== undefined
      ? { file: explicitConfigFile(cwd, options.config), found: 'flag', lookedUpTo: null }
      : await findConfig(cwd, { platform: io.platform, env: io.env, ...(io.uid === undefined ? {} : { uid: io.uid }), ...seams });
  const invocation = io.invocation;
  const refused = search.file === null && search.lookedUpTo !== null ? search.stopped : undefined;
  if (refused !== undefined && !(invocation?.configWarned.includes(refused) ?? false)) {
    invocation?.configWarned.push(refused);
    io.err(`warning: ${plainLine(refused)}\n`);
  }
  if (search.file !== null && search.found !== null && !(invocation?.configAnnounced.includes(search.file) ?? false)) {
    if (search.found === 'above' && options.quiet !== true) io.err(`config: ${plainLine(search.file)}\n`);
    invocation?.configAnnounced.push(search.file);
    invocation?.onConfigFile?.(search.file, search.found);
  }
  const config = search.file === null ? null : await loadConfigFile(search.file);
  if (invocation !== undefined) {
    invocation.configFound = config !== null;
    invocation.configLoads += 1;
  }
  return { cwd, config, search };
}

/** How a "no config" message ends: the way out, nothing, or where to run the command. */
export type NoConfigEnding = 'init' | 'none' | 'run-made-for';

/** The folders a lookup searched, as a sentence part: the working directory alone, or up to the folder that holds `.git`, and why it stopped. */
function searched(cwd: string, search: ConfigSearch | undefined): string {
  const upTo = search?.lookedUpTo ?? null;
  const where = upTo === null ? cwd : `${cwd} or in a folder above it up to ${upTo}, which holds .git`;
  // folder names and the reason may hold any character a folder can: one plain line (S16)
  return plainLine(search?.stopped === undefined ? where : `${where} (${search.stopped})`);
}

/**
 * The sentence every command says when no config file is found from `cwd`. With only the working directory searched it is the text
 * that tests and the skill pin; when the lookup went above it, the folders it searched are named, and when a safety rule stopped it,
 * the rule is too (`search` is what `loadProjectConfig` returned).
 */
export function noConfigMessage(cwd: string, ending: NoConfigEnding = 'init', search?: ConfigSearch): string {
  const head = 'no smokejumper.config.{ts,mts,mjs,js} found in';
  const where = searched(cwd, search);
  if (ending === 'none') return `${head} ${where}`;
  if (ending === 'run-made-for') return `${head} ${where}: run this command in the project the run was made for`;
  return `${head} ${where}. Create one with: smokejumper init`;
}
