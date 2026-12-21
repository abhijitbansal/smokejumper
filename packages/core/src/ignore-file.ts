// `smokejumper/ignore.json` (D413): the findings a person decided to live with. Read and written here and nowhere else.
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { ConfigError, MAX_IGNORE_REASON } from '@smokejumper/spec';
import { z } from 'zod';
import { capText } from './redact';

export const IGNORE_FILE = 'smokejumper/ignore.json';
export const MAX_IGNORE_ENTRIES = 2000;
/** The longest message an entry keeps: it is there for a person who reads the file. */
export const MAX_IGNORE_MESSAGE = 500;
export const MAX_IGNORE_ROUTE = 2000;
export const MAX_IGNORE_RULE = 200;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

// C0, DEL and the C1 controls, and the bidi controls: what a terminal or an editor acts on
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]+/g;
const BIDI_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/g;

/**
 * A text of a report as an entry keeps it: one line with no control or bidi character, redacted, and at most `max` characters,
 * the note of what was cut included (`capText` puts its note after the limit it is given).
 */
export function entryText(text: string, max: number): string {
  const line = text.replace(BIDI_CONTROLS, '').replace(CONTROLS, ' ');
  let room = max;
  let cut = capText(line, room);
  while (cut.length > max && room > 0) {
    room = Math.max(0, room - (cut.length - max));
    cut = capText(line, room);
  }
  return cut;
}

/** The rule id of a finding as an entry keeps it, or an empty text when it has none. */
export const entryRuleText = (ruleId: unknown): string => (typeof ruleId === 'string' ? entryText(ruleId, MAX_IGNORE_RULE) : '');

const entrySchema = z
  .object({
    /** the `id` of the finding the entry was made from */
    id: z.string().regex(/^[0-9a-f]{12}$/, 'must be the 12 hex characters of a finding id'),
    scope: z.enum(['page', 'everywhere']),
    /** the fingerprint of the finding for `page`, its groupKey for `everywhere` */
    key: z.string().min(1).max(200),
    check: z.string().min(1).max(40),
    rule: z.string().min(1).max(MAX_IGNORE_RULE).optional(),
    route: z.string().min(1).max(MAX_IGNORE_ROUTE).optional(),
    message: z.string().max(MAX_IGNORE_MESSAGE),
    reason: z
      .string()
      .max(MAX_IGNORE_REASON)
      .refine((v) => v.trim() !== '' && !/[\r\n]/.test(v), 'must say why, in one line'),
    addedAt: z.string().min(1).max(40),
  })
  .strict();

const fileSchema = z.object({ version: z.literal(1), entries: z.array(entrySchema).max(MAX_IGNORE_ENTRIES) }).strict();

export type IgnoreEntry = z.infer<typeof entrySchema>;
export type IgnoreFile = z.infer<typeof fileSchema>;

const byId = (a: IgnoreEntry, b: IgnoreEntry): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

interface Change {
  added: readonly IgnoreEntry[];
  removed: readonly string[];
}

/** What a file made by `addIgnoreEntries` or `removeIgnoreEntries` changed, so that the write can make that change to the file as it is then. */
const changes = new WeakMap<IgnoreFile, Change>();

function changedFile(file: IgnoreFile | null, { added, removed }: Change): IgnoreFile {
  const entries = new Map((file?.entries ?? []).map((e) => [e.id, e]));
  for (const id of removed) entries.delete(id);
  for (const entry of added) entries.set(entry.id, entry);
  return { version: 1, entries: [...entries.values()].sort(byId) };
}

/** The new file, which remembers its own change after those `before` already held. */
function recorded(before: IgnoreFile | null, change: Change): IgnoreFile {
  const after = changedFile(before, change);
  const earlier = (before === null ? undefined : changes.get(before)) ?? { added: [], removed: [] };
  const back = new Set(change.added.map((e) => e.id));
  const gone = new Set(change.removed);
  changes.set(after, {
    added: [...earlier.added.filter((e) => !gone.has(e.id)), ...change.added],
    removed: [...earlier.removed.filter((id) => !back.has(id)), ...change.removed],
  });
  return after;
}

