/**
 * Save and Undo of the live page (D413): `smokejumper/ignore.json`, written with the functions of `smokejumper ignore`, so the
 * same ids are taken, the same findings refused and the same limits hold. The file is read again before each write, and one
 * write waits for the other, so none is lost. The body is what a page sent: nothing of it is trusted.
 */
import { resolve } from 'node:path';
import { addIgnoreEntries, IGNORE_FILE, MAX_IGNORE_ENTRIES, neverIgnored, readIgnoreFile, redactText, removeIgnoreEntries, writeIgnoreFile, type Finding, type IgnoreEntry, type Report } from '@smokejumper/core';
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

/** Which findings of the run the next run will ignore: matched as `applyIgnores` matches, and never one it would refuse. */
function ignoredOf(findings: readonly Finding[], entries: readonly IgnoreEntry[]): Ignored[] {
  const page = byKey(entries, 'page');
  const everywhere = byKey(entries, 'everywhere');
  return findings.flatMap((finding) => {
    const covering = [
      ...(neverIgnored(finding, false) === null ? (page.get(finding.fingerprint) ?? []) : []),
      ...(neverIgnored(finding, true) === null ? (everywhere.get(finding.groupKey ?? '') ?? []) : []),
    ];
    return covering.map((entry) => ({ finding: finding.id, entry: entry.id, scope: entry.scope, reason: redactText(entry.reason) }));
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

/** Only an entry that covers a finding of this run can be taken back here: a page cannot empty the file of what it does not show. */
async function undo(input: IgnoresInput, ids: readonly string[]): Promise<IgnoreState> {
  const file = await readIgnoreFile(input.root);
  const shown = new Set(ignoredOf(input.report.findings, file?.entries ?? []).map((i) => i.entry));
  const wanted = [...new Set(ids)];
  const unknown = wanted.filter((one) => !shown.has(one));
  if (unknown.length > 0) throw new LiveRefusal(400, `no entry for ${unknown.slice(0, 10).join(', ')} that covers a finding of this run; reload the page. Nothing was written`);
  const next = removeIgnoreEntries(file, wanted).file;
  const path = await writeIgnoreFile(input.root, next);
  return { file: path, removed: wanted.length, ignored: ignoredOf(input.report.findings, next.entries) };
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
