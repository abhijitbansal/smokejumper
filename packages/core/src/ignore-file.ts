// `smokejumper/ignore.json` (D413): the findings a person decided to live with. Read and written here and nowhere else.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { ConfigError, MAX_IGNORE_REASON } from '@smokejumper/spec';
import { z } from 'zod';

export const IGNORE_FILE = 'smokejumper/ignore.json';
export const MAX_IGNORE_ENTRIES = 2000;
/** The longest message an entry keeps: it is there for a person who reads the file. */
export const MAX_IGNORE_MESSAGE = 500;
const MAX_FILE_BYTES = 4 * 1024 * 1024;

const entrySchema = z
  .object({
    /** the `id` of the finding the entry was made from */
    id: z.string().regex(/^[0-9a-f]{12}$/, 'must be the 12 hex characters of a finding id'),
    scope: z.enum(['page', 'everywhere']),
    /** the fingerprint of the finding for `page`, its groupKey for `everywhere` */
    key: z.string().min(1).max(200),
    check: z.string().min(1).max(40),
    rule: z.string().min(1).max(200).optional(),
    route: z.string().min(1).max(2000).optional(),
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

/** The file with the entries added; an entry of an id that is there already is replaced. Nothing is changed in place. */
export function addIgnoreEntries(file: IgnoreFile | null, added: readonly IgnoreEntry[]): IgnoreFile {
  const entries = new Map((file?.entries ?? []).map((e) => [e.id, e]));
  for (const entry of added) entries.set(entry.id, entry);
  return { version: 1, entries: [...entries.values()].sort(byId) };
}

/** The file without the entries of the ids, and the ids it has no entry for. */
export function removeIgnoreEntries(file: IgnoreFile | null, ids: readonly string[]): { file: IgnoreFile; unknown: string[] } {
  const entries = file?.entries ?? [];
  const known = new Set(entries.map((e) => e.id));
  const gone = new Set(ids);
  return { file: { version: 1, entries: entries.filter((e) => !gone.has(e.id)) }, unknown: ids.filter((id) => !known.has(id)) };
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

/** Writes the file through a temporary one and a rename, inside the project only, and returns its path. */
export async function writeIgnoreFile(root: string, content: IgnoreFile): Promise<string> {
  const file = resolve(root, IGNORE_FILE);
  const dir = dirname(file);
  const checked = fileSchema.safeParse(content);
  if (!checked.success) throw new ConfigError(`${file} was not written: ${problemOf(checked.error)}`);
  await mkdir(dir, { recursive: true });
  await assertInside(root, dir, dir);
  const temp = join(dir, `.ignore-${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(temp, `${JSON.stringify(checked.data, null, 2)}\n`, { flag: 'wx' });
    await rename(temp, file);
  } catch (e) {
    await unlink(temp).catch(() => undefined);
    throw new ConfigError(`cannot write ${file}: ${(e as Error).message}`);
  }
  return file;
}
