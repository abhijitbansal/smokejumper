import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import type { DraftSpecResult } from '@smokejumper/ai';
import { redactText } from '@smokejumper/core';
import { appendSpecEntries, ConfigError, listSpecIds, serializeSpec, specEntry, specIdForRoute, type SpecFrontmatter } from '@smokejumper/spec';
import { draftSpecUrl } from './drafts';

export type DraftFormat = 'md' | 'yaml';

/** The file of a specs folder that `plan` appends its YAML drafts to. */
export const SPECS_YAML_FILE = 'specs.yaml';

export interface WriteDraftsArgs {
  specsDir: string;
  root: string;
  baseURL: string;
  drafts: Array<{ route: string; draft: DraftSpecResult }>;
  format?: DraftFormat;
}

/** `file` is named from `root`. */
export interface WrittenDraft {
  file: string;
  route: string;
  id: string;
  format: DraftFormat;
}

/** The file changed between the read and the write. A ConfigError, so `guarded` prints it and exits 2. */
export class SpecsFileChangedError extends ConfigError {
  readonly file: string;

  constructor(file: string) {
    super(`${file} changed while smokejumper was writing to it; nothing was written. Run the command again.`);
    this.name = 'SpecsFileChangedError';
    this.file = file;
  }
}

/** The text of a file as read, with its hash; `null` for both when the file does not exist. */
export interface SpecsYamlSnapshot {
  file: string;
  text: string | null;
  sha256: string | null;
}

const sha256Of = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

async function readBytes(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

export async function readSpecsYaml(file: string): Promise<SpecsYamlSnapshot> {
  const bytes = await readBytes(file);
  return bytes === null ? { file, text: null, sha256: null } : { file, text: bytes.toString('utf8'), sha256: sha256Of(bytes) };
}

/**
 * Replaces `snapshot.file` with `next` when the file still holds what was read: `next` goes to a temp file the loader
 * never reads, the file is read again and compared with the snapshot (`null`: it must still be absent), then the temp
 * file is renamed over it. The window between the comparison and the rename is accepted (D247). The temp file is
 * `.<file name>.<pid>.<uuid>.tmp` beside the file (a name the loader never reads), is created with `wx`, and takes the
 * permission bits of the file it replaces (`chmod`, because the `mode` option of `writeFile` is cut by the umask).
 * @throws SpecsFileChangedError when the file changed in between; nothing is written and the temp file is removed.
 */
export async function commitSpecsYaml(snapshot: SpecsYamlSnapshot, next: string): Promise<void> {
  const tmp = join(dirname(snapshot.file), `.${basename(snapshot.file)}.${process.pid}.${randomUUID()}.tmp`);
  await writeFile(tmp, next, { flag: 'wx' });
  try {
    const old = await stat(snapshot.file).catch((e: unknown) => {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    });
    if (old !== null) await chmod(tmp, old.mode & 0o7777);
    const now = await readBytes(snapshot.file);
    if ((now === null ? null : sha256Of(now)) !== snapshot.sha256) throw new SpecsFileChangedError(snapshot.file);
    await rename(tmp, snapshot.file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** A draft with flows is a `.md` file (a flow is long, and reads better as a file); one without is an entry of specs.yaml. */
export function draftFormat(draft: DraftSpecResult, format?: DraftFormat): DraftFormat {
  return format ?? (draft.frontmatter.flows.length > 0 ? 'md' : 'yaml');
}

/**
 * The frontmatter a draft is written with: the draft's own. A route that carries the base path runs where it was drafted
 * only with the url that is left of it (D228 (4), D230). A dynamic route already holds the concrete path it was read at
 * (`/app/products/7`): the base path comes off that, never off the pattern (`/products/[id]` is no page to load).
 */
export function draftFrontmatter(baseURL: string, route: string, draft: DraftSpecResult): SpecFrontmatter {
  const own = draft.frontmatter.url;
  const url = own === undefined ? draftSpecUrl(baseURL, route) : (draftSpecUrl(baseURL, own) ?? own);
  return url === undefined || url === own ? draft.frontmatter : { ...draft.frontmatter, url };
}

/** The text of the `.md` spec file of one draft. */
export function draftText(baseURL: string, route: string, draft: DraftSpecResult): string {
  return serializeSpec(draftFrontmatter(baseURL, route, draft), draft.body);
}

/** The entry of one draft in specs.yaml. */
export function draftEntry(baseURL: string, route: string, draft: DraftSpecResult): Record<string, unknown> {
  return specEntry(draftFrontmatter(baseURL, route, draft), draft.body);
}

/** How a draft is shown: a `.md` draft by its file, a YAML draft by its id in the file. */
export function draftLabel(written: WrittenDraft): string {
  return written.format === 'md' ? written.file : `${written.id} in ${written.file}`;
}

/**
 * Writes the drafts and returns them in the order of `args.drafts`. Ids come from the redacted route (the id is printed,
 * and a `;jsessionid=` in a route is a credential) and share one space with the ids already in `specsDir`: a `.md` file's
 * stem and the keys of every YAML file. A draft without flows (or every draft with `format: 'yaml'`) is appended to
 * `specsDir/specs.yaml`, all of them in one atomic write that is refused when the file changed since it was read; a draft
 * with flows (or every draft with `format: 'md'`) is a new `.md` file. The YAML write comes first, so a refused one writes
 * nothing at all. It never overwrites: a `.md` name that exists (or one made by a parallel run) is skipped for the next free one (D38).
 */
export async function writeDrafts(args: WriteDraftsArgs): Promise<WrittenDraft[]> {
  const { specsDir, root, baseURL, drafts, format } = args;
  await mkdir(specsDir, { recursive: true });
  const taken = await listSpecIds(specsDir);
  const specsFile = join(specsDir, SPECS_YAML_FILE);
  const shownFile = relative(root, specsFile);

  const planned = drafts.map(({ route, draft }) => {
    const id = specIdForRoute(redactText(route), taken);
    taken.add(id);
    return { route, draft, id, format: draftFormat(draft, format) };
  });

  const yamlDrafts = planned.filter((p) => p.format === 'yaml');
  if (yamlDrafts.length > 0) {
    const snapshot = await readSpecsYaml(specsFile);
    const next = appendSpecEntries(
      snapshot.text ?? '',
      yamlDrafts.map((p) => ({ id: p.id, entry: draftEntry(baseURL, p.route, p.draft) })),
      shownFile,
    );
    await commitSpecsYaml(snapshot, next);
  }

  const written: WrittenDraft[] = [];
  for (const p of planned) {
    if (p.format === 'yaml') {
      written.push({ file: shownFile, route: p.route, id: p.id, format: 'yaml' });
      continue;
    }
    let id = p.id;
    for (;;) {
      try {
        await writeFile(join(specsDir, `${id}.md`), draftText(baseURL, p.route, p.draft), { flag: 'wx' });
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        id = specIdForRoute(redactText(p.route), taken);
        taken.add(id);
      }
    }
    written.push({ file: relative(root, join(specsDir, `${id}.md`)), route: p.route, id, format: 'md' });
  }
  return written;
}
