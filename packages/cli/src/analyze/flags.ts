import type { Report } from '@smokejumper/core';
import { plainLine } from '../text';
import { comparePages } from './compare';
import { comparableEndpoint, endpointHost } from './endpoint-join';
import { endpointSpread, findOutliers } from './outliers';
import {
  ANALYZE,
  type AnalysisStats,
  type CompareFlag,
  type CompareHow,
  type CompareResult,
  type Flag,
  type NumberDelta,
  type Outlier,
  type PageDelta,
  type PageStats,
} from './types';

const BYTES_PER_KB = 1024;
export const WATCHED_STATUS = ['4xx', '5xx', 'failed'] as const;
const kb = (bytes: number): string => (bytes / BYTES_PER_KB).toFixed(1);
/** ` (+62.5 percent)` of growth; nothing when the previous value is 0, because a percent of nothing is undefined */
export const percent = (change: NumberDelta): string => (change.previous === 0 ? '' : ` (+${((change.delta / change.previous) * 100).toFixed(1)} percent)`);

function outlierMessage(outlier: Outlier): string {
  const pool = `the median of ${outlier.samples} pages at ${outlier.viewport} px is`;
  switch (outlier.metric) {
    case 'transfer':
      return `transfers ${kb(outlier.value)} KB; ${pool} ${kb(outlier.median)} KB`;
    case 'requests':
      return `makes ${outlier.value} requests; ${pool} ${outlier.median}`;
    case 'lcp':
      return `LCP is ${outlier.value} ms; ${pool} ${outlier.median} ms`;
    case 'latency':
      return `${outlier.endpoint ?? ''} took ${outlier.value} ms; its median over ${outlier.samples} page passes is ${outlier.median} ms`;
  }
}

function statusMixMessage(delta: PageDelta): string {
  const changed = WATCHED_STATUS.filter((klass) => delta.statusMix.current[klass] !== delta.statusMix.previous[klass]);
  return `status mix changed: ${changed.map((klass) => `${klass} ${delta.statusMix.previous[klass]} to ${delta.statusMix.current[klass]}`).join(', ')}`;
}

/** How each flag is said. `stats.json` has the analyst's words; the items of `report.json` have plain ones (`scan-words.ts`). */
export interface FlagWords {
  outlier: (outlier: Outlier) => string;
  transferGrew: (change: NumberDelta) => string;
  lcpGrew: (change: NumberDelta) => string;
  endpointNew: (endpoint: string) => string;
  endpointGone: (endpoint: string) => string;
  statusMix: (delta: PageDelta) => string;
  otherSitesNew: (change: OtherSites) => string;
  otherSitesGone: (change: OtherSites) => string;
}

/** The requests to other sites that only one of two runs made, over the whole run. */
export interface OtherSites {
  addresses: number;
  pages: number;
  /** sorted */
  hosts: string[];
}

