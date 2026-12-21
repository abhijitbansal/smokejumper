import { COMPARE_LIST_MAX, COMPARE_MESSAGE_MAX, type CompareProblem, type ProblemList } from '@smokejumper/report';
import type { Problem } from './rule';

const LEVEL_ORDER = { must: 0, should: 1, look: 2, ignored: 3 } as const;
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const cutMessage = (text: string): string => (text.length <= COMPARE_MESSAGE_MAX ? text : `${text.slice(0, COMPARE_MESSAGE_MAX - 1)}…`);

function rowOf(problem: Problem, withId: boolean): CompareProblem {
  const members = [...problem.findings].sort((a, b) => byText(a.route, b.route) || byText(a.id, b.id));
  const [first] = members;
  if (first === undefined) throw new Error('a problem has at least one finding');
  const routes = new Set(members.map((m) => m.route));
  const row: CompareProblem = {
    groupKey: problem.groupKey,
    source: first.source,
    level: problem.level,
    route: first.route,
    routes: routes.size,
    viewports: [...new Set(members.flatMap((m) => m.viewports))].sort((a, b) => a - b),
    message: cutMessage(first.message),
  };
  // the id links to the Findings tab, which is this run's: an earlier run's finding has no row there
  if (withId) row.id = first.id;
  if (routes.size > 1) row.moreRoutes = routes.size - 1;
  return row;
}

/** One row for each problem, by level (must first), source, route and key; at most 20 rows, `total` counts all. `withId`: the findings are this run's. */
export function problemRows(problems: readonly Problem[], withId: boolean): ProblemList {
  const rows = problems.map((p) => rowOf(p, withId));
  rows.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || byText(a.source, b.source) || byText(a.route, b.route) || byText(a.groupKey, b.groupKey));
  return { rows: rows.slice(0, COMPARE_LIST_MAX), total: rows.length };
}
