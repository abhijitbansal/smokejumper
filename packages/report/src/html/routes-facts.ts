/**
 * What the Routes tab knows of each route before it draws a row: its state, the state of each screen size of the run, its finding
 * counts, its URLs and what its specs say. Every number is read from the report; the order of the rows is decided here.
 */
import { countRun, ranChecks, redirectedAsExpected, wasRefused, type PageResult, type RunCounts } from '@smokejumper/core';
import { routeCounts } from '../card-counts';
import { criticalityOf, levelOf, type Criticality } from '../classify';
import type { PageCtx } from './context';
import type { RouteSpecFacts } from './extras';
import { routesOf } from './references';
import type { COPY } from './copy';

/**
 * `problem`: a Must fix or Should fix item. `unchecked`: the run could not check it (the rule of `countRun.notChecked`).
 * `redirected`: it redirected as its spec expects, so there was nothing to check (D571). `clean`: the rest.
 */
export type RouteState = 'problem' | 'unchecked' | 'redirected' | 'clean';
/** The state of a route at one screen size. */
export type Mark = keyof typeof COPY.routes.mark;

export interface SpecView {
  purpose?: string;
  summary?: string;
  /** every tag of the route's specs, once, in the order they were written; a tag that is no filter control is still here */
  tags: string[];
  reviewed?: { at: string; model?: string; harness?: string };
}

export interface RouteFacts {
  route: string;
  state: RouteState;
  items: { must: number; should: number; look: number };
  criticality: Criticality;
  /** the page passes (`kind: 'page'`) of the route, in report order */
  passes: PageResult[];
  /** one per screen size of the run, in the order of `RoutesFacts.widths` */
  marks: Mark[];
  /** the distinct URLs of the page passes, in report order */
  urls: string[];
  spec: SpecView;
}

export interface RoutesFacts {
  counts: RunCounts;
  widths: number[];
  rows: RouteFacts[];
}

const STATE_ORDER: Record<RouteState, number> = { problem: 0, unchecked: 1, redirected: 2, clean: 2 };
const CRITICALITY_ORDER: Record<Criticality, number> = { high: 0, normal: 1, low: 2 };

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** What the specs of each route say. Several specs of one route are read together: the first purpose, summary and refresh stand, the tags join. A fact is typed and never parsed, so each field is checked. */
function specViews(specs: readonly RouteSpecFacts[] | undefined): Map<string, SpecView> {
  const views = new Map<string, SpecView>();
  for (const fact of specs ?? []) {
    const view = views.get(fact.route) ?? { tags: [] };
    if (view.purpose === undefined && isText(fact.purpose)) view.purpose = fact.purpose;
    if (view.summary === undefined && isText(fact.summary)) view.summary = fact.summary;
    if (view.reviewed === undefined && isText(fact.reviewed?.at)) view.reviewed = fact.reviewed;
    for (const tag of Array.isArray(fact.tags) ? fact.tags : []) if (isText(tag) && !view.tags.includes(tag)) view.tags.push(tag);
    views.set(fact.route, view);
  }
  return views;
}

/**
 * One screen size of one route: no pass is `unchecked`; passes that were all skipped for time are `skipped`; a `page` finding (the
 * run could not look at the page: it did not load, or went elsewhere) is `unchecked`, the same fact that makes the route `unchecked`;
 * a Must fix or Should fix item is `problem`; else a pass the site refused is `unchecked`, so a refusal never reads as no problem.
 */
function markOf(atWidth: readonly PageResult[], hasPageFinding: boolean, hasProblem: boolean): Mark {
  if (atWidth.length === 0) return 'unchecked';
  if (atWidth.every((p) => p.skipped !== undefined)) return 'skipped';
  if (hasPageFinding) return 'unchecked';
  if (hasProblem) return 'problem';
  if (atWidth.some(wasRefused)) return 'unchecked';
  return atWidth.some(redirectedAsExpected) && !atWidth.some(ranChecks) ? 'redirected' : 'ok';
}

interface FindingIndex {
  items: Map<string, { must: number; should: number; look: number }>;
  /** `route\nwidth` of an unsuppressed Must fix or Should fix finding */
  problemAt: Set<string>;
  /** `route\nwidth` of an unsuppressed `page` finding, and the routes that have one */
  pageAt: Set<string>;
  pageRoutes: Set<string>;
}

const keyOf = (route: string, width: number): string => `${route}\n${width}`;

/** The items are cards, as every count of the page is; a width has a problem where a finding of a Must fix or Should fix card is. */
function indexFindings(ctx: PageCtx): FindingIndex {
  const index: FindingIndex = { items: routeCounts(ctx.groups), problemAt: new Set(), pageAt: new Set(), pageRoutes: new Set() };
  for (const group of ctx.groups) {
    const level = levelOf(group);
    for (const f of group.members) {
      if (f.status === 'suppressed') continue;
      if (f.source === 'page') {
        index.pageRoutes.add(f.route);
        for (const width of f.viewports) index.pageAt.add(keyOf(f.route, width));
      } else if (level === 'must' || level === 'should') {
        for (const width of f.viewports) index.problemAt.add(keyOf(f.route, width));
      }
    }
  }
  return index;
}

/** The order of the rows: state, then criticality, then the most Must fix items, then the most Should fix, then the route. */
function byRow(a: RouteFacts, b: RouteFacts): number {
  return (
    STATE_ORDER[a.state] - STATE_ORDER[b.state]
    || CRITICALITY_ORDER[a.criticality] - CRITICALITY_ORDER[b.criticality]
    || b.items.must - a.items.must
    || b.items.should - a.items.should
    || (a.route < b.route ? -1 : a.route > b.route ? 1 : 0)
  );
}

export function routeFacts(ctx: PageCtx): RoutesFacts {
  const counts = countRun(ctx.report);
  const index = indexFindings(ctx);
  const specs = specViews(ctx.extras.specs);
  const passesOf = new Map<string, PageResult[]>();
  for (const p of ctx.report.pages) {
    if (p.kind !== 'page') continue;
    const own = passesOf.get(p.route);
    if (own === undefined) passesOf.set(p.route, [p]);
    else own.push(p);
  }
  const rows = routesOf(ctx).map((route): RouteFacts => {
    const passes = passesOf.get(route) ?? [];
    const items = index.items.get(route) ?? { must: 0, should: 0, look: 0 };
    const sentOn = !passes.some(ranChecks) && passes.some(redirectedAsExpected);
    const unchecked = (!passes.some(ranChecks) && !sentOn) || index.pageRoutes.has(route);
    return {
      route,
      state: unchecked ? 'unchecked' : items.must + items.should > 0 ? 'problem' : sentOn ? 'redirected' : 'clean',
      items,
      criticality: criticalityOf(route, ctx.extras.specs),
      passes,
      marks: counts.widths.map((w) => markOf(passes.filter((p) => p.viewport === w), index.pageAt.has(keyOf(route, w)), index.problemAt.has(keyOf(route, w)))),
      urls: [...new Set(passes.map((p) => p.url))],
      spec: specs.get(route) ?? { tags: [] },
    };
  });
  return { counts, widths: counts.widths, rows: rows.sort(byRow) };
}
