/**
 * The lists of one comparison on the Compare tab: problems that fail the run now, new, fixed, and the pages that got slower or
 * faster. Every list is cut to the caps of `extras.ts` here as well as by the CLI, so a hand-edited report cannot make the page large.
 * A list with no row is left out (the comparison closes with one sentence that names the empty ones), and a cut list says how many more there are. Every text is a report's text and is escaped.
 */
import { escapeHtml as e } from '../escape';
import { visible } from './shown';
import type { PageCtx } from './context';
import { COPY } from './copy';
import { COMPARE_LIST_MAX, COMPARE_MESSAGE_MAX, type ComparePage, type CompareProblem, type PageList, type ProblemList } from './extras';
import { fmtBytes, fmtMs, levelChip } from './parts';
import { runWidths } from './perf-slow';

const ELLIPSIS = '…';

/** A message cut to the cap of the comparison, with an ellipsis when it was cut. */
export function cut(text: string, max = COMPARE_MESSAGE_MAX): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}${ELLIPSIS}`;
}

/** The title of each list. */
const TITLES = {
  gating: COPY.compare.lists.gating,
  fresh: COPY.compare.lists.fresh,
  fixed: COPY.compare.lists.fixed,
  slower: COPY.compare.lists.slower,
  faster: COPY.compare.lists.faster,
} as const;
export type ListKind = keyof typeof TITLES;

/** What every list of one page needs, worked out once: the card of each finding of this run, and the screen sizes of this run. */
export interface ListEnv {
  cards: Map<string, string>;
  widths: number[];
  screens: PageCtx['report']['run']['screens'];
}

/** The id of the card of a finding of this run on the Findings tab: a member of a group has an address of its own, which shows that member (D414). */
export function listEnv(ctx: PageCtx): ListEnv {
  const cards = new Map<string, string>();
  for (const group of ctx.groups) for (const member of group.members) cards.set(member.id, member.id);
  return { cards, widths: runWidths(ctx.report), screens: ctx.report.run.screens };
}

function problemRow(kind: 'gating' | 'fresh' | 'fixed', p: CompareProblem, env: ListEnv): string {
  // a fixed problem is no longer on this page: its level is a word and takes no level colour, so it does not read as a verdict on this run
  const level = kind === 'fixed' ? `<span class="cmp-level">${e(COPY.level[p.level])}</span>` : levelChip(p.level);
  const card = p.id === undefined ? undefined : env.cards.get(p.id);
  // the earlier runs are not part of this report, so their words are made visible here
  const message = e(cut(visible(p.message)));
  const text = kind !== 'fixed' && card !== undefined ? `<a href="#finding-${e(card)}">${message}</a>` : message;
  const others = p.moreRoutes ?? Math.max(0, p.routes - 1);
  const where = COPY.widths(p.viewports, env.widths, env.screens);
  const extent = [others > 0 ? COPY.compare.moreRoutes(others) : '', where].filter((part) => part !== '').join(', ');
  return `<li data-cmp-row="${kind}" data-cmp-level="${e(p.level)}"><span class="cmp-state">${e(COPY.compare.state[kind])}</span> ${level} <span class="cmp-text">${text}</span> <span class="muted"><code>${e(p.route)}</code>${extent === '' ? '' : ` ${e(extent)}`}</span></li>`;
}

const measured = (value: number | null, format: (n: number) => string): string => (value === null ? COPY.compare.page.notMeasured : format(value));

/** What changed on a page in words: `LCP 3.1 s, was 1.5 s; transfer 2.4 MB, was 1.1 MB`. `time` writes a duration (the Performance tab says `1.5 s` where this tab says `820 ms`). */
export function metricWords(page: ComparePage, time: (ms: number) => string = fmtMs): string {
  const parts: string[] = [];
  if (page.changed.includes('lcp')) parts.push(COPY.compare.page.lcp(measured(page.now.lcpMs, time), measured(page.before.lcpMs, time)));
  if (page.changed.includes('transfer')) parts.push(COPY.compare.page.transfer(measured(page.now.transferBytes, fmtBytes), measured(page.before.transferBytes, fmtBytes)));
  return parts.join('; ');
}

function pageRow(kind: 'slower' | 'faster', page: ComparePage, env: ListEnv): string {
  const where = COPY.widths([page.viewport], env.widths, env.screens);
  return `<li data-cmp-page="${e(`${page.path}@${page.viewport}`)}" data-cmp-row="${kind}"><code>${e(page.path)}</code>${where === '' ? '' : ` <span class="muted">${e(where)}</span>`} ${e(metricWords(page))}</li>`;
}

/** How many a list holds: the whole count the data gives, or the rows it has when that is more. */
export const sizeOf = (list: ProblemList | PageList): number => Math.max(list.total, list.rows.length);

/** One titled list: the title with the whole count, then the rows (at most the cap), then "and N more" when the list was cut. An empty list is `''`: the comparison names it once, in one closing sentence. */
function titled(kind: ListKind, given: number, rows: readonly string[]): string {
  const total = Math.max(given, rows.length);
  if (total === 0) return '';
  const left = total - rows.length;
  const more = left > 0 ? `<p class="muted" data-cmp-more="${kind}">${e(COPY.compare.lists.more(left))}</p>` : '';
  return `<h4>${e(TITLES[kind](total))}</h4><ul class="cmp-list" data-cmp-list="${kind}">${rows.join('')}</ul>${more}`;
}

export function problemList(kind: 'gating' | 'fresh' | 'fixed', list: ProblemList, env: ListEnv): string {
  return titled(kind, list.total, list.rows.slice(0, COMPARE_LIST_MAX).map((p) => problemRow(kind, p, env)));
}

export function pageList(kind: 'slower' | 'faster', list: PageList, env: ListEnv): string {
  return titled(kind, list.total, list.rows.slice(0, COMPARE_LIST_MAX).map((p) => pageRow(kind, p, env)));
}
