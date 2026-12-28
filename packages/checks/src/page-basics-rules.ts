/**
 * The rules of the `page-basics` check (D582): what a page lacks, which site is internal, and what only the run as a whole can say.
 * All pure; `page-basics.ts` reads the pages.
 */
import type { PageShowed, PlacedFinding } from '@smokejumper/core';
import type { Suppression } from '@smokejumper/spec';

export interface PageHead {
  title: string;
  description: boolean;
  lang: boolean;
  icon: boolean;
  ogTitle: boolean;
  ogImage: boolean;
}

export interface Missing {
  rule: 'missing-title' | 'missing-description' | 'missing-lang' | 'missing-icon' | 'missing-link-preview';
  message: string;
}

/** What `head` lacks. An internal site is read by no search engine and shared by no link, so it is asked for less. */
export function missingBasics(head: PageHead, internal: boolean): Missing[] {
  const missing: Missing[] = [];
  const add = (rule: Missing['rule'], message: string) => missing.push({ rule, message });
  if (head.title.trim() === '') add('missing-title', 'The page has no title');
  if (!internal && !head.description) add('missing-description', 'The page has no description (<meta name="description">)');
  if (!head.lang) add('missing-lang', 'The page does not say its language (<html lang>)');
  if (internal) return missing;
  if (!head.icon) add('missing-icon', 'The page has no icon: no <link rel="icon"> and no /favicon.ico');
  const parts = [...(head.ogTitle ? [] : ['og:title']), ...(head.ogImage ? [] : ['og:image'])];
  if (parts.length > 0) add('missing-link-preview', `A link to the page shows no preview: ${parts.join(' and ')} ${parts.length > 1 ? 'are' : 'is'} missing`);
  return missing;
}

const PRIVATE_V4 = /^(?:0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\.|^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
const PRIVATE_NAME = /(?:^|\.)(?:localhost|local|internal|lan|test|home\.arpa)$/i;

/** Whether the host name is this machine or a private network: `hostname` of a URL, an IPv6 address in brackets. */
export function isInternalHost(host: string): boolean {
  if (host.startsWith('[')) return /^\[(?:::1?\]|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/i.test(host);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return PRIVATE_V4.test(host);
  // a name with no dot is found on the local network only
  return PRIVATE_NAME.test(host) || !host.includes('.');
}

/** One page as the run saw it, for the rule that compares pages. */
interface Shown {
  route: string;
  url: string;
  width: number;
  title: string;
  ignored?: Suppression;
  /** not part of the fact: `judgeBasics` reads it off the pass */
  colorScheme?: 'dark';
}

const FACT = 'page-basics:title:';
/** The fact one page gives of its title (`CheckSession.runFacts`). */
export const titleFact = (shown: Shown): string => `${FACT}${JSON.stringify(shown)}`;

const NAMED = 3;
const inOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The titles every page of a route has; a route whose pages differ has none that counts. */
function titlesByRoute(shown: readonly Shown[]): Map<string, Shown[]> {
  const routes = new Map<string, Shown[]>();
  for (const page of shown) routes.set(page.route, [...(routes.get(page.route) ?? []), page]);
  const titles = new Map<string, Shown[]>();
  for (const route of [...routes.keys()].sort(inOrder)) {
    const pages = routes.get(route) as Shown[];
    const title = (pages[0] as Shown).title;
    if (title !== '' && pages.every((page) => page.title === title)) titles.set(title, [...(titles.get(title) ?? []), ...pages]);
  }
  return titles;
}

/** `#/` pages are one document, so routes that differ only after the `#` count once. */
const documentsOf = (pages: readonly Shown[]): number => new Set(pages.map((page) => page.route.split('#')[0] || '/')).size;

/** One finding for a title that two or more routes have, at the widths of the first of them. */
function repeatedTitle(title: string, pages: readonly Shown[]): PlacedFinding[] {
  if (documentsOf(pages) < 2) return [];
  // a spec that ignores the rule takes its route out; with fewer than two left the finding stays, as suppressed
  const heard = pages.filter((page) => page.ignored === undefined);
  const kept = documentsOf(heard) < 2 ? pages : heard;
  const ignored = kept === heard ? undefined : pages.find((page) => page.ignored)?.ignored;
  const routes = [...new Set(kept.map((page) => page.route))];
  const more = routes.length - NAMED;
  const message = `${routes.length} routes have the title "${title}": ${routes.slice(0, NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
  const first = [...new Map(kept.filter((page) => page.route === routes[0]).map((page) => [page.width, page])).values()];
  // dark only when no light pass of any named route saw the title (D572)
  const scheme = kept.every((page) => page.colorScheme === 'dark') ? { colorScheme: 'dark' as const } : {};
  return first.map((page) => ({
    ...scheme,
    checkId: 'page-basics',
    severity: 'low',
    gating: false,
    message,
    target: `repeated-title:${title}`,
    details: { ruleId: 'repeated-title', title, routes },
    ...(ignored ? { suppressedBy: ignored } : {}),
    route: page.route,
    url: page.url,
    viewport: page.width,
    evidence: {},
  }));
}

/**
 * What the run as a whole says: a title that routes share is one finding, and a missing language that axe reports on that page
 * (`html-has-lang`) is left to axe, so that nothing is told twice.
 */
export function judgeBasics(findings: readonly PlacedFinding[], pages: readonly PageShowed[]): PlacedFinding[] {
  const at = (f: PlacedFinding) => `${f.url} ${f.viewport}`;
  const toldByAxe = new Set(findings.filter((f) => f.checkId === 'a11y' && f.details?.['ruleId'] === 'html-has-lang').map(at));
  const kept = findings.filter((f) => !(f.checkId === 'page-basics' && f.details?.['ruleId'] === 'missing-lang' && toldByAxe.has(at(f))));
  const shown = pages.flatMap((page) =>
    page.facts.filter((fact) => fact.startsWith(FACT)).map((fact): Shown => ({ ...(JSON.parse(fact.slice(FACT.length)) as Shown), ...(page.colorScheme ? { colorScheme: page.colorScheme } : {}) })),
  );
  // a fixed order, whatever order the pages were done in
  shown.sort((a, b) => inOrder(a.url, b.url) || a.width - b.width);
  return [...kept, ...[...titlesByRoute(shown)].flatMap(([title, same]) => repeatedTitle(title, same))];
}