const HOSTS_NAMED = 5;
const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
export const otherSitesWords = ({ addresses, pages, hosts }: OtherSites): string => {
  const more = hosts.length - HOSTS_NAMED;
  return `${counted(addresses, 'address', 'addresses')} on ${counted(pages, 'page', 'pages')}, at ${hosts.slice(0, HOSTS_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
};

const ANALYST_WORDS: FlagWords = {
  outlier: outlierMessage,
  transferGrew: (change) => `transfer grew from ${kb(change.previous)} KB to ${kb(change.current)} KB${percent(change)}`,
  lcpGrew: (change) => `LCP grew from ${change.previous} ms to ${change.current} ms${percent(change)}`,
  endpointNew: (endpoint) => `${endpoint} is new (the compare run did not call it)`,
  endpointGone: (endpoint) => `${endpoint} is gone (the compare run called it)`,
  statusMix: statusMixMessage,
  otherSitesNew: (change) => `requests to other sites that the compare run did not make: ${otherSitesWords(change)}`,
  otherSitesGone: (change) => `requests to other sites that only the compare run made: ${otherSitesWords(change)}`,
};

type Draft = Omit<Flag, 'id'>;

function deltaDrafts(delta: PageDelta, rule: CompareFlag, words: FlagWords): Draft[] {
  const base = { route: delta.route, viewport: delta.viewport, page: delta.page };
  switch (rule) {
    case 'regression-transfer': {
      const change = delta.transferBytes;
      return change === null ? [] : [{ ...base, kind: rule, message: words.transferGrew(change) }];
    }
    case 'regression-lcp': {
      const change = delta.lcpMs;
      return change === null ? [] : [{ ...base, kind: rule, message: words.lcpGrew(change) }];
    }
    case 'endpoint-new':
      return delta.endpointsNew.map((endpoint) => ({ ...base, kind: rule, endpoint, message: words.endpointNew(endpoint) }));
    case 'endpoint-gone':
      return delta.endpointsGone.map((endpoint) => ({ ...base, kind: rule, endpoint, message: words.endpointGone(endpoint) }));
    case 'status-mix':
      return [{ ...base, kind: rule, message: words.statusMix(delta) }];
  }
}

const OTHER_SITE_RULES = [
  { kind: 'endpoint-new', of: (delta: PageDelta): string[] => delta.otherSiteNew, words: 'otherSitesNew' },
  { kind: 'endpoint-gone', of: (delta: PageDelta): string[] => delta.otherSiteGone, words: 'otherSitesGone' },
] as const;

/**
 * What other sites are asked for differs between two runs for reasons that are seldom the app's (an advertisement, a
 * challenge), so it is one flag for all that is new and one for all that is gone, on the first page that has one.
 */
function otherSiteDrafts(deltas: readonly PageDelta[], words: FlagWords): Draft[] {
  return OTHER_SITE_RULES.flatMap(({ kind, of, words: say }) => {
    const changed = deltas.filter((delta) => of(delta).length > 0);
    const [first] = changed;
    if (first === undefined) return [];
    const endpoints = changed.flatMap(of);
    const change: OtherSites = {
      addresses: new Set(endpoints.map(comparableEndpoint)).size,
      pages: new Set(changed.map((delta) => delta.path)).size,
      hosts: [...new Set(endpoints.map((endpoint) => endpointHost(endpoint) as string))].sort(),
    };
    return [{ kind, route: first.route, viewport: first.viewport, page: first.page, thirdParty: true as const, message: words[say](change) }];
  });
}

/** The outliers in their order, then each delta's rules in the order of `CompareFlag`, then the other sites, under the ids `F1`, `F2`, ... */
export function buildFlags(outliers: readonly Outlier[], deltas: readonly PageDelta[], words: FlagWords = ANALYST_WORDS): Flag[] {
  const drafts: Draft[] = outliers.map((outlier) => ({
    kind: `outlier-${outlier.metric}`,
    route: outlier.route,
    viewport: outlier.viewport,
    page: outlier.page,
    ...(outlier.endpoint === undefined ? {} : { endpoint: outlier.endpoint }),
    message: words.outlier(outlier),
  }));
  for (const delta of deltas) for (const rule of delta.flags) drafts.push(...deltaDrafts(delta, rule, words));
  drafts.push(...otherSiteDrafts(deltas, words));
  return drafts.map((draft, index) => ({ id: `F${index + 1}`, ...draft }));
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byPage = (a: PageStats, b: PageStats): number => compareText(a.route, b.route) || compareText(a.path, b.path) || a.viewport - b.viewport;

/** The whole of `stats.json`. It holds no clock value, so the same input gives the same object. */
export function buildStats(input: {
  report: Report;
  name: string | null;
  ref: string | null;
  pages: readonly PageStats[];
  notAnalyzed: AnalysisStats['notAnalyzed'];
  compare: { run: CompareResult['run']; how: CompareHow; pages: readonly PageStats[] } | null;
  compareNote?: string;
}): AnalysisStats {
  const { report } = input;
  const pages = [...input.pages].sort(byPage);
  const outliers = findOutliers(pages);
  const compare: CompareResult | null = input.compare === null ? null : { run: input.compare.run, how: input.compare.how, ...comparePages(pages, input.compare.pages) };
  return {
    schemaVersion: 1,
    run: {
      id: report.run.id,
      name: input.name ?? report.run.runName ?? null,
      ref: input.ref,
      command: report.run.command ?? report.run.mode,
      baseURL: report.run.baseURL,
      startedAt: report.run.startedAt,
    },
    thresholds: ANALYZE,
    pages,
    notAnalyzed: input.notAnalyzed,
    outliers,
    endpointSpread: endpointSpread(pages),
    compare,
    ...(compare === null && input.compareNote !== undefined ? { compareNote: input.compareNote } : {}),
    flags: buildFlags(outliers, compare?.pages ?? []),
  };
}

const HEADER = ['ID', 'KIND', 'ROUTE', 'WIDTH', 'WHAT'];

/** A table of the flags for a terminal: each column as wide as its widest cell, the last one not padded. */
export function renderFlagTable(flags: readonly Flag[]): string {
  if (flags.length === 0) return '';
  const rows = [HEADER, ...flags.map((flag) => [flag.id, flag.kind, flag.route, String(flag.viewport), flag.message].map(plainLine))];
  const widths = HEADER.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) => `${row.map((text, column) => (column === row.length - 1 ? text : text.padEnd(widths[column]!))).join('  ')}\n`).join('');
}
