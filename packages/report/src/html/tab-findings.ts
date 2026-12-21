/**
 * The Findings tab: one card per `groupKey` group (D157), under a heading for its level and a subheading for its category,
 * the filter controls above them and the data the script filters and sorts by after them. Every filter works by hiding
 * cards, so without the script every card is shown, except that the ignored ones sit in a closed fold a reader can open
 * (the script opens it with the toggle); the controls, the Copy buttons and the data are inert text then (`hidden`
 * controls and buttons, a JSON block). A finding is listed once.
 */
import { countRun, type Finding, type PageResult, type Report, type Severity } from '@smokejumper/core';
import { CATEGORIES, categoryOf, LEVELS, levelOf, type Category, type Level } from '../classify';
import { escapeHtml as e, relativeHref } from '../escape';
import { seenOn, type FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { COPY, titleOf, whatToDo } from './copy';
import { dataBlock } from './embed';
import { requestFields } from './finding-request';
import { evidenceLinks, isRunPath, levelChip, panel } from './parts';
import { ruleOf as copyRuleOf } from './overview-fix';

export interface FindingRow {
  /** the id of the group's first finding; the card is `<article id="finding-<id>" data-finding="<id>">` */
  id: string;
  routes: string[];
  widths: number[];
  sev: Severity;
  check: string;
  /** `details.ruleId` when it is a string, else '' */
  rule: string;
  gate: 'gating' | 'advisory';
  /** the group's level: the one function of `classify.ts`, so the filter and the Overview agree */
  level: Level;
  /** the group's category */
  cat: Category;
  /** the whole group is suppressed */
  sup: boolean;
  /** lower case: every distinct route, the check, the rule, every distinct message and every distinct URL of the group (`url`, `request.url`), joined by one space; an empty part is left out */
  text: string;
}

/** The severities in the order a reader scans them; the select lists those the rows hold. */
const SEVERITY_ORDER: readonly Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

/** A crawl keeps at most this many URLs of a grouped finding; so does the page. */
const LISTED_URLS = 20;

const ruleOf = (f: Finding): string => (typeof f.details?.ruleId === 'string' ? f.details.ruleId : '');

function rowOf(g: FindingGroup): FindingRow {
  const f = g.first;
  const rule = ruleOf(f);
  // the group key is the check, the target and the rule, not the message: members can word one defect differently
  const messages = new Set(g.members.map((m) => m.message));
  const urls = new Set(g.members.flatMap((m) => [m.url, m.request?.url ?? '']));
  const parts = [...g.routes, f.source, rule, ...messages, ...urls].filter((part) => part !== '');
  return {
    id: f.id,
    routes: g.routes,
    widths: g.viewports,
    sev: g.severity,
    check: f.source,
    rule,
    gate: g.gating ? 'gating' : 'advisory',
    level: levelOf(g),
    cat: categoryOf(f),
    sup: g.status === 'suppressed',
    text: parts.join(' ').toLowerCase(),
  };
}

/** One row per group, in report order: what the script filters and sorts by. */
export function findingRows(ctx: PageCtx): FindingRow[] {
  return ctx.groups.map(rowOf);
}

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

/**
 * A list of URLs as text, each with a Copy button the script shows (`hidden` until then). A URL is page text, never a link:
 * the button copies the text of the `<code>` before it.
 */
export function urlList(urls: readonly string[]): string {
  if (urls.length === 0) return '';
  const items = urls.map((url) => `<li><code data-url="${e(url)}">${e(url)}</code> <button type="button" data-copy hidden>${e(COPY.findings.copy)}</button></li>`);
  return `<ul data-part="urls">${items.join('')}</ul>`;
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

/** Every distinct URL of the group that is worth listing, sorted: `urls` of a member that has them, else its `url` when it says more than its route. */
function urlsOf(g: FindingGroup): string[] {
  const all = g.members.flatMap((m) => (m.urls !== undefined && m.urls.length > 0 ? m.urls : addsToRoute(m.url, m.route) ? [m.url] : []));
  return [...new Set(all)].filter((url) => url !== '').sort();
}

function whereOf(ctx: PageCtx, g: FindingGroup, urlCount: number): string {
  const words = COPY.widths(g.viewports, factsOf(ctx.report).widths);
  const parts = [words, urlCount > g.routes.length ? COPY.findings.onUrls(urlCount) : '', seenOn(g) ?? ''].filter((part) => part !== '');
  const said = parts.length === 0 ? '' : ` <span class="muted">${e(parts.join(' · '))}</span>`;
  return `<p data-field="where"><b>${e(COPY.findings.where)}</b> <code>${e(g.first.route)}</code>${said}</p>`;
}

/**
 * The page pass of the finding's own URL; a route visited at one URL only lends its pass whatever way the URL is written. A pattern route
 * visited at several URLs lends none to a finding of a URL it did not visit: a screenshot of another URL is not evidence (F9).
 */
function passOf(passes: readonly PageResult[], url: string): PageResult | undefined {
  return passes.find((p) => p.url === url) ?? (passes.length === 1 ? passes[0] : undefined);
}

/**
 * The screenshot of the finding's own route at its smallest width (the first member's smallest), else the one the finding names.
 * The full page of the same pass is linked; a path outside the run is neither linked nor shown.
 */
function evidenceOf(ctx: PageCtx, g: FindingGroup): string {
  const f = g.first;
  const smallest = f.viewports.length === 0 ? undefined : Math.min(...f.viewports);
  const pass = smallest === undefined ? undefined : passOf(factsOf(ctx.report).passes.get(`${smallest} ${f.route}`) ?? [], f.url);
  const passShot = pass?.screenshot;
  const shot = isRunPath(passShot) ? passShot : f.evidence.screenshot;
  const links = evidenceLinks({ ...f.evidence, screenshot: shot }, true, pass?.screenshotFull);
  return `<div data-field="evidence">${links}${previewOf(f.route, smallest, shot)}</div>`;
}

/** A screenshot of the run, one click away; a path outside the run gets none. */
function previewOf(route: string, width: number | undefined, shot: string | undefined): string {
  if (!isRunPath(shot)) return '';
  const alt = `Screenshot of ${route}${width === undefined ? '' : ` at ${width} px`}`;
  const href = relativeHref(shot);
  return `<details class="shot"><summary>preview</summary><a href="${href}"><img loading="lazy" alt="${e(alt)}" src="${href}"></a></details>`;
}

const field = (name: string, label: string, body: string): string => `<p data-field="${name}"><b>${e(label)}</b> ${body}</p>`;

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

/** The selector or the request a finding is about. */
function targetOf(f: Finding): string {
  if (f.selector) return `<code>${e(f.selector)}</code>`;
  if (!f.request) return '';
  return `<code>${e(f.request.method)} ${e(f.request.url)}${f.request.status ? ` ${e(f.request.status)}` : ''}</code>`;
}

/** The routes of a group, each with its widths and the id of its finding. */
function routeList(g: FindingGroup): string {
  const items = g.members.map((m) => `<li><code>${e(m.route)}</code> <span class="muted">${e(m.viewports.join(', '))} px, id <code>${e(m.id)}</code></span></li>`);
  return `<ul>${items.join('')}</ul>`;
}

/** What a reader opens when the card is not enough: the check and rule, how important, the target, the ids, the URLs, the HTML. */
function moreFold(g: FindingGroup, urls: readonly string[]): string {
  const f = g.first;
  const rule = ruleOf(f);
  const row = (term: string, body: string): string => (body === '' ? '' : `<dt>${e(term)}</dt><dd>${body}</dd>`);
  const html = typeof f.details?.html === 'string' && f.details.html !== '' ? `<dt>${e(COPY.a11y.html)}</dt><dd data-field="html"><pre><code>${e(f.details.html)}</code></pre></dd>` : '';
  const shown = urls.slice(0, LISTED_URLS);
  const more = urls.length > LISTED_URLS ? `<p class="muted">${e(COPY.findings.urlsMore(urls.length))}</p>` : '';
  // the note belongs to the first member; on a group whose status is not `suppressed` it would contradict the status
  const note = f.suppression && g.status === 'suppressed' ? `<p class="muted">${e(COPY.findings.suppressed(f.suppression.reason ?? f.suppression.pattern))}</p>` : '';
  const body = [
    row(COPY.findings.check, `<code>${e(f.source)}</code>${rule === '' ? '' : ` <code>${e(rule)}</code>`}`),
    row(COPY.findings.severity, e(g.severity)),
    row(COPY.findings.status, e(g.status)),
    f.source === 'a11y' ? '' : row(COPY.findings.target, targetOf(f)),
    g.routes.length > 1 ? row(COPY.findings.routes, routeList(g)) : row(COPY.findings.id, `<code>${e(f.id)}</code>`),
    row(COPY.findings.urls(urls.length), `${urlList(shown)}${more}`),
    html,
  ].join('');
  return `<details class="more"><summary>${e(COPY.findings.more)}</summary><dl>${body}</dl>${note}</details>`;
}

/** One finding as a card: what it is, where, what was seen, what to do, its evidence, and a fold for the rest. */
export function findingItem(ctx: PageCtx, g: FindingGroup): string {
  const f = g.first;
  const rule = copyRuleOf(g);
  const urls = urlsOf(g);
  const a11y = f.source === 'a11y' ? a11yFields(f) : '';
  return `<article id="finding-${e(f.id)}" data-finding="${e(f.id)}" data-level="${levelOf(g)}" data-category="${categoryOf(f)}">`
    + `<h5 data-field="title">${e(titleOf(f.source, rule))}</h5>`
    + whereOf(ctx, g, urls.length)
    + field('why', COPY.findings.why, e(f.message))
    + requestFields(f)
    + field('todo', COPY.findings.todo, e(whatToDo(f.source, rule)))
    + a11y
    + evidenceOf(ctx, g)
    + moreFold(g, urls)
    + '</article>';
}

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

function select(id: string, label: string, all: string, values: readonly string[]): string {
  const options = values.map((v) => `<option value="${e(v)}">${e(v)}</option>`).join('');
  return `<label class="vh" for="${id}">${e(label)}</label><select id="${id}"><option value="">${e(all)}</option>${options}</select>`;
}

const SORT = '<label class="vh" for="f-sort">Sort by</label><select id="f-sort"><option value="level">Most urgent first</option><option value="route">Route</option><option value="width">Screen size</option><option value="check">Check</option></select>';

/** The controls the script shows; `hidden` in the markup, because they do nothing without it. */
function controls(rows: readonly FindingRow[]): string {
  const present = new Set(rows.map((r) => r.sev));
  const ignored = rows.filter((r) => r.sup).length;
  const toggle = ignored === 0 ? '' : `<label class="check"><input type="checkbox" id="f-sup"> ${e(COPY.findings.ignoredToggle(ignored))}</label>`;
  return `<div class="filters" hidden>${select('f-route', 'Route', 'All routes', sorted(rows.flatMap((r) => r.routes)))}${select('f-sev', 'Severity', 'All severities', SEVERITY_ORDER.filter((s) => present.has(s)))}${select('f-check', 'Check', 'All checks', sorted(rows.map((r) => r.check)))}<label class="vh" for="f-gate">Gating</label><select id="f-gate"><option value="">Gating and advisory</option><option value="gating">Gating</option><option value="advisory">Advisory</option></select>${SORT}${toggle}<button type="button" id="f-clear">Clear filters</button><p id="f-status" role="status"></p></div>`;
}

/** The link to the accessibility view (`#findings?cat=a11y`), which is the same cards narrowed by the script; none with no finding to show. */
function a11yLink(groups: readonly FindingGroup[]): string {
  const n = groups.filter((g) => categoryOf(g.first) === 'a11y' && g.status !== 'suppressed').length;
  return n === 0 ? '' : `<p class="a11y-link"><a id="f-a11y" href="#findings?cat=a11y">${e(COPY.a11y.title)} (${n})</a></p>`;
}

/** One level: its heading, then its findings by category in the classifier's order. */
function levelGroup(ctx: PageCtx, level: Level): string {
  const inLevel = ctx.groups.filter((g) => levelOf(g) === level);
  if (inLevel.length === 0) return '';
  const categories = CATEGORIES.map((category) => {
    const inCategory = inLevel.filter((g) => categoryOf(g.first) === category);
    if (inCategory.length === 0) return '';
    return `<div data-category-group="${category}"><h4>${e(COPY.category[category])}</h4><div class="items">${inCategory.map((g) => findingItem(ctx, g)).join('')}</div></div>`;
  });
  const id = `lv-${level}`;
  const heading = `<h3 id="${id}">${levelChip(level)} <span class="lv-n">${inLevel.length}</span> <span class="lv-l">${e(COPY.shell.legendLong[level])}</span></h3>`;
  // the ignored cards are folded (closed): with scripts off a reader opens the fold, and the script opens it with the toggle
  const body = level === 'ignored'
    ? `<details data-fold="ignored"><summary>${e(COPY.findings.ignoredFold(inLevel.length))}</summary>${categories.join('')}</details>`
    : categories.join('');
  return `<section data-level-group="${level}" aria-labelledby="${id}">${heading}${body}</section>`;
}

export function renderFindings(ctx: PageCtx): string {
  const { report, groups } = ctx;
  if (report.findings.length === 0) return panel(COPY.findings.title, '<p>No findings.</p>', { hint: COPY.hint.findings });
  const rows = findingRows(ctx);
  const intro = `<p class="intro">${e(COPY.findings.intro(report.findings.length, groups.length))}</p>`;
  const body = intro + a11yLink(groups) + controls(rows) + LEVELS.map((level) => levelGroup(ctx, level)).join('') + dataBlock('sj-findings', rows);
  return panel(COPY.findings.title, body, { hint: COPY.hint.findings });
}
