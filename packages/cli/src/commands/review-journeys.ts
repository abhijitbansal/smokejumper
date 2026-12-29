import { addressKey, measuredPasses, routeOfUrl, type Report } from '@smokejumper/core';
import { saysOffOrigin } from '@smokejumper/ai';
import { checkNamedPath, siteValue } from './review-paths';
import { knownLines, samePage, sentOnTo, type KnownFindings } from './review-known';

// The pictures of the page after the journeys of a route (spec runs), and what is known of the page one of them shows.

/** The page a journey picture shows, when that is another than the one the journey started on. */
export interface JourneyPage {
  url: string;
  /** the route a finding of an earlier review on that page is named by */
  route: string;
  /** the page is that of `route` of this pack, whose own section says what is known of it */
  inPack?: true;
  /** what the review of an earlier run reported on the page, under the first picture that shows it */
  known?: KnownFindings;
  /** the route under whose picture `known` of this page stands */
  listedUnder?: string;
}

export interface Journey {
  viewport: number;
  screenshot: string;
  /** absent when the journeys ended on the page they started on, or the run did not record where (a report from before) */
  page?: JourneyPage;
}

type Page = Report['pages'][number];
type Placed = { route: string; url: string; journeys?: Journey[]; known?: KnownFindings };

/**
 * Whether the picture of a flow pass shows where its journeys ended. It does not when no journey ran (the page did not load,
 * or landed elsewhere), when one went to another origin (the picture may be of another site), or when a model judged the
 * spec: the judge loads the page again before the picture is taken. When that load or the judge failed, only a warning may
 * say so.
 */
function showsJourneyEnd(report: Report, pass: Page): boolean {
  const flows = report.flows.filter((f) => f.specId === pass.specId && f.viewport === pass.viewport);
  if (!flows.some((f) => f.attempts > 0) || flows.some((f) => saysOffOrigin(f.error ?? ''))) return false;
  // the words of the flow pass of core: the load for the judge failed (`skipped`), or the judge threw and nothing was saved
  const marks = [`judge skipped for ${pass.specId}: `, `judge failed for ${pass.specId}: `];
  if (report.warnings.some((w) => marks.some((mark) => w.includes(mark)))) return false;
  const ofSpec = (entry: { specId: string }): boolean => entry.specId === pass.specId;
  return !report.judgments.some(ofSpec) && !(report.judgeInputs ?? []).some((input) => ofSpec(input) && input.reason !== 'no model');
}

/** The page at `address`, with the route of the run it is of, else the one its address says. None for what is no web address. */
function endedPage(report: Report, address: string | undefined): JourneyPage | undefined {
  if (address === undefined || !URL.canParse(address)) return undefined;
  const url = new URL(address);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const ran = report.pages.find((p) => p.kind === 'page' && samePage(p.url, address));
  return { url: address, route: ran?.route ?? routeOfUrl(url) };
}

/** The pictures of the journeys of a route, narrowest first; a name the tool does not write is left out. */
export function journeyPictures(report: Report, route: string): Journey[] {
  return measuredPasses(report.pages)
    .filter((p) => p.kind === 'flows' && p.route === route && showsJourneyEnd(report, p))
    .flatMap((p) => {
      const shot = checkNamedPath(p.screenshot, 'screenshot');
      if (shot === undefined || !('path' in shot)) return [];
      const page = endedPage(report, p.endedOn);
      return [{ viewport: p.viewport, screenshot: shot.path, ...(page === undefined ? {} : { page }) }];
    })
    .sort((a, b) => a.viewport - b.viewport || (a.screenshot < b.screenshot ? -1 : a.screenshot > b.screenshot ? 1 : 0));
}

const mapPages = <T extends Placed>(routes: readonly T[], change: (page: JourneyPage, route: string) => JourneyPage): T[] =>
  routes.map((r) => (r.journeys === undefined ? r : { ...r, journeys: r.journeys.map((j) => (j.page === undefined ? j : { ...j, page: change(j.page, r.route) })) }));

const pagesOf = (routes: readonly Placed[]): JourneyPage[] => routes.flatMap((r) => (r.journeys ?? []).flatMap((j) => (j.page === undefined ? [] : [j.page])));

/** `routes` with each ended page that is one of theirs named by that route, and any other by one name, however its address is written. */
export function inPackRoutes<T extends Placed>(given: readonly T[]): T[] {
  // a pack that lost a route (`--skip-unchanged`) is asked again: what it said of that route holds no more
  const routes = mapPages(given, ({ inPack: _before, ...page }) => page);
  const pages = pagesOf(routes);
  return mapPages(routes, (page) => {
    const own = routes.find((r) => samePage(r.url, page.url));
    if (own !== undefined) return { url: page.url, route: own.route, inPack: true };
    return { ...page, route: pages.find((other) => addressKey(other.url) === addressKey(page.url))?.route ?? page.route };
  });
}

