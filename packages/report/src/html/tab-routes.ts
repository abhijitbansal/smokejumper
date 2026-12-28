/**
 * The Routes tab: a strip that says how many routes were checked, then one row per route (problems first, then the routes that
 * could not be checked, then the clean ones in a fold). A row has the route, what the AI saw of it, its counts as links, for every screen
 * size of the run its width and state over a thumbnail and a fold with the load times and what the spec says. Then the user
 * journeys in a panel of their own. A thumbnail is the pass's own screenshot scaled by the stylesheet, so there is no second
 * image file and, with `loading="lazy"`, no script is needed to load it.
 *
 * Every filter works by hiding rows, so without the script every row is shown; the tag filter and the Copy buttons are inert
 * (`hidden`) and the tags read as text in the fold of their rows.
 */
import { shownStatus, wasRefused, type PageResult } from '@smokejumper/core';
import { daysBeforeRun, reviewedState } from '../classify';
import { redirectsOf, redirectWords } from '../redirects';
import { escapeHtml as e, relativeHref } from '../escape';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { criticalityChip, fmtMs, isRunPath, panel, scrollTable } from './parts';
import { countLinks } from './route-counts';
import { routeFacts, type Mark, type RouteFacts, type SpecView } from './routes-facts';
import { isLoadTime } from './speed-facts';
import { urlList } from './tab-findings';

/** A summary is shown up to this many characters, then cut (a spec's summary may be 1,000). */
const SUMMARY_SHOWN = 280;
/** The URLs of a route that the fold lists. */
const LISTED_URLS = 20;

/**
 * The pattern of a tag that is a filter control. It is a copy of `TAG_PATTERN` of `packages/spec/src/schema.ts`: `report` cannot
 * import `spec` (D14), so one test of `packages/cli/test/reference-render.test.ts` (which may import both) fails when the two differ.
 */
export const TAG_CONTROL_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
const isControlTag = (tag: string): boolean => TAG_CONTROL_PATTERN.test(tag);

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The width, the screen's name and the state in words, after a mark that the stylesheet draws in the shape of the state; a screen with a name shows its size on hover. */
function widthMark(width: number, mark: Mark, screens: PageCtx['report']['run']['screens']): string {
  const screen = screens?.find((s) => s.width === width);
  const name = COPY.sizes.name(width, screens ?? []);
  const title = screen === undefined || name === null ? '' : ` title="${e(COPY.sizes.withSize(screen))}"`;
  return `<span data-width-mark="${e(width)}" data-mark="${mark}" data-w="${e(width)}"${title}><b>${e(width)} px</b>${name === null ? '' : `, ${e(name)}`}: ${e(COPY.routes.mark[mark])}</span>`;
}

function thumbnail(p: PageResult): string {
  const href = relativeHref(p.screenshot as string);
  return `<a class="thumb" data-w="${e(p.viewport)}" href="${href}"><img loading="lazy" alt="${e(p.route)} at ${e(p.viewport)} px" src="${href}"></a>`;
}

/** Each screen size of the run: its width and state, over the screenshot of the first page pass of that size that has one. */
function sizes(ctx: PageCtx, f: RouteFacts, widths: readonly number[]): string {
  const items = f.marks.map((mark, i) => {
    const width = widths[i] as number;
    const shot = f.passes.find((p) => p.viewport === width && isRunPath(p.screenshot));
    return `<div data-w="${e(width)}">${widthMark(width, mark, ctx.report.run.screens)}${shot === undefined ? '' : thumbnail(shot)}</div>`;
  });
  return items.length === 0 ? '' : `<div class="sizes">${items.join('')}</div>`;
}

interface AiCoverage {
  offered: ReadonlySet<string>;
  reviewed: ReadonlySet<string>;
}

/** What the AI review says of the routes: the routes of its pack, and the routes it says it reviewed. Two facts, so two marks. */
function aiCoverage(ctx: PageCtx): AiCoverage | undefined {
  const coverage = ctx.report.review?.coverage;
  if (coverage === undefined) return undefined;
  return { offered: new Set(coverage.offered.map((o) => o.route)), reviewed: new Set((coverage.reviewed ?? []).map((r) => r.route)) };
}

function aiMarks(route: string, ai: AiCoverage | undefined): string {
  if (ai === undefined) return '';
  const mark = (kind: 'in-pack' | 'reviewed', words: string): string => `<span data-ai-mark="${kind}"><b>${e(COPY.ai.badge)}</b> ${e(words)}</span>`;
  return (ai.offered.has(route) ? mark('in-pack', COPY.ai.inPack) : '') + (ai.reviewed.has(route) ? mark('reviewed', COPY.ai.reviewed) : '');
}

