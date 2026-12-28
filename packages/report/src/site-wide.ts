/**
 * The problems that are one cause for many pages (D560): a card whose new findings are on most pages, or that the server causes
 * wherever it is seen. It is a second view: no finding leaves `findings`, and no count of problems changes.
 */
import { darkWords, ranChecks, type Finding, type Report, type Severity, type SiteWideEntry } from '@smokejumper/core';
import type { FindingGroup } from './groups';
import { titleFor } from './html/overview-fix';

/** The share of the checked pages, and the fewest of them, from which a problem counts as one of every page. */
const PAGE_SHARE = 0.8;
const FEWEST_PAGES = 5;
/** The routes an entry names; the rest are counted. */
export const SITE_ROUTES = 20;

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

/** The rules whose cause is what the server sends, not what a page holds, and who can mend them where the finding shows it (D561). */
const SERVER_RULES: ReadonlyMap<string, SiteWideEntry['owner']> = new Map([
  ['security/missing-headers', 'hosting'],
  ['security/server-disclosure', 'hosting'],
  ['perf/uncompressed-text', 'hosting'],
  ['security/cookie-flags', 'unknown'],
  ['security/open-cors', 'unknown'],
]);

/** Requests a page makes for a file of its own build or of another party; a fetch of another origin may be the app's own API. */
const STATIC_TYPES: ReadonlySet<string> = new Set(['script', 'stylesheet', 'image', 'font', 'media']);

/** A card that leads: `group` is the card as Findings lists it, `led` its new members alone. */
export interface SiteProblem {
  group: FindingGroup;
  led: FindingGroup;
  entry: SiteWideEntry;
}

/** The routes whose checks ran and whose page was reached: the pages a share is taken of. */
function checkedRoutes(report: Pick<Report, 'pages' | 'findings'>): Set<string> {
  const unreached = new Set(report.findings.filter((f) => f.source === 'page' && f.status !== 'suppressed').map((f) => f.route));
  return new Set(report.pages.filter((p) => p.kind !== 'flows' && ranChecks(p) && !unreached.has(p.route)).map((p) => p.route));
}

/** The new members of a card as a card of their own, or null when it has none. */
function newPart(group: FindingGroup): FindingGroup | null {
  const members = group.members.filter((m) => m.status === 'new');
  const first = members[0];
  if (first === undefined) return null;
  return {
    ...group,
    first,
    members,
    routes: [...new Set(members.map((m) => m.route))],
    gating: members.some((m) => m.gating),
    status: 'new',
    severity: members.reduce<Severity>((best, m) => (SEVERITY_RANK[m.severity] < SEVERITY_RANK[best] ? m.severity : best), first.severity),
  };
}

const ownerByServerRule = (f: Finding): SiteWideEntry['owner'] | undefined => SERVER_RULES.get(`${f.source}/${String(f.details?.['ruleId'])}`);

/** A failed request for a file of another origin: the other party's server or script. */
function ofAnotherParty(f: Finding): boolean {
  const { source, request, url } = f;
  if (source !== 'failed-requests' || request === undefined || !STATIC_TYPES.has(request.resourceType ?? '')) return false;
  return URL.canParse(request.url) && URL.canParse(url) && new URL(request.url).origin !== new URL(url).origin;
}

/** Whether one element has the problem on every one of its pages: a part the pages share. */
function onOneElement({ members, routes }: FindingGroup): boolean {
  const pagesOf = new Map<string, Set<string>>();
  for (const m of members) {
    if (m.selector === undefined) continue;
    pagesOf.set(m.selector, (pagesOf.get(m.selector) ?? new Set()).add(m.route));
  }
  return [...pagesOf.values()].some((pages) => pages.size === routes.length);
}

function ownerOfEveryPage(led: FindingGroup): SiteWideEntry['owner'] {
  if (led.members.every(ofAnotherParty)) return 'third-party';
  return onOneElement(led) ? 'shared-layout' : 'unknown';
}

function entryOf(led: FindingGroup, checked: ReadonlySet<string>): SiteWideEntry | null {
  // a page that could not be checked is missing coverage, which the report says by itself
  if (led.first.source === 'page') return null;
  const server = ownerByServerRule(led.first);
  const reached = led.routes.filter((route) => checked.has(route)).length;
  if (server === undefined && !(checked.size >= FEWEST_PAGES && reached >= PAGE_SHARE * checked.size)) return null;
  return {
    groupKeys: [...new Set(led.members.flatMap((m) => (m.groupKey === undefined ? [] : [m.groupKey])))],
    title: titleFor(led),
    source: led.first.source,
    severity: led.severity,
    gating: led.gating,
    pages: led.routes.length,
    findings: led.members.length,
    routes: led.routes.slice(0, SITE_ROUTES),
    moreRoutes: Math.max(0, led.routes.length - SITE_ROUTES),
    kind: server === undefined ? 'every-page' : 'server',
    owner: server ?? ownerOfEveryPage(led),
  };
}

/** The problems of one rule with one owner, which the readable formats tell as one row: "2 problems on 31 pages". */
export interface SiteRow {
  problems: SiteProblem[];
  /** every page of its problems, in the order of the report */
  routes: string[];
}

/**
 * The rows in the order of their first problem. Problems that fail the run never share a row with those that do not, nor a
 * problem of dark mode alone with one that light shows (D572).
 */
export function siteRows(problems: readonly SiteProblem[]): SiteRow[] {
  const rows = new Map<string, SiteProblem[]>();
  for (const problem of problems) {
    const key = JSON.stringify([problem.entry.gating, problem.entry.title, problem.entry.owner, darkWords(problem.led.first)]);
    rows.set(key, [...(rows.get(key) ?? []), problem]);
  }
  return [...rows.values()].map((of) => ({ problems: of, routes: [...new Set(of.flatMap((problem) => problem.led.routes))] }));
}

/** The leading cards of `groups`: those that fail the run first, then by severity, then by the pages they reach. */
export function siteProblems(report: Pick<Report, 'pages' | 'findings'>, groups: readonly FindingGroup[]): SiteProblem[] {
  const checked = checkedRoutes(report);
  const problems = groups.flatMap((group) => {
    const led = newPart(group);
    const entry = led === null ? null : entryOf(led, checked);
    return led === null || entry === null ? [] : [{ group, led, entry }];
  });
  return problems.sort(
    (a, b) =>
      Number(b.entry.gating) - Number(a.entry.gating) ||
      SEVERITY_RANK[a.entry.severity] - SEVERITY_RANK[b.entry.severity] ||
      b.entry.pages - a.entry.pages,
  );
}
