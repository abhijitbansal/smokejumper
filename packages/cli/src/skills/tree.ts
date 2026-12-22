import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPlainFile } from '../plain-file';

export const SKILL_MARKER_FILE = '.smokejumper-skill.json';

export interface SkillMarker {
  version: string;
  /** Hash of the bundled tree at `version`, over the `files` paths. */
  sha256: string;
  /** The bundled paths `sha256` covers. Absent in a marker an older build wrote: then it covers the whole folder. */
  files?: string[];
}

/** Path relative to the skill folder, `/` separators -> the file's bytes. Never holds SKILL_MARKER_FILE. */
export type SkillTree = ReadonlyMap<string, Buffer>;

const SKILL_ENTRY_FILE = 'SKILL.md';

/** Bytes with `\r\n` read as `\n`, so a Windows checkout compares and hashes like the bundled copy. */
export function normalizeLineEndings(bytes: Buffer): Buffer {
  return Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
}

export function sameContent(a: Buffer, b: Buffer): boolean {
  return normalizeLineEndings(a).equals(normalizeLineEndings(b));
}

export function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** sha256 (hex) of the `sha256sum` listing of the tree, one line per file sorted by path, `\r\n` read as `\n`. */
export function treeSha256(tree: SkillTree): string {
  const listing = [...tree.keys()]
    .sort()
    .map((path) => `${sha256Hex(normalizeLineEndings(tree.get(path)!))}  ${path}\n`)
    .join('');
  return sha256Hex(Buffer.from(listing, 'utf8'));
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Collects the regular files under `dir` into `into`. `ancestors` holds the real paths being walked, so a link loop ends. */
async function collect(dir: string, prefix: string, ancestors: Set<string>, into: Map<string, Buffer>): Promise<void> {
  const real = await realpath(dir);
  if (ancestors.has(real)) return;
  ancestors.add(real);
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    let info;
    try {
      info = await stat(path);
    } catch (error) {
      if (isMissing(error)) continue; // a dangling link
      throw error;
    }
    if (info.isDirectory()) await collect(path, relative, ancestors, into);
    else if (info.isFile() && relative !== SKILL_MARKER_FILE) into.set(relative, await readFile(path));
  }
  ancestors.delete(real);
}

/** Regular files under `dir`, recursive, links followed; null when `dir` is missing or not a directory. */
export async function readSkillTree(dir: string): Promise<SkillTree | null> {
  try {
    if (!(await stat(dir)).isDirectory()) return null;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  const files = new Map<string, Buffer>();
  await collect(dir, '', new Set(), files);
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The files of `tree` whose paths are in `paths`. */
export function subTree(tree: SkillTree, paths: readonly string[]): SkillTree {
  const wanted = new Set(paths);
  return new Map([...tree].filter(([path]) => wanted.has(path)));
}

const MARKER_MAX_BYTES = 64 * 1024;

/**
 * null when the file is missing, is a link or not a regular file (a named pipe), is over 64 KB, is not JSON, or lacks a string `version`
 * and a string `sha256` (F14: read as the marker of the commands is, by `readPlainFile`). `files` is kept only as a list of strings.
 */
export async function readMarker(dir: string): Promise<SkillMarker | null> {
  const file = await readPlainFile(join(dir, SKILL_MARKER_FILE), MARKER_MAX_BYTES);
  if (file.kind !== 'text') return null; // missing or refused: no marker
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.text);
  } catch {
    return null; // not JSON: no marker
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { version, sha256, files } = parsed as Record<string, unknown>;
  if (typeof version !== 'string' || typeof sha256 !== 'string') return null;
  const isPathList = Array.isArray(files) && files.every((path) => typeof path === 'string');
  return isPathList ? { version, sha256, files: files as string[] } : { version, sha256 };
}

/** `<package root>/skills`: the nearest ancestor of this module that holds a package.json, plus `skills`. The Claude Code commands sit beside it, in `<package root>/commands`. */
export function bundledSkillsDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, 'package.json'))) return join(dir, 'skills');
    const parent = dirname(dir);
    if (parent === dir) throw new Error('cannot find the smokejumper package root (no package.json above this module)');
    dir = parent;
  }
}

/** Each direct subfolder of `sourceDir` that holds SKILL.md, by folder name; an empty map when `sourceDir` is missing. */
export async function bundledSkills(sourceDir: string): Promise<Map<string, SkillTree>> {
  let names: string[];
  try {
    names = (await readdir(sourceDir)).sort();
  } catch (error) {
    if (isMissing(error)) return new Map();
    throw error;
  }
  const skills = new Map<string, SkillTree>();
  for (const name of names) {
    const skill = await readSkillTree(join(sourceDir, name));
    if (skill?.has(SKILL_ENTRY_FILE)) skills.set(name, skill);
  }
  return skills;
}
