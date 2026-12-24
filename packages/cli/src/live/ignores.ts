/**
 * Save and Undo of the live page (D413): `smokejumper/ignore.json`, written with the functions of `smokejumper ignore`, so the
 * same ids are taken, the same findings refused and the same limits hold. The file is read again before each write, and one
 * write waits for the other, so none is lost. The body is what a page sent: nothing of it is trusted.
 */
import { resolve } from 'node:path';
import { addIgnoreEntries, IGNORE_FILE, MAX_IGNORE_ENTRIES, entryRefusal, everywhereKeys, readIgnoreFile, redactText, removeIgnoreEntries, writeIgnoreFile, type Finding, type IgnoreEntry, type Report } from '@smokejumper/core';
import { ConfigError, MAX_IGNORE_REASON } from '@smokejumper/spec';
import { z } from 'zod';
import { entriesFor, reasonFits, type IgnoreRequest } from '../ignore-add';

/** One finding of the run that the file ignores from the next run, and the entry that does it. */
export interface Ignored {
  finding: string;
  entry: string;
  scope: IgnoreEntry['scope'];
  reason: string;
}

export interface IgnoreState {
  /** the full path of the file, whether or not it is there */
  file: string;
  ignored: Ignored[];
  saved?: number;
  removed?: number;
  /** said after an undo that took back more entries than the page named */
  note?: string;
}

/** An answer with its own words for the page: 400 for what was asked, 409 for a file that cannot be used. */
export class LiveRefusal extends Error {
  constructor(readonly status: 400 | 409, message: string) {
    super(message);
  }
}

export interface IgnoresInput {
  /** the folder of the config: where the file is */
  root: string;
  /** the redacted report of the run, whose findings are the only ones that can be named */
  report: Report;
  /** `<name>/<id>` or the folder of the run, for the messages */
  runRef: string;
  runDir: string;
  now?: () => Date;
}

export interface LiveIgnores {
  state(): Promise<IgnoreState>;
  /** the parsed body of a write */
  apply(body: unknown): Promise<IgnoreState>;
  /** resolves when no write is under way */
  settled(): Promise<void>;
}

const id = z.string().regex(/^[0-9a-f]{12}$/);
const bodySchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('save'), reason: z.string(), ignore: z.array(z.strictObject({ id, everywhere: z.boolean() })).min(1).max(MAX_IGNORE_ENTRIES) }),
  z.strictObject({ action: z.literal('undo'), entries: z.array(id).min(1).max(MAX_IGNORE_ENTRIES) }),
]);

/** The entries by the key a run matches them with, for one scope. */
function byKey(entries: readonly IgnoreEntry[], scope: IgnoreEntry['scope']): Map<string, IgnoreEntry[]> {
  const found = new Map<string, IgnoreEntry[]>();
  for (const entry of entries) if (entry.scope === scope) found.set(entry.key, [...(found.get(entry.key) ?? []), entry]);
  return found;
}

/** The entries that cover one finding in one scope, in the order of the file. */
interface Cover {
  finding: Finding;
  entries: IgnoreEntry[];
}

/** Which entries cover which finding of the run: matched as `applyIgnores` matches, and never one it would refuse. */
function coversOf(findings: readonly Finding[], entries: readonly IgnoreEntry[]): Cover[] {
  const page = byKey(entries, 'page');
  const everywhere = byKey(entries, 'everywhere');
  return findings.flatMap((finding) => {
    const applied = (named: readonly IgnoreEntry[] = []): IgnoreEntry[] => named.filter((entry) => entryRefusal(entry, finding) === null);
    const found = [applied(page.get(finding.fingerprint)), applied(everywhereKeys(finding).flatMap((key) => everywhere.get(key) ?? []))];
    return found.filter((covering) => covering.length > 0).map((covering) => ({ finding, entries: covering }));
  });
}

/**
 * Which findings of the run the next run will ignore: one item for each finding and scope, whatever number of entries cover it, so
 * the answer is never larger than the findings of the run times two. The entry it names is the first of them; undo takes back all.
 */
function ignoredOf(findings: readonly Finding[], entries: readonly IgnoreEntry[]): Ignored[] {
  return coversOf(findings, entries).map(({ finding, entries: covering }) => {
    const [first] = covering as [IgnoreEntry, ...IgnoreEntry[]];
    return { finding: finding.id, entry: first.id, scope: first.scope, reason: redactText(first.reason) };
  });
}

