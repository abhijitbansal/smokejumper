/**
 * The Findings tab: one card per `groupKey` group (D157), under a heading for its level and a subheading for its category,
 * the filter controls above them and the data the script filters and sorts by after them. Every filter works by hiding
 * cards, so without the script every card is shown, except that the ignored ones sit in a closed fold a reader can open
 * (the script opens it with the toggle); the controls, the Copy buttons and the data are inert text then (`hidden`
 * controls and buttons, a JSON block). A finding is listed once.
 */
import { darkWords, type Finding, type Severity } from '@smokejumper/core';
import { CATEGORIES, categoryOf, LEVELS, levelOf, type Category, type Level } from '../classify';
import { escapeHtml as e } from '../escape';
import type { FindingGroup } from '../groups';
import type { PageCtx } from './context';
import { COPY, titleOf, whatToDo } from './copy';
import { cardDetails } from './copy-a11y';
import { dataBlock } from './embed';
import { canIgnore, ignoreBar, ignoreControl } from './finding-ignore';
import { alsoOn, anchorsOf, beyondBlock, perField, proofBlock, renderedMembers, ruleIdOf, seenFields, sizesOf, urlsOf } from './finding-members';
import { levelChip, panel } from './parts';
import { ruleOf as copyRuleOf } from './overview-fix';

/** One member of a row of several, as the script chooses and writes it. */
export interface FindingRowMember {
  id: string;
  route: string;
  widths: number[];
  /** lower case: what the search of the page reads for this member alone */
  text: string;
  /** set when this member gets no Ignore button */
  off?: true;
  /** set when this member is ignored; its card is ignored only when all of them are */
  sup?: true;
  /** set for a member past the ones the card renders: what the script writes for it */
  far?: { sizes: string; message: string; url: string; selector: string };
}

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
  /** the members, for a group of two or more: a filter shows the first that passes it (D414) */
  members?: FindingRowMember[];
}

/** The severities in the order a reader scans them; the select lists those the rows hold. */
const SEVERITY_ORDER: readonly Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

/** A crawl keeps at most this many URLs of a grouped finding; so does the page. */
const LISTED_URLS = 20;

/** The words the search reads: routes, the check, the rule, messages and URLs, each once, lower case. */
function searchText(routes: readonly string[], members: readonly Finding[]): string {
  const first = members[0] as Finding;
  const messages = new Set(members.map((m) => m.message));
  const urls = new Set(members.flatMap((m) => [m.url, m.request?.url ?? '']));
  return [...routes, first.source, ruleIdOf(first), ...messages, ...urls].filter((part) => part !== '').join(' ').toLowerCase();
}

function memberOf(ctx: PageCtx, m: Finding, isFar: boolean): FindingRowMember {
  const member: FindingRowMember = { id: m.id, route: m.route, widths: m.viewports, text: searchText([m.route], [m]) };
  if (!canIgnore(m)) member.off = true;
  if (m.status === 'suppressed') member.sup = true;
  if (isFar) member.far = { sizes: sizesOf(ctx, m), message: m.message, url: m.url, selector: m.selector ?? '' };
  return member;
}

function rowOf(ctx: PageCtx, g: FindingGroup): FindingRow {
  const f = g.first;
  const rendered = new Set(renderedMembers(ctx, g));
  return {
    id: f.id,
    routes: g.routes,
    widths: g.viewports,
    sev: g.severity,
    check: f.source,
    rule: ruleIdOf(f),
    gate: g.gating ? 'gating' : 'advisory',
    level: levelOf(g),
    cat: categoryOf(f),
    sup: g.status === 'suppressed',
    // the group key is the check, the target and the rule, not the message: members can word one defect differently
    text: searchText(g.routes, g.members),
    ...(g.members.length < 2 ? {} : { members: g.members.map((m) => memberOf(ctx, m, !rendered.has(m))) }),
  };
}

