import { resolve } from 'node:path';
import { loadConfig, type ResolvedConfig } from '@smokejumper/spec';
import type { Io } from './io';
import { plainLine } from './text';

export interface ProjectConfig {
  /** `--cwd` against the working directory: where the config is looked for, and what a "no config" message names */
  cwd: string;
  /** null: no config file there */
  config: ResolvedConfig | null;
}

/**
 * The one place a command reads its config (`loadConfig` with `--cwd` and `--config`). It loads on every call, as the commands
 * that read the config twice always did, and tells the invocation what it found: `configFound` for the outcome, and the file in
 * `configAnnounced` once, however many times it is loaded. A later change prints `config: <path>` where it pushes to that list.
 * Throws what `loadConfig` throws, and records nothing then.
 */
export async function loadProjectConfig(io: Pick<Io, 'cwd' | 'invocation'>, options: { config?: string | undefined; cwd?: string | undefined }): Promise<ProjectConfig> {
  const cwd = resolve(io.cwd, options.cwd ?? '.');
  const config = await loadConfig(cwd, options.config);
  const invocation = io.invocation;
  if (invocation !== undefined) {
    invocation.configFound = config !== null;
    invocation.configLoads += 1;
    if (config?.file != null && !invocation.configAnnounced.includes(config.file)) invocation.configAnnounced.push(config.file);
  }
  return { cwd, config };
}

/** How a "no config" message ends: the way out, nothing, or where to run the command. */
export type NoConfigEnding = 'init' | 'none' | 'run-made-for';

/** The sentence every command says when `cwd` holds no config file. The text is pinned by tests and by the skill. */
export function noConfigMessage(cwd: string, ending: NoConfigEnding = 'init'): string {
  const head = 'no smokejumper.config.{ts,mts,mjs,js} found in';
  if (ending === 'none') return `${head} ${cwd}`;
  if (ending === 'run-made-for') return `${head} ${plainLine(cwd)}: run this command in the project the run was made for`;
  return `${head} ${cwd}. Create one with: smokejumper init`;
}
