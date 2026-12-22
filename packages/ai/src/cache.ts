import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { summarizeIssues } from './json';
import { CacheEntrySchema, CacheFileSchema, type CacheEntry, type CacheFile } from './schemas';

/** A committed cache file that cannot be used: a config error, never silently discarded. */
export class CacheError extends Error {
  readonly file: string;

  constructor(file: string, message: string) {
    super(`${file}: ${message}`);
    this.name = 'CacheError';
    this.file = file;
  }
}

/** Whether an entry must not go into the file. */
type Refuses = (entry: CacheEntry) => boolean;

/** First 16 hex of sha256(route NUL flowId NUL stepIndex NUL stepText). `expect` uses index steps.length. */
export function cacheKey(route: string, flowId: string, stepIndex: number, stepText: string): string {
  return createHash('sha256').update([route, flowId, String(stepIndex), stepText].join('\u0000')).digest('hex').slice(0, 16);
}

/**
 * The action cache of one spec: `<dir>/<specId>.json`, committed so CI replays are deterministic and
 * reviewable. Saving writes only when the content changed, in one canonical form (keys sorted at
 * every level, 2-space indent, trailing newline) through a temp file and a rename, so a replay that
 * learned nothing leaves the file, and the PR diff, untouched.
 */
export class ActionCache {
  readonly file: string;
  readonly specId: string;
  readonly route: string;
  /** Set when the file on disk was written for another spec or route; the cache then starts empty. */
  readonly warnings: readonly string[];
  readonly #entries: Map<string, CacheEntry>;
  #saved: string;
  #refuses: Refuses = () => false;

  private constructor(file: string, specId: string, route: string, entries: Map<string, CacheEntry>, saved: string | null, warnings: string[]) {
    this.file = file;
    this.specId = specId;
    this.route = route;
    this.#entries = entries;
    this.warnings = warnings;
    this.#saved = saved ?? this.#serialize(); // an absent file counts as an empty cache that is already saved
  }

  /**
   * Reads `<dir>/<specId>.json`; empty when absent; throws CacheError when the file is not a valid cache. An entry that
   * `refuses` is true for is never stored (D427).
   */
  static async load(dir: string, specId: string, route: string, refuses?: Refuses): Promise<ActionCache> {
    const cache = await ActionCache.#read(dir, specId, route);
    if (refuses !== undefined) cache.#refuses = refuses;
    return cache;
  }

  static async #read(dir: string, specId: string, route: string): Promise<ActionCache> {
    const file = join(dir, `${specId}.json`);
    if (specId === '' || specId === '.' || specId === '..' || /[\\/]/.test(specId)) {
      // a spec id is a file stem; anything path-like could read or write outside the cache directory
      throw new CacheError(file, `spec id must be a plain file name (got ${JSON.stringify(specId)})`);
    }
    let raw: string;
    try {
      raw = await readFile(file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new ActionCache(file, specId, route, new Map(), null, []);
      throw new CacheError(file, `cannot read the cache file (${(err as Error).message})`);
    }
    let data: unknown;
    try {
      data = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch (err) {
      throw new CacheError(file, `not valid JSON (${(err as Error).message}); fix it or delete it to rebuild the cache`);
    }
    const parsed = CacheFileSchema.safeParse(data);
    if (!parsed.success) {
      throw new CacheError(file, `not a valid cache file: ${summarizeIssues(parsed.error.issues)}; fix it or delete it to rebuild the cache`);
    }
    const onDisk = stableStringify(parsed.data);
    if (parsed.data.specId !== specId || parsed.data.route !== route) {
      // Stale, not corrupt (a renamed route, or an old CI cache restored over the committed file):
      // none of its keys can match, so start empty and rewrite the file on the next save.
      const warning =
        `cache file ${file} was written for spec "${parsed.data.specId}" route "${parsed.data.route}", ` +
        `not spec "${specId}" route "${route}"; starting with an empty cache that replaces it on save`;
      return new ActionCache(file, specId, route, new Map(), onDisk, [warning]);
    }
    return new ActionCache(file, specId, route, new Map(Object.entries(parsed.data.entries)), onDisk, []);
  }

  get(key: string): CacheEntry | undefined {
    const entry = this.#entries.get(key);
    return entry ? structuredClone(entry) : undefined;
  }

  /**
   * Adds or replaces the entry under `entry.key`; throws CacheError for an entry the file could not load back. A refused
   * entry also takes out the one of before under its key: that one did not resolve the step any more.
   */
  set(entry: CacheEntry): void {
    const parsed = CacheEntrySchema.safeParse(entry);
    if (!parsed.success) {
      throw new CacheError(this.file, `invalid cache entry "${entry.key}": ${summarizeIssues(parsed.error.issues)}`);
    }
    const expected = cacheKey(this.route, entry.flowId, entry.stepIndex, entry.stepText);
    if (entry.key !== expected) {
      throw new CacheError(this.file, `entry key "${entry.key}" does not match cacheKey(route, flowId, stepIndex, stepText) = "${expected}"`);
    }
    if (this.#refuses(parsed.data)) this.#entries.delete(entry.key);
    else this.#entries.set(entry.key, structuredClone(parsed.data));
  }

  /** Writes the file if its content changed since load or the last save; returns whether it wrote. */
  async save(): Promise<boolean> {
    const text = this.#serialize();
    if (text === this.#saved) return false;
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
    try {
      await writeFile(tmp, text, 'utf8');
      await rename(tmp, this.file);
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    this.#saved = text;
    return true;
  }

  #serialize(): string {
    const file: CacheFile = { version: 1, specId: this.specId, route: this.route, entries: Object.fromEntries(this.#entries) };
    return stableStringify(file);
  }
}

/** JSON with object keys sorted at every level, 2-space indent and a trailing newline. */
export function stableStringify(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}
