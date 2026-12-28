/**
 * What the code checks found on several routes of a pack, written once with its routes, and what is left for each route
 * alone. A fault of the page frame filled a pack again for every route; a reader needs it once. Pure.
 */
import type { Report } from '@smokejumper/core';
import { codeFindingLines, renderCodeFinding, ruleOf, unmeasured, type CodeFindingLine } from './review-findings';
import { siteValue } from './review-paths';
import { SEVERITY_RANK } from './review-repeats';

type Finding = Report['findings'][number];

/** A line of the code checks that stands for the same findings on each of `routes`, two or more. */
export interface SharedCodeFinding extends CodeFindingLine {
  routes: string[];
}

export interface SplitCodeFindings {
  shared: SharedCodeFinding[];
  /** in the order of the routes given: what each has beyond the shared lines */
  own: CodeFindingLine[][];
}

/** Two findings of two routes are the same when their check, their rule and their words are, less what was measured. */
const sameKey = (f: Finding): string => JSON.stringify([f.source, ruleOf(f), unmeasured(f.message)]);

/** The code findings of the routes of a pack, those that stand on two or more of them apart. No finding is in neither. */
export function splitCodeFindings(routes: readonly string[], findings: readonly Finding[]): SplitCodeFindings {
  const listed = routes.map((route) => findings.filter((f) => f.route === route));
  const seenOn = new Map<string, Set<string>>();
  for (const f of listed.flat()) seenOn.set(sameKey(f), (seenOn.get(sameKey(f)) ?? new Set()).add(f.route));
  const isShared = (f: Finding): boolean => (seenOn.get(sameKey(f))?.size ?? 0) > 1;

  // one line is of one set of routes, so that what it says holds for each of them
  const bySet = new Map<string, { routes: string[]; findings: Map<string, Finding[]> }>();
  for (const f of listed.flat().filter(isShared)) {
    const on = routes.filter((route) => seenOn.get(sameKey(f))?.has(route));
    const group = bySet.get(JSON.stringify(on)) ?? { routes: on, findings: new Map<string, Finding[]>() };
    group.findings.set(sameKey(f), [...(group.findings.get(sameKey(f)) ?? []), f]);
    bySet.set(JSON.stringify(on), group);
  }
  const shared = [...bySet.values()].flatMap((group) => {
    // each finding once, at its worst: the routes can have it at two severities
    const once = [...group.findings.values()].map((same) => same.reduce((a, b) => (SEVERITY_RANK[b.severity] > SEVERITY_RANK[a.severity] ? b : a)));
    return codeFindingLines(once).map((line): SharedCodeFinding => ({ ...line, routes: group.routes }));
  });
  return { shared, own: listed.map((own) => codeFindingLines(own.filter((f) => !isShared(f)))) };
}

/** `on` some of `all`, by the shorter list: those that have it, or those that have not. */
function routesSaid(on: readonly string[], all: readonly string[]): string {
  const without = all.filter((route) => !on.includes(route));
  const named = (routes: readonly string[]): string => routes.map(siteValue).join(', ');
  return without.length < on.length ? `on every route but ${named(without)}` : `on ${named(on)}`;
}

/** The shared lines of `pack.md`: those of every route, then those of some with their routes. */
export function sharedLines(shared: readonly SharedCodeFinding[], all: readonly string[]): string[] {
  const line = (one: SharedCodeFinding): string => renderCodeFinding(one).slice(2);
  const everywhere = shared.filter((one) => one.routes.length === all.length);
  const some = shared.filter((one) => one.routes.length < all.length);
  return [
    ...(everywhere.length > 0 ? ['Reported by the code checks on every route (do not repeat):', '', ...everywhere.map(line), ''] : []),
    ...(some.length > 0 ? ['Reported by the code checks on several routes (do not repeat):', '', ...some.map((one) => `${line(one)}; ${routesSaid(one.routes, all)}`), ''] : []),
  ];
}

/** The shared lines a picture job needs: those that all of its pages have, and for each page those that it alone has of them. */
export function sharedOfJob(shared: readonly SharedCodeFinding[], pages: readonly string[]): { every: SharedCodeFinding[]; each: SharedCodeFinding[][] } {
  const isOfAll = (one: SharedCodeFinding): boolean => pages.every((page) => one.routes.includes(page));
  return { every: shared.filter(isOfAll), each: pages.map((page) => shared.filter((one) => !isOfAll(one) && one.routes.includes(page))) };
}