/** One row per group, in report order: what the script filters and sorts by. */
export function findingRows(ctx: PageCtx): FindingRow[] {
  return ctx.groups.map((g) => rowOf(ctx, g));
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

/** The routes of a group, each with its widths and the id of its finding. */
function routeList(g: FindingGroup): string {
  const items = g.members.map((m) => `<li><code>${e(m.route)}</code> <span class="muted">${e(m.viewports.join(', '))} px${e(darkWords(m))}, id <code>${e(m.id)}</code></span></li>`);
  return `<ul>${items.join('')}</ul>`;
}

/** The selector or the request a finding is about. */
function targetOf(f: Finding): string {
  if (f.selector) return `<code>${e(f.selector)}</code>`;
  if (!f.request) return '';
  return `<code>${e(f.request.method)} ${e(f.request.url)}${f.request.status ? ` ${e(f.request.status)}` : ''}</code>`;
}

const row = (term: string, body: string): string => (body === '' ? '' : `<dt>${e(term)}</dt><dd>${body}</dd>`);

function htmlRow(f: Finding): string {
  const html = f.details?.html;
  return typeof html === 'string' && html !== '' ? `<dt>${e(COPY.a11y.html)}</dt><dd data-field="html"><pre><code>${e(html)}</code></pre></dd>` : '';
}

/** The headers the document did send, one a line, as `missing-headers` findings keep them (D564). */
function headersRow(f: Finding): string {
  const sent = f.details?.headers;
  if (!Array.isArray(sent) || sent.length === 0) return '';
  const lines = sent.map((header: { name?: unknown; value?: unknown }) => (typeof header?.value === 'string' ? `${String(header.name)}: ${header.value}` : String(header?.name)));
  return `<dt>${e(COPY.findings.headers)}</dt><dd data-field="headers"><pre><code>${e(lines.join('\n'))}</code></pre></dd>`;
}

const noteOf = (f: Finding): string => (f.suppression ? `<p class="muted">${e(COPY.findings.suppressed(f.suppression.reason ?? f.suppression.pattern, f.suppression.by ?? 'spec'))}</p>` : '');

/** What a reader opens when the card is not enough: the check and rule, how important, the target, the ids, the URLs, the HTML. */
function moreFold(ctx: PageCtx, g: FindingGroup): string {
  const f = g.first;
  const rule = ruleIdOf(f);
  const urls = urlsOf(g.members);
  const each = (body: (m: Finding) => string): string => perField(ctx, g, body);
  const more = urls.length > LISTED_URLS ? `<p class="muted">${e(COPY.findings.urlsMore(urls.length))}</p>` : '';
  const body = [
    row(COPY.findings.check, `<code>${e(f.source)}</code>${rule === '' ? '' : ` <code>${e(rule)}</code>`}`),
    row(COPY.findings.severity, e(g.severity)),
    row(COPY.findings.status, e(g.status)),
    f.source === 'a11y' ? '' : each((m) => row(COPY.findings.target, targetOf(m))),
    g.routes.length > 1 ? row(COPY.findings.routes, routeList(g)) : each((m) => row(COPY.findings.id, `<code>${e(m.id)}</code>`)),
    row(COPY.findings.urls(urls.length), `${urlList(urls.slice(0, LISTED_URLS))}${more}`),
    each(htmlRow),
    each(headersRow),
  ].join('');
  // a note on a group whose status is not `suppressed` would contradict the status
  const note = g.status === 'suppressed' ? each(noteOf) : '';
  return `<details class="more"><summary>${e(COPY.findings.more)}</summary><dl>${body}</dl>${note}</details>`;
}

/**
 * One finding as a card: what it is, where, what was seen, what to do, its evidence, the other pages and a fold for the
 * rest. What differs between the pages of a group is written once per member (`finding-members.ts`).
 */
export function findingItem(ctx: PageCtx, g: FindingGroup): string {
  const f = g.first;
  const rule = copyRuleOf(g);
  return `<article id="finding-${e(f.id)}" data-finding="${e(f.id)}" data-level="${levelOf(g)}" data-category="${categoryOf(f)}">`
    + anchorsOf(g)
    + `<h5 data-field="title">${e(titleOf(f.source, rule, f.details?.help))}</h5>`
    + seenFields(ctx, g)
    + beyondBlock(ctx, g)
    + perField(ctx, g, (m) => `<p data-field="todo"><b>${e(COPY.findings.todo)}</b> ${e(whatToDo(f.source, rule, cardDetails(g.members, m)))}</p>`, ' data-slot="todo"')
    + perField(ctx, g, (m) => proofBlock(ctx, m), ' data-slot="proof"')
    + alsoOn(g)
    + moreFold(ctx, g)
    + ignoreControl(ctx, g)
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
  const body = intro + a11yLink(groups) + controls(rows) + LEVELS.map((level) => levelGroup(ctx, level)).join('') + ignoreBar(ctx) + dataBlock('sj-findings', rows);
  return panel(COPY.findings.title, body, { hint: COPY.hint.findings });
}
