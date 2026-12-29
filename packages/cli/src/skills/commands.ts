import { lstat, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readPlainFile } from '../plain-file';
import { removeFile, writeBytes } from './install';
import { linkAbove } from './linked';
import { normalizeLineEndings, sha256Hex } from './tree';

/**
 * The Claude Code commands (`commands/<name>.md` in the package) as files of the user's own `.claude/commands` folder,
 * named `smokejumper-<name>.md`. The folder is shared with the user, so one marker file there holds the hash of each file
 * written, and install touches only a file that the bundle names or that the marker names (design 2026-12-21-v0.4,
 * section 5; plan review 66).
 */
export const COMMANDS_FOLDER = '.claude/commands';
/** The lean reader of the economy level (`agents/<name>.md` in the package), a file of the user's own `.claude/agents` in the same way. */
export const AGENTS_FOLDER = '.claude/agents';
export const COMMANDS_MARKER_FILE = '.smokejumper.json';
/** Which of the two folders is meant; its marker holds the hashes under this key. */
export type FileKind = 'commands' | 'agents';
const FOLDER: Record<FileKind, string> = { commands: COMMANDS_FOLDER, agents: AGENTS_FOLDER };

const SOURCE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
/** A name the marker may hold: the only files that install ever removes. Never a path. */
const OURS = /^smokejumper-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** The largest marker that is read: it names a few files and a hash each. */
const MARKER_MAX_BYTES = 64 * 1024;

/** Installed file name (`smokejumper-qa.md`) to the bundled bytes. */
export type CommandBundle = ReadonlyMap<string, Buffer>;
export type CommandOutcome = 'installed' | 'updated' | 'unchanged' | 'skipped' | 'removed' | 'kept';
/** `edited`: the file changed since install wrote it. `not-ours`: it differs and no hash says we wrote it. */
/** `foreign-marker`: `.smokejumper.json` is not a marker of ours (a link, a file of the user's), so it was left. */
export type CommandSkip = 'edited' | 'not-ours' | 'linked' | 'not-a-file' | 'folder-linked' | 'foreign-marker';
export interface CommandResult {
  file: string;
  outcome: CommandOutcome;
  reason?: CommandSkip;
  /** For `folder-linked`: the folder of the project that is a link, relative to the root. */
  through?: string;
}
/** `linked`: `.claude` or `.claude/commands` is a link, so nothing was read. */
export type CommandState = 'current' | 'outdated' | 'modified' | 'missing' | 'obsolete' | 'linked';
export interface CommandStatus {
  file: string;
  state: CommandState;
  through?: string;
}
export interface CommandInstallOptions {
  root: string;
  force: boolean;
  dryRun: boolean;
  version: string;
  /** Folders of the project that are links (`linkedFolders`); under `.claude` or `.claude/commands` nothing is read or written. Absent for the home directory. */
  linked?: ReadonlySet<string>;
  /** Absent: the commands. */
  kind?: FileKind;
}

const hashOf = (bytes: Buffer): string => sha256Hex(normalizeLineEndings(bytes));
const byFile = (a: { file: string }, b: { file: string }): number => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** `smokejumper-<name>.md` to its bytes, for each `<name>.md` of `sourceDir`; empty when the folder is missing. */
export async function bundledCommands(sourceDir: string): Promise<Map<string, Buffer>> {
  let names: string[];
  try {
    names = (await readdir(sourceDir)).filter((name) => SOURCE_NAME.test(name)).sort();
  } catch (error) {
    if (isMissing(error)) return new Map();
    throw error;
  }
  const found = new Map<string, Buffer>();
  for (const name of names) {
    if ((await stat(join(sourceDir, name))).isFile()) found.set(`smokejumper-${name}`, await readFile(join(sourceDir, name)));
  }
  return found;
}

