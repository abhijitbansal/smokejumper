import { resolve } from 'node:path';
import { explicitConfigFile, findConfig, loadConfigFile, type ConfigSearch, type ConfigSeams, type ResolvedConfig } from '@smokejumper/spec';
import type { Io } from './io';
import { credentialSecrets } from './log/secrets';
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
 * directory first, then the folders up to the one that holds `.git`, `findConfig`), says which file it is about to read, and only then
 * loads it. It loads on every call, as the commands that read the config twice always did, and tells the invocation what it found:
 * `configFound` for the outcome, and the file in `configAnnounced` once, however many times it is loaded.
 *
 * The line `config: <path>` goes to stderr before the file is read, once per command line, and only for a file that was found above
 * the working directory (one the person did not point at, whose settings apply to any command typed below it); `--quiet` hides the
 * line and nothing else, and a command with a run log records the file whatever the flags say. A file that was found and refused
 * (another user owns it) is a warning, and the command goes on with no config. A command that cannot go on without one and ends
 * with the `'init'` form of the "no config" error (`noConfigMessage`) passes `needed`: it prints no warning, because that error says
 * the same, way out included. The `'none'` and `'run-made-for'` endings have no way out, so their commands keep the warning. Throws
 * what loading throws, and records nothing then.
 */
export async function loadProjectConfig(
  io: ProjectIo,
  options: { config?: string | undefined; cwd?: string | undefined; quiet?: boolean | undefined; needed?: boolean | undefined },
  seams: ConfigSeams = {},
): Promise<ProjectConfig> {
  const cwd = resolve(io.cwd, options.cwd ?? '.');
  const search: ConfigSearch =
    options.config !== undefined
      ? { file: await explicitConfigFile(cwd, options.config), found: 'flag', lookedUpTo: null }
      : await findConfig(cwd, { platform: io.platform, env: io.env, ...(io.uid === undefined ? {} : { uid: io.uid }), ...seams });
  const invocation = io.invocation;
  // a command that ends with the "no config" error (`needed`) says the reason there, once: the error holds the same sentence (R12)
  const stopped = options.needed === true ? undefined : stopWarning(cwd, search);
  if (stopped !== undefined && !(invocation?.configWarned.includes(stopped) ?? false)) {
    invocation?.configWarned.push(stopped);
    io.err(`warning: ${stopped}\n`);
  }
  if (search.file !== null && search.found !== null && !(invocation?.configAnnounced.includes(search.file) ?? false)) {
    if (search.found === 'above' && options.quiet !== true) io.err(`config: ${plainLine(search.file)}\n`);
    invocation?.configAnnounced.push(search.file);
    invocation?.onConfigFile?.(search.file, search.found);
  }
  const config = search.file === null ? null : await loadConfigFile(search.file, io.env);
  if (invocation !== undefined) {
    invocation.configFound = config !== null;
    invocation.configLoads += 1;
    // only what a name or a place says is a secret: the value of an ordinary header is often a word of a folder or an address,
    // and masking it would take that out of a path the person has to use
    if (config !== null) invocation.secrets.push(...credentialSecrets(config, io.env));
  }
  return { cwd, config, search };
}

/** What a stopped lookup tells the person to do: the config is probably there, and a rule kept the command from taking it (F10). */
const WAY_OUT = 'Run it from the project root, or pass --config <path>';

/**
 * The warning of a lookup that a safety rule stopped, as one plain line, or undefined when none did (nothing was stopped, or the
 * file was named with `--config`): the folder and the reason, and the way out. A walk that never began names the folder searched.
 */
function stopWarning(cwd: string, search: ConfigSearch): string | undefined {
  if (search.file !== null || search.stopped === undefined) return undefined;
  const what = search.lookedUpTo === null ? `${search.stopped} (only ${cwd} was searched)` : search.stopped;
  return plainLine(`${what}. ${WAY_OUT}`);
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
  const head = 'no smokejumper.config.yaml found in';
  const where = searched(cwd, search);
  if (ending === 'none') return `${head} ${where}`;
  if (ending === 'run-made-for') return `${head} ${where}: run this command in the project the run was made for`;
  // a lookup that a rule stopped may have missed a config that exists: `init` would make a second one (F10)
  return `${head} ${where}. ${search?.stopped === undefined ? 'Create one with: smokejumper init' : WAY_OUT}`;
}
