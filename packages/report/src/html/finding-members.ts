/**
 * What a card says about one page of its problem (D414). A card stands for one defect on several pages, and everything that
 * differs between them is written once per member, in a `[data-of]` element: the first member's is shown and the others are
 * `hidden`, so a page with no script, a printed page and a screen reader meet one page only. The script shows the member the
 * filters chose. A card renders the blocks of its first members only (`MEMBERS_PER_CARD`, and `EXTRA_MEMBERS_PAGE` over the
 * whole page); for a member past them the script writes its address and message as text into the one `[data-beyond]` block,
 * which holds no picture and no link, so it never shows the files of another page.
 */
import { countRun, darkWords, type Finding, type PageResult, type Report } from '@smokejumper/core';
import { cutText, escapeHtml as e } from '../escape';
import { elementsOn, moreAlike, moreElementsOn, proofOrder, seenOn, type FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { picturesOf } from './finding-picture';
import { requestFields } from './finding-request';
import { routeQuery } from './route-counts';
import { evidenceLinks, isRunPath } from './parts';
import { moreLikeIt } from './thing';

/** At most this many members of one card are rendered in full. */
export const MEMBERS_PER_CARD = 20;
/** At most this many rendered members beyond the first of each card, over the whole page: a crawl can hold thousands. */
export const EXTRA_MEMBERS_PAGE = 1000;
/** The most characters of a line that names one element in a list. */
const LINE_MAX = 80;

export const ruleIdOf = (f: Finding): string => (typeof f.details?.ruleId === 'string' ? f.details.ruleId : '');

/** What every card reads from the run: its screen sizes, and the page passes of each route and width (a pattern route is visited at several URLs). */
interface RunFacts {
  widths: number[];
  passes: Map<string, PageResult[]>;
}

const FACTS = new WeakMap<Report, RunFacts>();

function factsOf(report: Report): RunFacts {
  const known = FACTS.get(report);
  if (known !== undefined) return known;
  const passes = new Map<string, PageResult[]>();
  for (const p of report.pages) {
    if (p.kind !== 'page') continue;
    const key = `${p.viewport} ${p.route}`;
    passes.set(key, [...(passes.get(key) ?? []), p]);
  }
  const facts = { widths: countRun(report).widths, passes };
  FACTS.set(report, facts);
  return facts;
}

const RENDERED = new WeakMap<PageCtx, Map<FindingGroup, number>>();

/** How many members of each group are rendered: the page's budget is handed out in report order, which puts what gates first. */
function budgetOf(ctx: PageCtx): Map<FindingGroup, number> {
  const known = RENDERED.get(ctx);
  if (known !== undefined) return known;
  let left = EXTRA_MEMBERS_PAGE;
  const counts = new Map(
    ctx.groups.map((g) => {
      const extra = Math.min(g.members.length, MEMBERS_PER_CARD, left + 1) - 1;
      left -= extra;
      return [g, extra + 1] as const;
    }),
  );
  RENDERED.set(ctx, counts);
  return counts;
}

const renderedOf = (ctx: PageCtx, g: FindingGroup): number => budgetOf(ctx).get(g) ?? Math.min(g.members.length, MEMBERS_PER_CARD);

/**
 * The members a card renders, in the order it renders them: one of each `groupKey` first, so that past the cap no fault of
 * the card is without a picture. What writes the blocks and what marks the other members as past them both read this list,
 * so the script never looks for a block that is not there.
 */
export const renderedMembers = (ctx: PageCtx, g: FindingGroup): Finding[] => proofOrder(g.members).slice(0, renderedOf(ctx, g));

/**
 * `body` of each rendered member, the first shown and the others hidden. A group of one has nothing to swap, so its markup
 * carries no wrapper.
 */
export function perMember(ctx: PageCtx, g: FindingGroup, body: (m: Finding) => string, attrs = ''): string {
  if (g.members.length < 2) return body(g.first);
  return renderedMembers(ctx, g)
    .map((m, i) => {
      const inner = body(m);
      return inner === '' ? '' : `<div data-of="${e(m.id)}"${attrs}${i === 0 ? '' : ' hidden'}>${inner}</div>`;
    })
    .join('');
}

/** `body` once when every page of the problem shares it, else once per member. */
export function perField(ctx: PageCtx, g: FindingGroup, body: (m: Finding) => string, attrs = ''): string {
  const first = body(g.first);
  return g.members.every((m) => body(m) === first) ? first : perMember(ctx, g, body, attrs);
}

/** A URL says more than its route when it is not just the route (path and query) on some origin. */
function addsToRoute(url: string, route: string): boolean {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}` !== route;
  } catch {
    return true;
  }
}

/** Every distinct URL of the members that is worth listing, sorted: `urls` of a member that has them, else its `url` when it says more than its route. */
export function urlsOf(members: readonly Finding[]): string[] {
  const all = members.flatMap((m) => (m.urls !== undefined && m.urls.length > 0 ? m.urls : addsToRoute(m.url, m.route) ? [m.url] : []));
  return [...new Set(all)].filter((url) => url !== '').sort();
}

const field = (name: string, label: string, body: string): string => `<p data-field="${name}"><b>${e(label)}</b> ${body}</p>`;

export const sizesOf = (ctx: PageCtx, m: Finding): string => `${COPY.widths(m.viewports, factsOf(ctx.report).widths, ctx.report.run.screens)}${darkWords(m)}`;

function whereOf(ctx: PageCtx, g: FindingGroup, m: Finding): string {
  const urls = urlsOf([m]).length;
  const alike = moreAlike(g.members, m.route);
  const parts = [sizesOf(ctx, m), urls > 1 ? COPY.findings.onUrls(urls) : '', alike > 0 ? COPY.findings.moreAlike(alike) : '', seenOn(g) ?? ''].filter((part) => part !== '');
  const said = parts.length === 0 ? '' : ` <span class="muted">${e(parts.join(' · '))}</span>`;
  return `<p data-field="where"><b>${e(COPY.findings.where)}</b> <code>${e(m.route)}</code>${said}</p>`;
}

/** Where the problem was seen, and what was seen there. */
export function seenFields(ctx: PageCtx, g: FindingGroup): string {
  return perField(ctx, g, (m) => whereOf(ctx, g, m), ' data-slot="where"')
    + perField(ctx, g, (m) => field('why', COPY.findings.why, e(m.message)), ' data-slot="why"')
    + perField(ctx, g, requestFields, ' data-slot="request"');
}

/** The axe fields: impact, the element, and the help sentence with its guide, a link only for an https address. */
function a11yFields(f: Finding): string {
  const d = f.details ?? {};
  const impact = typeof d.impact === 'string' ? d.impact : undefined;
  const words = impact === undefined ? undefined : (COPY.a11y.impact as Record<string, string>)[impact] ?? impact;
  const helpUrl = typeof d.helpUrl === 'string' && /^https:\/\//i.test(d.helpUrl) ? d.helpUrl : undefined;
  const ruleId = typeof d.ruleId === 'string' && d.ruleId !== '' ? d.ruleId : 'this rule';
  const guide = helpUrl === undefined ? '' : ` <a href="${e(helpUrl)}" rel="noopener noreferrer">${e(COPY.a11y.helpLink(ruleId))}</a>`;
  const help = typeof d.help === 'string' && d.help !== '' ? d.help : undefined;
  return [
    words === undefined ? '' : `<p data-field="impact">${e(words)}</p>`,
    f.selector === undefined ? '' : field('element', COPY.a11y.element, `<code>${e(f.selector)}</code>`),
    help === undefined && guide === '' ? '' : field('help', COPY.a11y.help, `${help === undefined ? '' : e(help)}${guide}`),
  ].join('');
}

/**
 * The page pass of the finding's own URL; a route visited at one URL only lends its pass whatever way the URL is written. A pattern route
 * visited at several URLs lends none to a finding of a URL it did not visit: a screenshot of another URL is not evidence (F9).
 */
function passOf(passes: readonly PageResult[], url: string): PageResult | undefined {
  return passes.find((p) => p.url === url) ?? (passes.length === 1 ? passes[0] : undefined);
}

/** The screenshot of the member's own route at `width`: the pass of its own URL, a dark one for a finding of dark alone (D572). */
const passAt = (ctx: PageCtx, f: Finding, width: number): PageResult | undefined => {
  const passes = factsOf(ctx.report).passes.get(`${width} ${f.route}`) ?? [];
  return passOf(passes.filter((p) => (p.colorScheme === undefined) === (f.colorSchemes === undefined)), f.url);
};

/**
 * The screenshot of the member's own route at its smallest width, else the one the finding names. The full page of the same
 * pass is linked; a path outside the run is neither linked nor shown. The picture is the member's own where it has one
 * (`picturesOf`), else the screenshot of the page at each size of the finding, so that the size filter can put its size first.
 */
function evidenceOf(ctx: PageCtx, f: Finding): string {
  const widths = [...new Set(f.viewports)].sort((a, b) => a - b);
  const smallest = widths[0];
  const pass = smallest === undefined ? undefined : passAt(ctx, f, smallest);
  const passShot = pass?.screenshot;
  const shot = isRunPath(passShot) ? passShot : f.evidence.screenshot;
  const links = evidenceLinks({ ...f.evidence, screenshot: shot }, true, pass?.screenshotFull);
  const shots = widths.map((width) => ({ width, path: width === smallest ? shot : passAt(ctx, f, width)?.screenshot }));
  return `<div data-field="evidence">${links}${picturesOf(f, shots)}</div>`;
}

/** What shows this member: the axe fields, the files and the pictures. */
export const proofBlock = (ctx: PageCtx, m: Finding): string => (m.source === 'a11y' ? a11yFields(m) : '') + evidenceOf(ctx, m);

/** The one block the script fills for a member past the cap; none when every member is rendered. */
export function beyondBlock(ctx: PageCtx, g: FindingGroup): string {
  if (g.members.length <= renderedOf(ctx, g)) return '';
  const words = COPY.findings;
  const line = (label: string, fill: string): string => `<p data-optional><b>${e(label)}</b> <code data-fill="${fill}"></code></p>`;
  // a place or a message that every member shares is on the card already
  const place = whereOf(ctx, g, g.first);
  const where = g.members.every((m) => whereOf(ctx, g, m) === place) ? '' : `<p data-field="where"><b>${e(words.where)}</b> <code data-fill="route"></code> <span class="muted" data-fill="sizes"></span></p>`;
  const why = g.members.every((m) => m.message === g.first.message) ? '' : `<p data-field="why"><b>${e(words.why)}</b> <span data-fill="message"></span></p>`;
  return `<div data-beyond hidden>${where}`
    + why + line(words.address, 'url') + line(COPY.a11y.element, 'selector')
    + `<p class="muted">${e(words.beyond)} <code data-fill="id"></code>.</p></div>`;
}

/** An element of its own id on the card for every member but the first, whose id the card carries: a link to a finding reaches its card. */
export function anchorsOf(g: FindingGroup): string {
  return g.members.slice(1).map((m) => `<span id="finding-${e(m.id)}" data-anchor="${e(m.id)}"></span>`).join('');
}

const fold = (summary: string, items: string, attrs = ''): string => `<details class="also"${attrs}><summary>${e(summary)}</summary><ul>${items}</ul></details>`;

/** Whether a member is named by its element: a dead link is known by its address, which its message says. */
const isNamedByElement = (m: Finding): boolean => m.selector !== undefined && m.source !== 'broken-links';

/** A selector is named by its end, which holds the element; a finding with none is named by what was seen. */
const elementName = (m: Finding): string => (m.selector === undefined || !isNamedByElement(m) ? cutText(m.message || m.id, LINE_MAX) : cutText(m.selector, LINE_MAX, 'end'));

/** How many more elements a listed one of a sideways scroll stands for: the summary above the list counts them. */
const alikeOf = (m: Finding): string => {
  const more = m.source === 'overflow' ? moreLikeIt(m) : '';
  return more === '' ? '' : ` <span class="muted">${e(more)}</span>`;
};

/**
 * The other elements of one route, closed: a block per route that has them, shown while that route is on screen. A link pins its
 * member and sets no filter, since the reader stays on the page.
 */
function onThisPage(g: FindingGroup): string {
  return g.routes
    .map((route, at) => {
      const elements = elementsOn(g.members, route);
      if (elements.length < 2) return '';
      const items = elements.map(
        (m, i) => `<li data-el="${e(m.id)}"${i === 0 ? ' hidden' : ''}><a href="#finding-${e(m.id)}" data-also="${e(m.id)}"><code>${e(elementName(m))}</code></a>${alikeOf(m)}</li>`,
      );
      const summary = COPY.findings.moreHere(moreElementsOn(g.members, route), elements.every(isNamedByElement));
      return fold(summary, items.join(''), ` data-here="${e(route)}"${at === 0 ? '' : ' hidden'}`);
    })
    .join('');
}

/**
 * The other pages of the problem, closed until the reader opens them: each route once, as a link that sets the route filter to
 * it. The list holds every route, the one on screen hidden, so the script only moves that one mark.
 */
function onOtherPages(g: FindingGroup): string {
  if (g.routes.length < 2) return '';
  const items = g.routes.map((route, i) => {
    const onIt = g.members.filter((m) => m.route === route);
    const widths = [...new Set(onIt.flatMap((m) => m.viewports))].sort((a, b) => a - b);
    const id = (onIt[0] as Finding).id;
    return `<li data-other="${e(id)}"${i === 0 ? ' hidden' : ''}><a href="#findings?route=${routeQuery(route)}" data-also="${e(id)}"><code>${e(route)}</code></a>`
      + ` <span class="muted">${e(widths.join(', '))} px</span></li>`;
  });
  return fold(COPY.findings.alsoOn(g.routes.length - 1), items.join(''));
}

/** What else the card stands for: the other elements of the page on screen, then the other pages. */
export const alsoOn = (g: FindingGroup): string => onThisPage(g) + onOtherPages(g);