/**
 * The marker of the folder: `none` when there is no file, `foreign` when `.smokejumper.json` is there and is not a marker of
 * ours (a link, not a regular file, over the size limit, not JSON, or JSON with no object under the kind), else `ours` with the
 * hash of each file it says install wrote. A name that is not `smokejumper-<name>.md` or a hash that is not sha256 is dropped.
 */
interface Marker {
  kind: 'none' | 'foreign' | 'ours';
  hashes: Map<string, string>;
}

async function readMarker(dir: string, kind: FileKind): Promise<Marker> {
  const hashes = new Map<string, string>();
  const file = await readPlainFile(join(dir, COMMANDS_MARKER_FILE), MARKER_MAX_BYTES);
  if (file.kind === 'missing') return { kind: 'none', hashes };
  if (file.kind === 'refused') return { kind: 'foreign', hashes };
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.text);
  } catch {
    return { kind: 'foreign', hashes };
  }
  const files = (parsed as Partial<Record<FileKind, unknown>> | null)?.[kind];
  if (typeof files !== 'object' || files === null || Array.isArray(files)) return { kind: 'foreign', hashes };
  for (const [name, hash] of Object.entries(files)) {
    if (OURS.test(name) && typeof hash === 'string' && SHA256.test(hash)) hashes.set(name, hash);
  }
  return { kind: 'ours', hashes };
}

/** What is at a path. A `link` carries the hash of the file it shows, or null when it shows no regular file. */
type Seen = { kind: 'none' } | { kind: 'other' } | { kind: 'file'; hash: string } | { kind: 'link'; hash: string | null };

async function observe(path: string): Promise<Seen> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (isMissing(error)) return { kind: 'none' };
    throw error;
  }
  if (info.isSymbolicLink()) {
    try {
      return { kind: 'link', hash: (await stat(path)).isFile() ? hashOf(await readFile(path)) : null };
    } catch {
      return { kind: 'link', hash: null }; // a dangling link
    }
  }
  return info.isFile() ? { kind: 'file', hash: hashOf(await readFile(path)) } : { kind: 'other' };
}

interface Plan {
  outcome: CommandOutcome;
  reason?: CommandSkip;
  write: boolean;
  /** The hash to keep for the file in the marker; undefined keeps what the marker held. */
  record?: string;
}

/** What to do with one bundled file, from what is there, what the bundle holds and what the marker recorded. */
function decide(seen: Seen, bundled: string, recorded: string | undefined, force: boolean): Plan {
  if (seen.kind === 'none') return { outcome: 'installed', write: true, record: bundled };
  if (seen.kind === 'other') return { outcome: 'skipped', reason: 'not-a-file', write: false };
  if (seen.hash === bundled) return { outcome: 'unchanged', write: false, ...(seen.kind === 'file' ? { record: bundled } : {}) };
  if (seen.kind === 'link') {
    return force ? { outcome: 'updated', write: true, record: bundled } : { outcome: 'skipped', reason: 'linked', write: false };
  }
  if (recorded === seen.hash || force) return { outcome: 'updated', write: true, record: bundled };
  return { outcome: 'skipped', reason: recorded === undefined ? 'not-ours' : 'edited', write: false };
}

function sameHashes(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  return a.size === b.size && [...a].every(([file, hash]) => b.get(file) === hash);
}

