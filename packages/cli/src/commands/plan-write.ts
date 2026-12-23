import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import type { DraftSpecResult } from '@smokejumper/ai';
import { REDACTED, redactText } from '@smokejumper/core';
import {
  appendSpecEntries,
  cleanMarkDetail,
  ConfigError,
  hasListedQuery,
  listSpecIds,
  readSpecFileBytes,
  serializeSpec,
  specEntry,
  specIdForRoute,
  withLegend,
  writeEntryMarks,
  writeMarks,
  type FieldMark,
  type SpecFrontmatter,
  type SpecMarks,
} from '@smokejumper/spec';
import { plainLine } from '../text';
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
  /** Who wrote the drafts, for their marks; `null` or absent: no name is known (a mark then reads "the planner model"). */
  who?: DraftWho | null;
  /** The day (`YYYY-MM-DD`) the marks name; absent: today, UTC. Callers that know the day of the evidence pass it. */
  day?: string;
}

/** The UTC day of now: the day a mark names when the caller gives none. */
export const todayUtc = (): string => new Date().toISOString().slice(0, 10);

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

/** The bytes of a spec file through the bounded reader (D424), `null` when there is none; one it refuses is a config error. */
async function readBytes(file: string): Promise<Buffer | null> {
  try {
    const read = await readSpecFileBytes(file);
    if ('refused' in read) throw new ConfigError(`${file} ${read.refused}`);
    return read.bytes;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * Why the `specs.yaml` of the folder cannot be read safely (a pipe, too large), or null. The commands that write specs ask
 * this first, before they visit a page or ask a model (D424).
 */
export async function specsYamlProblem(specsDir: string, root: string): Promise<string | null> {
  const file = join(specsDir, SPECS_YAML_FILE);
  try {
    const read = await readSpecFileBytes(file);
    return 'refused' in read ? `${relative(root, file).replaceAll('\\', '/')} ${read.refused}` : null;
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

/** Why a parameter of a page's query is not in the `url` of its draft: it holds a credential, or `crawl.excludeQuery` names it. */
export type QueryLeftOut = 'credential' | 'acting';

/** Whether `redactText` changes `text`, or it was masked before. */
const holdsMasked = (text: string): boolean => redactText(text) !== text || text.includes(REDACTED);

/**
 * Why one `name=value` of a query must not go into a spec, or null. A spec is committed to the user's repo, so a credential
 * is left out, and so is a value that was masked before: the mask in `url` would load another page. A run loads the `url`
 * of a spec whatever its query (D438), so a parameter that acts is left out too.
 */
function parameterLeftOut(parameter: string, page: URL, excludeQuery: readonly string[]): QueryLeftOut | null {
  if (hasListedQuery(new URL(`?${parameter}`, page), excludeQuery)) return 'acting';
  return holdsMasked(`?${parameter}`) ? 'credential' : null;
}

/**
 * The path and query of `page` as a spec may hold them, the parameters as the address writes them; null when no `url` can
 * hold them, because the path itself holds a credential. `leftOut` says why parameters are not in it.
 */
function specAddress(page: URL, excludeQuery: readonly string[]): { url: string | null; leftOut: QueryLeftOut[] } {
  const parameters = page.search.slice(1).split('&').filter((p) => p !== '');
  const judged = parameters.map((parameter) => ({ parameter, why: parameterLeftOut(parameter, page, excludeQuery) }));
  const kept = judged.filter((j) => j.why === null).map((j) => j.parameter);
  const leftOut = (['credential', 'acting'] as const).filter((why) => judged.some((j) => j.why === why));
  const url = kept.length === 0 ? page.pathname : `${page.pathname}?${kept.join('&')}`;
  return holdsMasked(url) ? { url: null, leftOut: ['credential'] } : { url, leftOut };
}

/**
 * `draft` with the address its page was read at, so that a run loads that page and not the one without its query: `url` is
 * the path of `pageAddress` and the parameters of its query that a spec may hold. A static route with none of them has no
 * `url`; a dynamic route, which needs one, has the path alone. `pageAddress` has the known secrets of the config masked
 * already.
 */
export function atPageAddress(draft: DraftSpecResult, pageAddress: string, excludeQuery: readonly string[]): { draft: DraftSpecResult; queryLeftOut: QueryLeftOut[] } {
  const page = new URL(pageAddress);
  if (page.search === '') return { draft, queryLeftOut: [] };
  const { url, leftOut } = specAddress(page, excludeQuery);
  const needsUrl = draft.frontmatter.url !== undefined;
  if (!needsUrl && (url === null || url === page.pathname)) return { draft, queryLeftOut: leftOut };
  return { draft: { ...draft, frontmatter: { ...draft.frontmatter, url: url ?? redactText(page.pathname) } }, queryLeftOut: leftOut };
}

/** The warnings of a draft whose `url` lost a parameter of its page's query. They name the route and never the query. */
export function queryLeftOutLines(route: string, leftOut: readonly QueryLeftOut[]): string {
  const which = { credential: 'that holds a credential', acting: 'that crawl.excludeQuery names' };
  return leftOut.map((why) => `warning: the url of the spec of ${plainLine(redactText(route))} leaves out a parameter of its page's query ${which[why]}\n`).join('');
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

/** Who wrote a draft, as the drafter of an answer names it (`plan --ingest`) or as the planner model is known (`plan`). */
export interface DraftWho {
  model?: string | undefined;
  harness?: string | undefined;
}

/** 80 (the length of a mark detail) less `, 2026-12-19` (12), rounded down: the name is cut first, so the day stays in the mark. */
const MAX_WHO_CHARS = 50;
/** The name in a mark when the caller knows none (a run's drafts, `plan` without a name to give). */
const UNNAMED_PLANNER = 'the planner model';
const UNNAMED_AGENT = 'an agent';

function whoText(who: DraftWho | null): string {
  if (who === null) return UNNAMED_PLANNER;
  const name = cleanMarkDetail(who.harness?.trim() || who.model?.trim() || UNNAMED_AGENT);
  return Array.from(name).slice(0, MAX_WHO_CHARS).join('').trimEnd() || UNNAMED_AGENT;
}

/**
 * The marks of a first draft (D351). `route`, `url` (a draft that has one), `sources` (not empty) and `status` come from
 * `plan`. A draft a model wrote has `purpose`, and `flows`, `invariants`, `summary`, `criticality` and `tags` that it has, marked
 * `from: ai (<who>, <day>)`; a skeleton's `purpose` is `from: plan skeleton`. A key the text does not carry gets no mark, because
 * `writeMarks` refuses a mark on a key that is not there.
 */
export function draftMarks(draft: DraftSpecResult, who: DraftWho | null, day: string): SpecMarks {
  const f = draft.frontmatter;
  const plan: FieldMark = { source: 'plan' };
  const ai: FieldMark = { source: 'ai', detail: `${whoText(who)}, ${day}` };
  const modelWrote = draft.drafted === 'model';
  return {
    route: plan,
    ...(f.url === undefined ? {} : { url: plan }),
    purpose: modelWrote ? ai : { source: 'plan skeleton' },
    ...(modelWrote && f.summary !== undefined ? { summary: ai } : {}),
    ...(modelWrote && f.criticality !== undefined ? { criticality: ai } : {}),
    ...(modelWrote && f.tags !== undefined && f.tags.length > 0 ? { tags: ai } : {}),
    ...(f.sources.length > 0 ? { sources: plan } : {}),
    ...(modelWrote && f.flows.length > 0 ? { flows: ai } : {}),
    ...(modelWrote && f.invariants.length > 0 ? { invariants: ai } : {}),
    status: plan,
  };
}

/** The text of the `.md` spec file of one draft, with the legend and the marks of `draftMarks`. */
export function draftText(baseURL: string, route: string, draft: DraftSpecResult, who: DraftWho | null, day: string): string {
  const frontmatter = draftFrontmatter(baseURL, route, draft);
  const file = 'draft.md'; // named in an error only, and a route may hold a credential
  const marked = writeMarks(serializeSpec(frontmatter, draft.body), 'md', draftMarks({ ...draft, frontmatter }, who, day), file);
  return withLegend(marked, 'md', file);
}

/** The entry of one draft in specs.yaml. */
export function draftEntry(baseURL: string, route: string, draft: DraftSpecResult): Record<string, unknown> {
  return specEntry(draftFrontmatter(baseURL, route, draft), draft.body);
}

export interface DraftEntry {
  id: string;
  route: string;
  draft: DraftSpecResult;
}

/**
 * The text of a specs.yaml with `entries` appended: each entry carries its marks, and the file has the legend once, first. An
 * entry of before is not marked (a file of 0.2 has none: its fields read as the user's, D350), and a file that has no legend
 * gets one here.
 * @throws SpecError when `existing` is not a specs file or an id is taken; SpecRefreshError when a comment would change the spec.
 */
export function appendDraftEntries(existing: string, entries: readonly DraftEntry[], baseURL: string, who: DraftWho | null, day: string, file: string): string {
  const appended = appendSpecEntries(
    existing,
    entries.map((e) => ({ id: e.id, entry: draftEntry(baseURL, e.route, e.draft) })),
    file,
  );
  // one pass for every entry: writeMarks entry by entry parsed and checked the growing file once per draft (D385)
  const marked = writeEntryMarks(
    appended,
    entries.map((e) => ({ id: e.id, marks: draftMarks({ ...e.draft, frontmatter: draftFrontmatter(baseURL, e.route, e.draft) }, who, day) })),
    file,
  );
  return withLegend(marked, 'yaml', file);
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
 * Every file it writes has the legend and the `from:` marks of `draftMarks` (D351).
 */
export async function writeDrafts(args: WriteDraftsArgs): Promise<WrittenDraft[]> {
  const { specsDir, root, baseURL, drafts, format } = args;
  const who = args.who ?? null;
  const day = args.day ?? todayUtc();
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
    const next = appendDraftEntries(snapshot.text ?? '', yamlDrafts, baseURL, who, day, shownFile);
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
        await writeFile(join(specsDir, `${id}.md`), draftText(baseURL, p.route, p.draft, who, day), { flag: 'wx' });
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
