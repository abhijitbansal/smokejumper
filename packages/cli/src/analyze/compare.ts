import type { RunEntry } from '../commands/runs';
import { ANALYZE, type CompareFlag, type CompareResult, type NumberDelta, type PageDelta, type PageStats } from './types';

type Compared = Pick<CompareResult, 'pages' | 'onlyInCurrent' | 'onlyInCompare'>;

const COMPARE = ANALYZE.compare;
/** the status classes whose count counts as a change; a count of `2xx`, `3xx` or `other` alone is not news (D269 part 4) */
const WATCHED_STATUS = ['4xx', '5xx', 'failed'] as const;

/** The identity of a page across two runs; `passId` (stats.ts) gives the same text for a page of a report, before its log is read. */
export const pageId = (page: PageStats): string => `${page.route}\n${page.path}\n${page.viewport}`;
const label = (page: PageStats): string => `${page.path}@${page.viewport}`;
/** by code unit (the default sort), so the list does not depend on the locale */
const sorted = (values: Iterable<string>): string[] => [...values].sort();

function numberDelta(current: number | null, previous: number | null): NumberDelta | null {
  if (current === null || previous === null) return null;
  return { current, previous, delta: current - previous };
}

/** More than the byte floor and more than the percent, in integers: `current * 100 > previous * 125` needs no division. */
export function transferGrew(change: NumberDelta | null): boolean {
  if (change === null) return false;
  return change.delta > COMPARE.transferBytes && change.current * 100 > change.previous * (100 + COMPARE.transferPercent);
}

export function lcpGrew(change: NumberDelta | null): boolean {
  if (change === null) return false;
  return change.delta > COMPARE.lcpMs && change.current * 100 > change.previous * (100 + COMPARE.lcpPercent);
}

function statusChanged(current: PageStats, previous: PageStats): boolean {
  return WATCHED_STATUS.some((klass) => current.statusMix[klass] !== previous.statusMix[klass]);
}

function deltaOf(current: PageStats, previous: PageStats): PageDelta {
  const before = new Set(previous.endpoints.map((e) => e.endpoint));
  const now = new Set(current.endpoints.map((e) => e.endpoint));
  const endpointsNew = sorted([...now].filter((endpoint) => !before.has(endpoint)));
  const endpointsGone = sorted([...before].filter((endpoint) => !now.has(endpoint)));
  const transferBytes = numberDelta(current.transferBytes, previous.transferBytes);
  const lcpMs = numberDelta(current.vitals.lcpMs, previous.vitals.lcpMs);
  const flags: CompareFlag[] = [];
  if (transferGrew(transferBytes)) flags.push('regression-transfer');
  if (lcpGrew(lcpMs)) flags.push('regression-lcp');
  if (endpointsNew.length > 0) flags.push('endpoint-new');
  if (endpointsGone.length > 0) flags.push('endpoint-gone');
  if (statusChanged(current, previous)) flags.push('status-mix');
  return {
    page: current.key,
    route: current.route,
    path: current.path,
    viewport: current.viewport,
    requests: { current: current.requests, previous: previous.requests, delta: current.requests - previous.requests },
    transferBytes,
    lcpMs,
    endpointsNew,
    endpointsGone,
    statusMix: { current: current.statusMix, previous: previous.statusMix },
    flags,
  };
}

/**
 * The deltas of the pages both runs have. A page is the same page when route, path and width are equal (the base URL
 * may differ between two runs of one group). `pages` follows the order of `current`; a page only one run has is
 * listed by `<path>@<width>` and never flagged.
 */
export function comparePages(current: readonly PageStats[], previous: readonly PageStats[]): Compared {
  const earlier = new Map<string, PageStats>();
  for (const page of previous) if (!earlier.has(pageId(page))) earlier.set(pageId(page), page);
  const pages: PageDelta[] = [];
  const onlyInCurrent: string[] = [];
  const seen = new Set<string>();
  for (const page of current) {
    const match = earlier.get(pageId(page));
    seen.add(pageId(page));
    if (match === undefined) onlyInCurrent.push(label(page));
    else pages.push(deltaOf(page, match));
  }
  const onlyInCompare = previous.filter((page) => !seen.has(pageId(page))).map(label);
  return { pages, onlyInCurrent, onlyInCompare };
}

/**
 * The run to compare with when `--compare` is not given: older by id (the id starts with the UTC time), never a plan
 * pack, never a run with no pages. The first candidate of the same group, else the first of the same command and
 * base URL, named or not. `runs` comes newest first.
 */
export function pickCompareRun(
  current: { id: string; name: string | null; command: string; baseURL: string },
  runs: readonly RunEntry[],
): { entry: RunEntry; how: 'group' | 'command-and-base-url' } | null {
  const candidates = runs.filter((run) => run.id < current.id && run.command !== 'plan' && run.pages > 0);
  if (current.name !== null) {
    const inGroup = candidates.find((run) => run.name === current.name);
    if (inGroup !== undefined) return { entry: inGroup, how: 'group' };
  }
  const same = candidates.find((run) => run.command === current.command && run.baseURL === current.baseURL);
  return same === undefined ? null : { entry: same, how: 'command-and-base-url' };
}
