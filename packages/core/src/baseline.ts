import { ConfigError } from '@smokejumper/spec';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Baseline, Finding, PageResult, Report } from './types';

export async function readBaseline(file: string): Promise<Baseline | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  let data: Baseline;
  try {
    data = JSON.parse(text) as Baseline;
  } catch {
    throw new ConfigError(`${file} is not valid JSON, so it is not a smokejumper baseline`);
  }
  if (data === null || typeof data !== 'object' || data.version !== 1 || !Array.isArray(data.entries)) {
    throw new ConfigError(`${file} is not a smokejumper baseline (expected version 1)`);
  }
  return data;
}

export type BaselineEntry = Baseline['entries'][number];

/** What a run says it looked at: its checks, and the colour schemes of its page passes. */
export interface RunLookedAt {
  run: Pick<Report['run'], 'looked'>;
  pages: readonly PageResult[];
}

/** Whether the run could have found the entry again: its check ran, and its route was loaded in its colour scheme. */
function couldFind(ran: RunLookedAt, entry: BaselineEntry): boolean {
  const checks = ran.run.looked?.checks;
  if (entry.source !== 'flow' && entry.source !== 'page' && checks !== undefined && !checks.includes(entry.source)) return false;
  const passes = ran.pages.filter((p) => p.kind === 'page' && p.route === entry.route);
  return passes.length === 0 || passes.some((p) => (p.colorScheme === undefined) === (entry.colorSchemes === undefined));
}

/** A dark entry stops standing for its light twin once a run could have found that twin and did not (D620). */
function withoutSeenTwin(ran: RunLookedAt, entry: BaselineEntry): BaselineEntry {
  const { lightFingerprint, ...rest } = entry;
  const { colorSchemes, ...light } = rest;
  return lightFingerprint !== undefined && couldFind(ran, light) ? rest : entry;
}

/**
 * What a run leaves of the baseline already on disk, keyed by route (D160). A run replaces the entries of
 * every route it visited, so a fixed finding drops out and a re-baselined route never keeps a stale one.
 * The entries of routes it did not visit stay (a `--spec` run is narrow), unless `prune` drops them too:
 * pruning is for a run that visited every route there is. A route that was left out on purpose (`isLeftOut`, D412)
 * is not gone, so `prune` keeps it. `pruned` counts only what `prune` dropped. On a visited route, an entry that
 * `ran` could not find again stays too: a check or a colour scheme that is off says nothing of it (D621).
 */
export function carryOverEntries(
  existing: Baseline | null,
  visitedRoutes: ReadonlySet<string>,
  prune: boolean,
  isLeftOut: (route: string) => boolean = () => false,
  ran?: RunLookedAt,
): { kept: BaselineEntry[]; pruned: number } {
  const entries = existing?.entries ?? [];
  const unvisited = entries.filter((e) => !visitedRoutes.has(e.route));
  const unlooked = ran === undefined ? [] : entries.filter((e) => visitedRoutes.has(e.route) && !couldFind(ran, e)).map((e) => withoutSeenTwin(ran, e));
  const stay = prune ? unvisited.filter((e) => isLeftOut(e.route)) : unvisited;
  return { kept: [...stay, ...unlooked], pruned: unvisited.length - stay.length };
}

/** Writes the findings and the entries to keep, one per fingerprint (a finding wins), sorted by fingerprint. */
export async function writeBaseline(file: string, findings: Finding[], keep: BaselineEntry[] = []): Promise<Baseline> {
  const byFingerprint = new Map<string, BaselineEntry>(keep.map((e) => [e.fingerprint, e]));
  for (const f of findings) {
    const scheme = f.colorSchemes === undefined ? {} : { colorSchemes: f.colorSchemes };
    const twin = f.details?.['lightFingerprint'];
    const light = typeof twin === 'string' ? { lightFingerprint: twin } : {};
    byFingerprint.set(f.fingerprint, { fingerprint: f.fingerprint, source: f.source, route: f.route, message: f.message, ...scheme, ...light });
  }
  const baseline: Baseline = {
    version: 1,
    createdAt: new Date().toISOString(),
    entries: [...byFingerprint.values()].sort((a, b) => (a.fingerprint < b.fingerprint ? -1 : 1)),
  };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(baseline, null, 2) + '\n');
  return baseline;
}