/** The largest finite value of a metric over the page passes at one width (the passes of several URLs), or null. */
function worstAt(passes: readonly PageResult[], width: number, metric: 'loadMs' | 'lcpMs'): number | null {
  const values = passes.filter((p) => p.viewport === width).map((p) => p.metrics[metric]).filter(metric === 'loadMs' ? isLoadTime : (v): v is number => typeof v === 'number' && Number.isFinite(v));
  return values.length === 0 ? null : Math.max(...values);
}

/** One line of values, one per screen size of the run: the label, then `375 px: 1.5 s` for each. */
function valueLine(label: string, f: RouteFacts, widths: readonly number[], metric: 'loadMs' | 'lcpMs'): string {
  const values = widths.map((w) => {
    const value = worstAt(f.passes, w, metric);
    return `${w} px: ${value === null ? COPY.performance.notMeasured : fmtMs(value)}`;
  });
  return `<p><b>${e(label)}</b> ${e(values.join(' · '))}</p>`;
}

/** The sentence about the last AI refresh of the spec: its date and who wrote it, or how long before the run when it is stale. A spec with no date has none. */
function reviewedFact(spec: SpecView, runStartedAt: string): string {
  const reviewed = spec.reviewed;
  if (reviewed === undefined) return '';
  const state = reviewedState(reviewed.at, runStartedAt);
  if (state === 'never') return '';
  const days = daysBeforeRun(reviewed.at, runStartedAt);
  const who = [reviewed.harness, reviewed.model].find((name) => typeof name === 'string' && name !== '');
  const sentence = state === 'stale' && days !== null ? COPY.specs.reviewedLongAgo(reviewed.at, days) : COPY.specs.reviewedOn(reviewed.at, who);
  return `<p data-spec-fact="reviewed" data-reviewed="${state}">${e(sentence)}</p>`;
}

/** What the spec says of the route: its summary (cut), its tags as text and the last AI refresh. */
function specFacts(spec: SpecView, runStartedAt: string): string {
  const chars = spec.summary === undefined ? [] : [...spec.summary];
  const cut = chars.length > SUMMARY_SHOWN;
  const summary = spec.summary === undefined ? '' : `<p data-spec-fact="summary">${e(cut ? chars.slice(0, SUMMARY_SHOWN).join('') : spec.summary)}${cut ? ` <span class="muted">${e(COPY.specs.summaryCut)}</span>` : ''}</p>`;
  const tags = spec.tags.length === 0 ? '' : `<p data-spec-fact="tags"><b>${e(COPY.routes.tags)}</b> ${e(spec.tags.join(' '))}</p>`;
  return summary + tags + reviewedFact(spec, runStartedAt);
}

/** The first URLs of a route that has several, as text with a Copy button each. */
function urlsFold(urls: readonly string[]): string {
  if (urls.length <= 1) return '';
  const more = urls.length > LISTED_URLS ? `<p class="muted">${e(COPY.routes.urlsShown(LISTED_URLS, urls.length))}</p>` : '';
  return `<div data-field="urls">${urlList(urls.slice(0, LISTED_URLS))}${more}</div>`;
}

function rowFold(ctx: PageCtx, f: RouteFacts, widths: readonly number[]): string {
  const body = [
    widths.length === 0 ? '' : valueLine(COPY.routes.loadAt, f, widths, 'loadMs') + valueLine(COPY.routes.lcpAt, f, widths, 'lcpMs'),
    specFacts(f.spec, ctx.report.run.startedAt),
    urlsFold(f.urls),
  ].join('');
  return body === '' ? '' : `<details class="more"><summary>${e(COPY.routes.more)}</summary>${body}</details>`;
}

/** Where the route redirected, one line for each place (D571). */
function redirects(f: RouteFacts): string {
  const said = redirectsOf({ pages: f.passes }).map(redirectWords);
  return said.map((words) => `<p data-part="redirect">${e(words.charAt(0).toUpperCase() + words.slice(1))}</p>`).join('');
}

function routeRow(ctx: PageCtx, f: RouteFacts, widths: readonly number[], ai: AiCoverage | undefined): string {
  const tags = f.spec.tags.filter(isControlTag);
  const attrs = `data-route-row="${e(f.route)}" data-route-state="${f.state}"${tags.length === 0 ? '' : ` data-tags="${e(tags.join(' '))}"`}`;
  const urls = f.urls.length > 1 ? ` <span class="muted">${e(COPY.findings.urls(f.urls.length))}</span>` : '';
  const head = `<div class="head"><a href="#findings" data-route="${e(f.route)}"><code>${e(f.route)}</code></a>${criticalityChip(f.criticality)}${urls}${aiMarks(f.route, ai)}</div>`;
  const purpose = f.spec.purpose === undefined ? '' : `<small>${e(f.spec.purpose)}</small>`;
  const items = f.state === 'unchecked' ? e(COPY.category.unchecked) : countLinks(f.route, f.items);
  // D140: the checks that did not complete are on the row, and only when there are some
  const incompleteIds = [...new Set(f.passes.flatMap((p) => p.incomplete ?? []))];
  const incomplete = incompleteIds.length === 0 ? '' : `<span class="items">${e(COPY.routes.incomplete(incompleteIds))}</span>`;
  const status = `<div class="status"><span class="items">${items}</span>${incomplete}</div>`;
  return `<article ${attrs}>${head}${purpose}${status}${redirects(f)}${sizes(ctx, f, widths)}${rowFold(ctx, f, widths)}</article>`;
}