/**
 * The pages that journey pictures show and no route of the pack does, each once: what to ask the earlier reviews about
 * beside the routes. Each stands under its own address, which no route is. A known finding is named by its route and title,
 * so of two pages with one route (`/item?id=1`, `/item?id=2`) only the first is asked about: an answer could not tell them
 * apart. What was reported on the other stays with the run that reported it. `before` are routes whose own list comes first (those
 * of the pack, for the ones it left out): a name that they use is not asked about again.
 */
export function endedPages(routes: readonly Placed[], before: readonly Placed[] = []): Array<{ route: string; url: string }> {
  const named = new Set([...before.map((r) => r.route), ...pagesOf(before).map((page) => page.route), ...routes.map((r) => r.route)]);
  return pagesOf(routes).flatMap(({ url, route, inPack }) => {
    if (inPack === true || named.has(route)) return [];
    named.add(route);
    return [{ route: url, url }];
  });
}

/** `known` without what a route of the pack that is sent on to `url` lists already: both show one page. */
function notListed(known: KnownFindings, url: string, { routes, found, report }: { routes: readonly Placed[]; found: ReadonlyMap<string, KnownFindings>; report: Report }): KnownFindings | undefined {
  const from = sentOnTo(report, url);
  const listed = routes.flatMap((r) => (from.some((at) => samePage(at, r.url)) ? (found.get(r.route)?.findings ?? []) : []));
  const findings = known.findings.filter((f) => !listed.some((l) => l.category === f.category && l.title === f.title));
  return findings.length === 0 && known.more === undefined ? undefined : { ...known, findings };
}

/** `routes` with what `found` holds for them and for the pages of `endedPages`, each list in one place. */
export function withKnown<T extends Placed>(routes: readonly T[], found: ReadonlyMap<string, KnownFindings>, report: Report, before: readonly Placed[] = []): T[] {
  const asked = endedPages(routes, before);
  const listed = new Map<string, string>();
  const placed = mapPages(routes, (page, route) => {
    const at = asked.find((a) => addressKey(a.url) === addressKey(page.url));
    const held = at === undefined ? undefined : found.get(at.route);
    const known = held === undefined ? undefined : notListed(held, page.url, { routes, found, report });
    if (known === undefined) return page;
    const under = listed.get(addressKey(page.url));
    if (under !== undefined) return { ...page, listedUnder: under };
    listed.set(addressKey(page.url), route);
    return { ...page, known };
  });
  return placed.map((r) => (found.has(r.route) ? { ...r, known: found.get(r.route) } : r));
}

/** Whether the pack lists a known finding for this route or for a page its journeys ended on. */
export const listsKnown = (route: Placed): boolean => route.known !== undefined || (route.journeys ?? []).some((j) => j.page?.known !== undefined);

/** How many known findings the pack lists here. */
export const knownCount = (route: Placed): number => (route.known?.findings.length ?? 0) + (route.journeys ?? []).reduce((sum, j) => sum + (j.page?.known?.findings.length ?? 0), 0);

/** What the pack says under one picture about the page it shows. */
function pageLines(page: JourneyPage | undefined): string[] {
  if (page === undefined) return ['  - It can show another page than this one: file what you see there under this route, and name that page in the `detail`.'];
  const url = siteValue(page.url);
  if (page.inPack === true) {
    return [`  - It shows ${url}, the page of the route ${siteValue(page.route)} of this pack: file what you see there under that route, and not a second time. What that route lists as already reported holds for this picture too.`];
  }
  const lines = [`  - It shows another page than this one, ${url}: file what you see there under this route, and name that page in the \`detail\`.`];
  if (page.listedUnder !== undefined) {
    lines.push(`  - What an earlier review reported on that page is listed under ${siteValue(page.listedUnder)}, by the route ${siteValue(page.route)}: do not report it again here.`);
  }
  if (page.known !== undefined) {
    lines.push(`  - What is listed here as already reported on that page has the route ${siteValue(page.route)}: name it so in \`gone\` and in \`leaveOut\`.`);
    lines.push(...knownLines(page.known).map((line) => `  ${line}`));
  }
  return lines;
}

/** The lines of one picture; `file` is its path as the pack prints it. */
export function journeyLines(journey: Journey, file: string, widths: { pack: number[]; run: number[] }): string[] {
  // ingest refuses a finding's `viewport` that is no width of the run, and a `reviewed` width that is none of the pack's
  const w = journey.viewport;
  const leaveOut = !widths.run.includes(w)
    ? `; ${w} px is not a width of this run, so leave \`viewport\` out of a finding seen on it, and ${w} out of \`reviewed\``
    : widths.pack.includes(w)
      ? ''
      : `; ${w} px is not a width of this pack, so leave ${w} out of \`reviewed\``;
  return [`- Picture of the page after the journeys of this route, as the last one left it (${w} px, first viewport only): ${file}${leaveOut}`, ...pageLines(journey.page)];
}