/** The file with the entries added; an entry of an id that is there already is replaced. Nothing is changed in place. */
export function addIgnoreEntries(file: IgnoreFile | null, added: readonly IgnoreEntry[]): IgnoreFile {
  return recorded(file, { added, removed: [] });
}

/** The file without the entries of the ids, and the ids it has no entry for. */
export function removeIgnoreEntries(file: IgnoreFile | null, ids: readonly string[]): { file: IgnoreFile; unknown: string[] } {
  const known = new Set(file?.entries.map((e) => e.id));
  return { file: recorded(file, { added: [], removed: ids }), unknown: ids.filter((id) => !known.has(id)) };
}

function problemOf(error: z.ZodError): string {
  const problems = error.issues.slice(0, 5).map((issue) => {
    const at = issue.path.join('.');
    if (issue.code !== 'unrecognized_keys') return `${at || '(root)'}: ${issue.message}`;
    const accepted = Object.keys((at === '' ? fileSchema : entrySchema).shape).join(', ');
    return `unknown key ${issue.keys.map((k) => `"${k.slice(0, 60)}"`).join(', ')}${at === '' ? '' : ` in ${at}`}; accepted: ${accepted}`;
  });
  return problems.join('; ');
}

const isInside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

async function assertInside(root: string, path: string, file: string): Promise<void> {
  if (!isInside(await realpath(root), await realpath(path))) throw new ConfigError(`${file} leads outside the project (a symbolic link); it was not used`);
}

/** The ignore file of the project at `root`; null when there is none. A file that cannot be used is a `ConfigError` that names it. */
export async function readIgnoreFile(root: string): Promise<IgnoreFile | null> {
  const file = resolve(root, IGNORE_FILE);
  let text: string;
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new ConfigError(`${file} is not a regular file`);
    if (info.size > MAX_FILE_BYTES) throw new ConfigError(`${file} is larger than 4 MB`);
    await assertInside(root, file, file);
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e instanceof ConfigError ? e : new ConfigError(`cannot read ${file}: ${(e as Error).message}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ConfigError(`${file} is not JSON. Correct it, or delete it to ignore nothing`);
  }
  const parsed = fileSchema.safeParse(data);
  if (!parsed.success) throw new ConfigError(`${file} is not a valid ignore file: ${problemOf(parsed.error)}`);
  return parsed.data;
}

function checked(file: string, content: IgnoreFile): IgnoreFile {
  const parsed = fileSchema.safeParse(content);
  if (!parsed.success) throw new ConfigError(`${file} was not written: ${problemOf(parsed.error)}`);
  return parsed.data;
}

/**
 * The change of `content` made to the file as it is now, so that an entry another command wrote since `content` was read stays.
 * A linked file is replaced and never followed, so it is not read.
 */
async function withWhatIsThere(root: string, file: string, content: IgnoreFile): Promise<IgnoreFile> {
  const change = changes.get(content);
  if (change === undefined) return content;
  const info = await lstat(file).catch(() => null);
  return info?.isFile() ? changedFile(await readIgnoreFile(root), change) : content;
}

async function replaceFile(root: string, file: string, content: IgnoreFile): Promise<string> {
  const dir = dirname(file);
  const temp = join(dir, `.ignore-${randomBytes(6).toString('hex')}.tmp`);
  checked(file, content);
  try {
    await mkdir(dir, { recursive: true });
    await assertInside(root, dir, dir);
    const merged = checked(file, await withWhatIsThere(root, file, content));
    await writeFile(temp, `${JSON.stringify(merged, null, 2)}\n`, { flag: 'wx' });
    await rename(temp, file);
  } catch (e) {
    await unlink(temp).catch(() => undefined);
    throw e instanceof ConfigError ? e : new ConfigError(`cannot write ${file}: ${(e as Error).message}`);
  }
  return file;
}

/** The last write of each file, so that two writes of one process do not both read it before either has written. */
const writes = new Map<string, Promise<unknown>>();

/** Writes the file through a temporary one and a rename, inside the project only, and returns its path. */
export async function writeIgnoreFile(root: string, content: IgnoreFile): Promise<string> {
  const file = resolve(root, IGNORE_FILE);
  const before = writes.get(file) ?? Promise.resolve();
  const write = before.catch(() => undefined).then(() => replaceFile(root, file, content));
  writes.set(file, write);
  return write;
}
