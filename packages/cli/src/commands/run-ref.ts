import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { RUN_ID_PATTERN, runNameProblem } from '@smokejumper/core';
import { LeftoverConfigError } from '@smokejumper/spec';
import type { Io } from '../io';
import { readPlainFile } from '../plain-file';
import { loadProjectConfig } from '../project-config';
import { useConfig, type Session } from '../session';
import { plainLine } from '../text';
import { runIdHostEnv } from './run-name';
import type { GlobalOptions } from './shared';

export type RunRef =
  | { kind: 'latest' }
  | { kind: 'id'; id: string }
  | { kind: 'group'; name: string }
  | { kind: 'group-run'; name: string; id: string }
  | { kind: 'dir'; path: string }
  | { kind: 'unknown' };

const RECENT_SHOWN = 5;
const POINTER_FILE = 'latest.txt';

const isRunName = (name: string): boolean => runNameProblem(name) === null;

/** Pure. Tried in this order: undefined or 'latest'; a run id; `<name>/<id>`; a run name; a path ('.', '..', absolute, or holding '/' or path.sep); else unknown. */
export function parseRunRef(ref: string | undefined): RunRef {
  if (ref === undefined || ref === 'latest') return { kind: 'latest' };
  if (RUN_ID_PATTERN.test(ref)) return { kind: 'id', id: ref };
  const slash = ref.indexOf('/');
  if (slash > 0) {
    const name = ref.slice(0, slash);
    const id = ref.slice(slash + 1);
    if (isRunName(name) && RUN_ID_PATTERN.test(id)) return { kind: 'group-run', name, id };
  }
  if (isRunName(ref)) return { kind: 'group', name: ref };
  if (ref === '.' || ref === '..' || isAbsolute(ref) || ref.includes('/') || ref.includes(sep)) return { kind: 'dir', path: ref };
  return { kind: 'unknown' };
}

export interface RunLocation {
  id: string;
  name: string | null;
  ref: string;
  dir: string;
}

const runLocation = (runsDir: string, name: string | null, id: string): RunLocation =>
  name === null ? { id, name, ref: id, dir: join(runsDir, id) } : { id, name, ref: `${name}/${id}`, dir: join(runsDir, name, id) };

