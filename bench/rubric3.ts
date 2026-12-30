import type { Role, Variant } from './config.ts';
import type { SetupLabels, Severity } from './labels.ts';
import { mean, sum } from './numbers.ts';
import type { Listed, Row } from './score.ts';

/**
 * Rubric 3 (`RUBRIC.md`, D657) where it differs from rubric 1: the severity of a listed problem counts, a small finding
 * that a reviewer listed too costs nothing, and setup is that of one agent. Nothing here reads a file.
 */

export const SEVERITY_WEIGHT: Record<Severity, number> = { critical: 3, high: 3, medium: 2, low: 1 };

export const weightOf = (items: readonly Listed[]): number => sum(items.map((item) => SEVERITY_WEIGHT[item.severity]));

/** Part 2 (20): the mean of the shares of the two blind lists, each problem at the weight of its severity. */
export function foundByWeight(items: readonly Listed[]): number {
  const lists = (['A', 'B'] as const).map((list) => items.filter((item) => item.list === list)).filter((of) => of.length > 0);
  return lists.length === 0 ? 0 : 20 * mean(lists.map((of) => weightOf(of.filter((item) => item.hit)) / weightOf(of)));
}

/** The AI findings that part 3 counts: all but a trivial one that names a listed problem. `listed` holds `<site> <id>`. */
export function withoutListedSmall<T extends Row & { id: string }>(rows: readonly T[], listed: ReadonlySet<string>): T[] {
  return rows.filter((row) => row.label !== 'trivial' || row.line !== undefined || !listed.has(`${row.site} ${row.id}`));
}

/**
 * Part 6 (10) of the agent of each site, in the order of `sites`: 10 minus the weights of what blocked it, not below 0.
 * The repeats of a site are not in it. Undefined for labels that do not say who was blocked, and for an empty sheet;
 * notes with no obstacle among them give the full points.
 */
export function setupPerAgent(labels: SetupLabels, sources: ReadonlyMap<string, { site: string; variant: Variant }>, sites: readonly string[]): Record<Role, number[]> | undefined {
  const { obstacles, notes } = labels;
  if ((obstacles.length === 0 && notes.length === 0) || obstacles.some((o) => typeof o.blocked !== 'boolean')) return undefined;
  const blocking = new Map(obstacles.filter((o) => o.blocked === true).map((o) => [o.n, o.weight]));
  const ofAgent = (role: Role, site: string): number => {
    const own = notes.filter((note) => note.kind === 'tool' && sources.get(note.id)?.variant === role && sources.get(note.id)?.site === site);
    const met = new Set(own.flatMap((note) => note.obstacle));
    return Math.max(0, 10 - sum([...met].map((n) => blocking.get(n) ?? 0)));
  };
  return { before: sites.map((site) => ofAgent('before', site)), after: sites.map((site) => ofAgent('after', site)) };
}