/** One control per tag in use (a tag of a route in the run that matches the pattern), by name, with the number of its routes. Hidden: only the script shows it. */
function tagFilter(rows: readonly RouteFacts[]): string {
  const counts = new Map<string, number>();
  for (const row of rows) for (const tag of new Set(row.spec.tags.filter(isControlTag))) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  if (counts.size === 0) return '';
  const controls = [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([tag, n]) => `<button type="button" data-tag="${e(tag)}" aria-pressed="false">${e(tag)} <span>${e(COPY.routes.tagCount(n))}</span></button>`);
  return `<div data-part="tag-filter" role="group" aria-label="${e(COPY.routes.tagFilter)}" hidden>${controls.join('')}</div>`;
}

function routesPanel(ctx: PageCtx): string {
  const { counts, widths, rows } = routeFacts(ctx);
  if (rows.length === 0) return panel(COPY.routes.title, '<p>No page passes in this run.</p>', { hint: COPY.routes.howTo, note: '0 routes · 0 page passes' });
  const ai = aiCoverage(ctx);
  const html = (list: readonly RouteFacts[]): string => list.map((f) => routeRow(ctx, f, widths, ai)).join('');
  // a route with a refused page stays in view, though it has no item (D451)
  const folded = (f: RouteFacts): boolean => (f.state === 'clean' || f.state === 'redirected') && !f.passes.some(wasRefused);
  const clean = rows.filter(folded);
  const fold = clean.length === 0 ? '' : `<details data-part="clean-routes"><summary>${e(COPY.routes.clean(clean.length))}</summary>${html(clean)}</details>`;
  const strip = `<p data-part="checked">${e(COPY.routes.checked({ routes: counts.routes, notChecked: counts.notChecked, redirected: counts.redirected }))}</p>`;
  const body = strip + tagFilter(rows) + html(rows.filter((f) => !folded(f))) + fold;
  const note = `${plural(rows.length, 'route', 'routes')} · ${plural(ctx.report.pages.length, 'page pass', 'page passes')}`;
  return panel(COPY.routes.title, body, { hint: COPY.routes.howTo, note });
}

/** The user journey results, one row per journey, in a panel of their own. */
function journeysPanel(ctx: PageCtx): string {
  const { flows } = ctx.report;
  if (flows.length === 0) return '';
  const rows = flows
    .map((f) => {
      const expectation = f.expect
        ? `<p>Expect: ${e(f.expect.text)}: ${e(f.expect.status)}</p>${f.expect.error ? `<p>${e(f.expect.error)}</p>` : ''}${f.expect.proposed === undefined ? '' : `<details><summary>Proposed expectation</summary><pre>${e(JSON.stringify(f.expect.proposed, null, 2))}</pre></details>`}`
        : '';
      return `<tr><td><code>${e(f.route)}</code></td><td>${e(f.flowId)}</td><td>${e(f.viewport)}</td><td>${e(shownStatus(f))}${f.flaky === true ? ' <span class="muted">(flaky: passed on a retry)</span>' : ''}</td><td><ol>${f.steps.map((st) => `<li>${e(st.text)}: ${e(shownStatus(st))}${st.resolvedBy ? ` (${e(st.resolvedBy)})` : ''}${st.error ? ` ${e(st.error)}` : ''}</li>`).join('')}</ol>${expectation}${f.error ? `<p>${e(f.error)}</p>` : ''}</td></tr>`;
    })
    .join('');
  const table = `<table><caption>Flow results</caption><thead><tr><th scope="col">Route</th><th scope="col">Flow</th><th scope="col">Viewport</th><th scope="col">Status</th><th scope="col">Steps</th></tr></thead><tbody>${rows}</tbody></table>`;
  return `<div data-part="journeys">${panel(COPY.routes.journeys, scrollTable('User journeys table', table), { hint: COPY.hint.journeys })}</div>`;
}

export function renderRoutes(ctx: PageCtx): string {
  return [routesPanel(ctx), journeysPanel(ctx)].filter((part) => part !== '').join('\n');
}
