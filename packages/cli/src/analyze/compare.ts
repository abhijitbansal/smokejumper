import { comparableEndpoint, isOtherSite } from './endpoint-join';
import { ANALYZE, type CompareFlag, type CompareResult, type NumberDelta, type PageDelta, type PageStats } from './types';

type Compared = Pick<CompareResult, 'pages' | 'onlyInCurrent' | 'onlyInCompare' | 'notLoaded'>;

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

/** The endpoints of a page under the text they are compared by; of two that are the same, the first stands for both. */
function byComparable(page: PageStats): Map<string, string> {
  const out = new Map<string, string>();
  for (const { endpoint } of page.endpoints) {
    const key = comparableEndpoint(endpoint);
    if (!out.has(key)) out.set(key, endpoint);
  }
  return out;
}

/** The endpoints of `page` that `other` has no match for, those of the site itself apart from those of other sites. */
function missingFrom(page: Map<string, string>, other: Map<string, string>, url: string): { own: string[]; otherSite: string[] } {
  const missing = sorted([...page].filter(([key]) => !other.has(key)).map(([, endpoint]) => endpoint));
  return { own: missing.filter((e) => !isOtherSite(e, url)), otherSite: missing.filter((e) => isOtherSite(e, url)) };
}

function deltaOf(current: PageStats, previous: PageStats): PageDelta {
  const before = byComparable(previous);
  const now = byComparable(current);
  const added = missingFrom(now, before, current.url);
  const removed = missingFrom(before, now, current.url);
  const transferBytes = numberDelta(current.transferBytes, previous.transferBytes);
  const lcpMs = numberDelta(current.vitals.lcpMs, previous.vitals.lcpMs);
  const flags: CompareFlag[] = [];
  if (transferGrew(transferBytes)) flags.push('regression-transfer');
  if (lcpGrew(lcpMs)) flags.push('regression-lcp');
  if (added.own.length + added.otherSite.length > 0) flags.push('endpoint-new');
  if (removed.own.length + removed.otherSite.length > 0) flags.push('endpoint-gone');
  if (statusChanged(current, previous)) flags.push('status-mix');
  return {
    page: current.key,
    route: current.route,
    path: current.path,
    viewport: current.viewport,
    requests: { current: current.requests, previous: previous.requests, delta: current.requests - previous.requests },
    transferBytes,
    lcpMs,
    endpointsNew: added.own,
    endpointsGone: removed.own,
    otherSiteNew: added.otherSite,
    otherSiteGone: removed.otherSite,
    statusMix: { current: current.statusMix, previous: previous.statusMix },
    flags,
  };
}

/**
 * The deltas of the pages both runs have. A page is the same page when route, path and width are equal (the base URL
 * may differ between two runs of one group). `pages` follows the order of `current`; a page only one run has is
 * listed by `<path>@<width>` and never flagged, and so is a page that did not load in one of them: every number of it would
 * read as a change (D634).
 */
export function comparePages(current: readonly PageStats[], previous: readonly PageStats[]): Compared {
  const earlier = new Map<string, PageStats>();
  for (const page of previous) if (!earlier.has(pageId(page))) earlier.set(pageId(page), page);
  const pages: PageDelta[] = [];
  const onlyInCurrent: string[] = [];
  const notLoaded: string[] = [];
  const seen = new Set<string>();
  for (const page of current) {
    const match = earlier.get(pageId(page));
    seen.add(pageId(page));
    if (match === undefined) onlyInCurrent.push(label(page));
    else if (page.didNotLoad === true || match.didNotLoad === true) notLoaded.push(label(page));
    else pages.push(deltaOf(page, match));
  }
  const onlyInCompare = previous.filter((page) => !seen.has(pageId(page))).map(label);
  return { pages, onlyInCurrent, onlyInCompare, ...(notLoaded.length > 0 ? { notLoaded } : {}) };
}
