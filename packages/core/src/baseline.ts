import { ConfigError } from '@smokejumper/spec';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Baseline, Finding } from './types';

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

/**
 * What a run leaves of the baseline already on disk, keyed by route (D160). A run replaces the entries of
 * every route it visited, so a fixed finding drops out and a re-baselined route never keeps a stale one.
 * The entries of routes it did not visit stay (a `--spec` run is narrow), unless `prune` drops them too:
 * pruning is for a run that visited every route there is. A route that was left out on purpose (`isLeftOut`, D412)
 * is not gone, so `prune` keeps it. `pruned` counts only what `prune` dropped.
 */
export function carryOverEntries(
  existing: Baseline | null,
  visitedRoutes: ReadonlySet<string>,
  prune: boolean,
  isLeftOut: (route: string) => boolean = () => false,
): { kept: BaselineEntry[]; pruned: number } {
  const unvisited = (existing?.entries ?? []).filter((e) => !visitedRoutes.has(e.route));
  if (!prune) return { kept: unvisited, pruned: 0 };
  const kept = unvisited.filter((e) => isLeftOut(e.route));
  return { kept, pruned: unvisited.length - kept.length };
}

/** Writes the findings and the entries to keep, one per fingerprint (a finding wins), sorted by fingerprint. */
export async function writeBaseline(file: string, findings: Finding[], keep: BaselineEntry[] = []): Promise<Baseline> {
  const byFingerprint = new Map<string, BaselineEntry>(keep.map((e) => [e.fingerprint, e]));
  for (const f of findings) {
    byFingerprint.set(f.fingerprint, { fingerprint: f.fingerprint, source: f.source, route: f.route, message: f.message });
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