/** Newest first: id descending, then unnamed before named, then name ascending. */
function newestFirst(a: RunLocation, b: RunLocation): number {
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  if (a.name === b.name) return 0;
  if (a.name === null) return -1;
  if (b.name === null) return 1;
  return a.name < b.name ? -1 : 1;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function realChildDirectories(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

/**
 * The runs under runsDir, newest first. Real directories only (a symbolic link is skipped): a top-level one named like a
 * run id is an unnamed run; one with a valid run name is a group, and its child directories named like a run id are its
 * runs. With `file`, only runs whose directory holds it.
 */
export async function scanRuns(runsDir: string, file?: string): Promise<RunLocation[]> {
  const found: RunLocation[] = [];
  for (const top of await realChildDirectories(runsDir)) {
    if (RUN_ID_PATTERN.test(top)) found.push(runLocation(runsDir, null, top));
    else if (isRunName(top)) {
      for (const child of await realChildDirectories(join(runsDir, top))) {
        if (RUN_ID_PATTERN.test(child)) found.push(runLocation(runsDir, top, child));
      }
    }
  }
  const kept = file === undefined ? found : (await Promise.all(found.map(async (run) => ((await isFile(join(run.dir, file))) ? run : null)))).filter((run): run is RunLocation => run !== null);
  return kept.sort(newestFirst);
}

export type RunLookup =
  | { ok: true; runsDir: string; dir: string; id: string | null; name: string | null; ref: string | null }
  | { ok: false; message: string };

interface Context {
  runsDir: string;
  cwd: string;
  file: string;
}

const fail = (message: string): RunLookup => ({ ok: false, message });

async function recentRuns({ runsDir, file }: Context): Promise<string> {
  const refs = (await scanRuns(runsDir, file)).slice(0, RECENT_SHOWN).map((r) => r.ref);
  return refs.join(', ') || '(none)';
}

async function unknownRun(ctx: Context, ref: string): Promise<RunLookup> {
  return fail(`unknown run "${plainLine(ref)}" in ${plainLine(ctx.runsDir)}. Most recent runs: ${await recentRuns(ctx)}`);
}

async function notAPointer(ctx: Context, pointer: string): Promise<RunLookup> {
  return fail(`${plainLine(pointer)} does not name a run (expected <id> or <name>/<id>). Most recent runs: ${await recentRuns(ctx)}`);
}

const leadsOutside = (ctx: Context, ref: string): RunLookup =>
  fail(`run "${plainLine(ref)}" leads outside the runs directory ${plainLine(ctx.runsDir)} (a symbolic link); it was not read`);

/** Whether a directory entry (a real one or a symbolic link, even a dangling one) is there. */
async function entryExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/** 'inside' when `path` is a directory whose real path is inside the real path of runsDir; the real paths are used for this check only. */
async function containment(runsDir: string, path: string): Promise<'inside' | 'outside' | 'not-a-directory'> {
  let real: string;
  let realRoot: string;
  try {
    real = await realpath(path);
    realRoot = await realpath(runsDir);
  } catch {
    return 'outside'; // a dangling link, or a loop: nothing to prove it is inside
  }
  const rel = relative(realRoot, real);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return 'outside';
  try {
    return (await stat(real)).isDirectory() ? 'inside' : 'not-a-directory';
  } catch {
    return 'not-a-directory';
  }
}

/** The run `name`/`id` (or `id` when name is null) that was named by `ref`. Folders that exist are checked before anything under them is read. */
async function lookupRun(ctx: Context, name: string | null, id: string, ref: string): Promise<RunLookup> {
  const folders = name === null ? [join(ctx.runsDir, id)] : [join(ctx.runsDir, name), join(ctx.runsDir, name, id)];
  for (const folder of folders) {
    if (!(await entryExists(folder))) return unknownRun(ctx, ref);
    const state = await containment(ctx.runsDir, folder);
    if (state === 'outside') return leadsOutside(ctx, ref);
    if (state === 'not-a-directory') return unknownRun(ctx, ref);
  }
  const { dir } = runLocation(ctx.runsDir, name, id);
  if (!(await isFile(join(dir, ctx.file)))) return fail(`run "${plainLine(ref)}" has no ${ctx.file}. Most recent runs: ${await recentRuns(ctx)}`);
  return { ok: true, runsDir: ctx.runsDir, dir, id, name, ref: name === null ? id : `${name}/${id}` };
}

/** A bare id: `<runsDir>/<id>` when that folder exists, else the group that holds it. */
async function lookupId(ctx: Context, id: string): Promise<RunLookup> {
  if (await entryExists(join(ctx.runsDir, id))) return lookupRun(ctx, null, id, id);
  const holders = (await scanRuns(ctx.runsDir)).filter((r) => r.id === id && r.name !== null);
  const [only, second] = holders;
  if (only === undefined) return unknownRun(ctx, id);
  if (second !== undefined) return fail(`run id "${id}" is in more than one group: ${holders.map((r) => r.ref).join(', ')}. Name one of them`);
  return lookupRun(ctx, only.name, id, only.ref);
}

/** The longest `latest.txt` that is read: a run reference is a group name and a run id. */
const POINTER_MAX_BYTES = 4096;

/**
 * The content of a pointer file, trimmed; null when the file is not there, and '' when it cannot be read or is refused (it
 * then names no run). Read as the run reader reads a file: a regular file, never a link, with a size limit (S17).
 */
async function readPointer(path: string): Promise<string | null> {
  const file = await readPlainFile(path, POINTER_MAX_BYTES);
  if (file.kind === 'missing') return null;
  return file.kind === 'text' ? file.text.trim() : '';
}

async function lookupLatest(ctx: Context): Promise<RunLookup> {
  const withFile = await scanRuns(ctx.runsDir, ctx.file);
  const newest = withFile[0];
  if (newest === undefined) return fail(`no runs found in ${ctx.runsDir}. Run smokejumper crawl or run first.`);
  const pointer = join(ctx.runsDir, POINTER_FILE);
  const text = await readPointer(pointer);
  if (text === null) return lookupRun(ctx, newest.name, newest.id, newest.ref);
  const named = parseRunRef(text);
  if (named.kind === 'id') return lookupId(ctx, named.id);
  if (named.kind === 'group-run') return lookupRun(ctx, named.name, named.id, text);
  return notAPointer(ctx, pointer);
}

async function lookupGroup(ctx: Context, name: string): Promise<RunLookup> {
  const folder = join(ctx.runsDir, name);
  if (!(await entryExists(folder))) return unknownRun(ctx, name);
  const state = await containment(ctx.runsDir, folder);
  if (state === 'outside') return leadsOutside(ctx, name);
  if (state === 'not-a-directory') return unknownRun(ctx, name);
  const pointer = join(folder, POINTER_FILE);
  const text = await readPointer(pointer);
  if (text !== null) {
    const named = parseRunRef(text);
    return named.kind === 'id' ? lookupRun(ctx, name, named.id, `${name}/${named.id}`) : notAPointer(ctx, pointer);
  }
  const newest = (await scanRuns(ctx.runsDir, ctx.file)).find((r) => r.name === name) ?? (await scanRuns(ctx.runsDir)).find((r) => r.name === name);
  return newest === undefined ? unknownRun(ctx, name) : lookupRun(ctx, name, newest.id, newest.ref);
}

/** The run id and group name of a path that is lexically `<runsDir>/<id>` or `<runsDir>/<name>/<id>`; nulls for any other path. */
function placeInRuns(runsDir: string, dir: string): { id: string | null; name: string | null; ref: string | null } {
  const rel = relative(resolve(runsDir), dir);
  const parts = rel.split(sep);
  const [first, second] = parts;
  if (parts.length === 1 && first !== undefined && RUN_ID_PATTERN.test(first)) return { id: first, name: null, ref: first };
  if (parts.length === 2 && first !== undefined && second !== undefined && isRunName(first) && RUN_ID_PATTERN.test(second)) return { id: second, name: first, ref: `${first}/${second}` };
  return { id: null, name: null, ref: null };
}

async function lookupDirectory(ctx: Context, path: string): Promise<RunLookup> {
  const dir = resolve(ctx.cwd, path);
  if (!(await isFile(join(dir, ctx.file)))) return fail(`no ${ctx.file} in ${plainLine(dir)}`);
  return { ok: true, runsDir: ctx.runsDir, dir, ...placeInRuns(ctx.runsDir, dir) };
}

/**
 * The run a command works on. A reference found by a lookup (`latest`, an id, `<name>`, `<name>/<id>`, or what a
 * `latest.txt` holds) is searched in `runsDir` and must stay inside it, symbolic links included; a typed directory is
 * used where it is (D233). A run counts when its directory holds `file`. The `dir` returned is the lexical path.
 */
export async function resolveRunRef(input: { runsDir: string; cwd: string; ref: string | undefined; file: string }): Promise<RunLookup> {
  const ctx: Context = { runsDir: input.runsDir, cwd: input.cwd, file: input.file };
  const parsed = parseRunRef(input.ref);
  switch (parsed.kind) {
    case 'latest':
      return lookupLatest(ctx);
    case 'id':
      return lookupId(ctx, parsed.id);
    case 'group':
      return lookupGroup(ctx, parsed.name);
    case 'group-run':
      return lookupRun(ctx, parsed.name, parsed.id, `${parsed.name}/${parsed.id}`);
    case 'dir':
      return lookupDirectory(ctx, parsed.path);
    case 'unknown':
      return unknownRun(ctx, input.ref ?? '');
  }
}

/**
 * The config's runsDir, or `.smokejumper/runs` under the working directory when there is no config. With a `session` (the run
 * log of the command) the config's secrets and `logs.keep` are given to it here: this is the first place `review` and `analyze`
 * read the config, on every path of them.
 */
export async function runsDirOf(io: Io, options: GlobalOptions, session?: Session): Promise<string> {
  const { cwd, config } = await loadProjectConfig(io, options);
  if (config) useConfig(session, config, io.env);
  return config ? resolve(config.root, config.runsDir) : resolve(cwd, '.smokejumper/runs');
}

/**
 * The single resolver of `report`, `review` and the commands after them: the run a typed reference names. A typed
 * directory is read where it is, so a config that cannot be loaded does not stop it (0.1.0 `review <dir>` never read the
 * config); the runs directory then only tells whether the directory lies in the runs layout, and falls back to the default.
 */
export async function resolveRunArg(io: Io, options: GlobalOptions, ref: string | undefined, file: string, session?: Session): Promise<RunLookup> {
  const cwd = resolve(io.cwd, options.cwd ?? '.');
  let runsDir: string;
  try {
    runsDir = await runsDirOf(io, options, session);
  } catch (e) {
    // a bad SMOKEJUMPER_RUN_ID_HOST is the user's mistake in the environment, not a config that cannot be loaded: it is refused for a typed directory too (D374 (3))
    // a leftover code config stops every command that reads a config (D428): going on would lose its settings unseen
    if (e instanceof LeftoverConfigError || parseRunRef(ref).kind !== 'dir' || 'error' in runIdHostEnv(io.env)) throw e;
    runsDir = resolve(cwd, '.smokejumper/runs');
  }
  return resolveRunRef({ runsDir, cwd, ref, file });
}