function requestsOf(ignore: ReadonlyArray<IgnoreRequest>): IgnoreRequest[] {
  const byId = new Map<string, IgnoreRequest>();
  for (const request of ignore) {
    const first = byId.get(request.id);
    if (first !== undefined && first.everywhere !== request.everywhere) throw new LiveRefusal(400, `${request.id} is chosen twice, for its own page and everywhere; choose once`);
    byId.set(request.id, request);
  }
  return [...byId.values()];
}

async function save(input: IgnoresInput, reason: string, ignore: ReadonlyArray<IgnoreRequest>): Promise<IgnoreState> {
  if (reason.trim() === '') throw new LiveRefusal(400, `A reason is required: say why, in one line of up to ${MAX_IGNORE_REASON} characters`);
  if (!reasonFits(reason)) throw new LiveRefusal(400, `The reason must be one line of 1 to ${MAX_IGNORE_REASON} characters`);
  const requests = requestsOf(ignore);
  const file = await readIgnoreFile(input.root);
  const made = entriesFor(requests, { report: input.report, run: input.runRef, reportFile: resolve(input.runDir, 'report.json'), reason, now: (input.now ?? (() => new Date()))() });
  if ('problems' in made) throw new LiveRefusal(400, [...made.problems.slice(0, 10), 'nothing was written'].join('\n'));
  const next = addIgnoreEntries(file, made.entries);
  const path = await writeIgnoreFile(input.root, next);
  return { file: path, saved: made.entries.length, ignored: ignoredOf(input.report.findings, next.entries) };
}

/**
 * Only an entry that covers a finding of this run can be taken back here: a page cannot empty the file of what it does not show.
 * An entry is taken back with every entry that covers a finding with it in the same scope (an accessibility finding is covered
 * by its new key and by its 0.4.0 key, D433), and with every entry of their scope and key: else the finding stays ignored by an
 * entry that the page did not show, and the page says it is not.
 */
async function undo(input: IgnoresInput, ids: readonly string[]): Promise<IgnoreState> {
  const file = await readIgnoreFile(input.root);
  const entries = file?.entries ?? [];
  const covers = coversOf(input.report.findings, entries);
  const covering = new Set(covers.flatMap((cover) => cover.entries.map((e) => e.id)));
  const wanted = new Set(ids);
  const unknown = [...wanted].filter((one) => !covering.has(one));
  if (unknown.length > 0) throw new LiveRefusal(400, `no entry for ${unknown.slice(0, 10).join(', ')} that covers a finding of this run; reload the page. Nothing was written`);
  const same = (e: IgnoreEntry): string => `${e.scope}\n${e.key}`;
  const beside = covers.filter((cover) => cover.entries.some((e) => wanted.has(e.id))).flatMap((cover) => cover.entries);
  const taken = new Set([...entries.filter((e) => wanted.has(e.id)), ...beside].map(same));
  const gone = entries.filter((e) => taken.has(same(e))).map((e) => e.id);
  const next = removeIgnoreEntries(file, gone).file;
  const path = await writeIgnoreFile(input.root, next);
  const more = gone.length - wanted.size;
  const note = more > 0 ? `${more} more ${more === 1 ? 'entry was' : 'entries were'} removed: ${more === 1 ? 'it covers' : 'they cover'} the same finding as the one you chose.` : undefined;
  return { file: path, removed: gone.length, ...(note === undefined ? {} : { note }), ignored: ignoredOf(input.report.findings, next.entries) };
}

/** A file that cannot be read or written is said in its own words, which name it; it is never overwritten. */
async function asRefusal<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (e instanceof ConfigError) throw new LiveRefusal(409, e.message);
    if (typeof code === 'string') throw new LiveRefusal(409, `the ignore file could not be written (${code})`);
    throw e;
  }
}

export function liveIgnores(input: IgnoresInput): LiveIgnores {
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(() => asRefusal(work));
    last = next.catch(() => undefined);
    return next;
  };
  return {
    state: () => asRefusal(async () => ({ file: resolve(input.root, IGNORE_FILE), ignored: ignoredOf(input.report.findings, (await readIgnoreFile(input.root))?.entries ?? []) })),
    apply: async (body) => {
      const parsed = bodySchema.safeParse(body);
      if (!parsed.success) throw new LiveRefusal(400, 'This is not a request the page makes. Nothing was written');
      const asked = parsed.data;
      return inTurn(() => (asked.action === 'save' ? save(input, asked.reason, asked.ignore) : undo(input, asked.entries)));
    },
    settled: async () => void (await last),
  };
}