async function writeMarker(dir: string, hashes: ReadonlyMap<string, string>, version: string, kind: FileKind): Promise<void> {
  const files = Object.fromEntries([...hashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  await writeBytes(dir, COMMANDS_MARKER_FILE, `${JSON.stringify({ version, [kind]: files }, null, 2)}\n`);
}

/** A file the marker names that the bundle no longer holds: removed when it is still what install wrote, else kept as the user's. */
async function retire(dir: string, file: string, recorded: string, dryRun: boolean): Promise<CommandResult | null> {
  const seen = await observe(join(dir, file));
  if (seen.kind === 'none') return null;
  if (seen.kind !== 'file' || seen.hash !== recorded) return { file, outcome: 'kept' };
  if (!dryRun) await removeFile(join(dir, file), dir);
  return { file, outcome: 'removed' };
}

/**
 * Writes the bundled commands into `<root>/.claude/commands` (`kind: 'agents'`: the bundled agents into `.claude/agents`). An unedited older copy is updated, an edited one skipped
 * (a file with no hash that differs counts as one, `not-ours`), a link never written through, and a file the marker names
 * that the bundle dropped is removed only when unedited. `force` replaces an edited file or a link, never removes one.
 * When `.claude` or `.claude/commands` of the project is a link (`options.linked`), nothing is read, written or removed, `force` included.
 * A package with no command does nothing: a missing folder is not "no longer shipped". Writes nothing when `dryRun`.
 */
export async function installCommands(bundle: CommandBundle, options: CommandInstallOptions): Promise<CommandResult[]> {
  if (bundle.size === 0) return [];
  const kind = options.kind ?? 'commands';
  const through = linkAbove(options.linked, FOLDER[kind]);
  if (through !== null) return [...bundle.keys()].sort().map((file): CommandResult => ({ file, outcome: 'skipped', reason: 'folder-linked', through }));
  const dir = join(options.root, FOLDER[kind]);
  const found = await readMarker(dir, kind);
  const recorded = found.hashes;
  const next = new Map(recorded);
  const results: CommandResult[] = [];
  for (const [file, bytes] of bundle) {
    const plan = decide(await observe(join(dir, file)), hashOf(bytes), recorded.get(file), options.force);
    if (plan.write && !options.dryRun) await writeBytes(dir, file, bytes);
    if (plan.record !== undefined) next.set(file, plan.record);
    results.push({ file, outcome: plan.outcome, ...(plan.reason === undefined ? {} : { reason: plan.reason }) });
  }
  for (const [file, hash] of recorded) {
    if (bundle.has(file)) continue;
    const gone = await retire(dir, file, hash, options.dryRun);
    next.delete(file);
    if (gone !== null) results.push(gone);
  }
  results.sort(byFile);
  if (sameHashes(recorded, next)) return results;
  // A `.smokejumper.json` that is not ours is the user's: left, and said so, unless `force`.
  if (found.kind === 'foreign' && !options.force) return [...results, { file: COMMANDS_MARKER_FILE, outcome: 'skipped', reason: 'foreign-marker' }];
  if (!options.dryRun) await writeMarker(dir, next, options.version, kind);
  return results;
}

/** Where each bundled command stands, then the files the marker names that the bundle dropped and that still exist (`obsolete`). A link to a file is read through; a linked folder of the project is not read. */
export async function commandStatus(bundle: CommandBundle, options: { root: string; linked?: ReadonlySet<string>; kind?: FileKind }): Promise<CommandStatus[]> {
  if (bundle.size === 0) return [];
  const kind = options.kind ?? 'commands';
  const through = linkAbove(options.linked, FOLDER[kind]);
  if (through !== null) return [...bundle.keys()].sort().map((file): CommandStatus => ({ file, state: 'linked', through }));
  const dir = join(options.root, FOLDER[kind]);
  const recorded = (await readMarker(dir, kind)).hashes;
  const rows: CommandStatus[] = [];
  for (const [file, bytes] of bundle) {
    const seen = await observe(join(dir, file));
    const bundled = hashOf(bytes);
    let state: CommandState;
    if (seen.kind === 'none') state = 'missing';
    else if (seen.kind === 'other') state = 'modified';
    else if (seen.hash === bundled) state = 'current';
    else state = seen.kind === 'file' && recorded.get(file) === seen.hash ? 'outdated' : 'modified';
    rows.push({ file, state });
  }
  for (const file of recorded.keys()) {
    if (!bundle.has(file) && (await observe(join(dir, file))).kind !== 'none') rows.push({ file, state: 'obsolete' });
  }
  return rows.sort(byFile);
}
