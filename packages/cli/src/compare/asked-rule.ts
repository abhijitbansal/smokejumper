// What a run was asked, as far as the rule of "fixed" reads it (D419): the budgets of the specs of a route, and whether a flow still
// has the step or the expectation a flow finding failed at. A thing that is not asked for any more was taken away, not fixed.
import type { AskedSpec } from '@smokejumper/core';
import type { FailedAt, FlowRec, RunRec } from './record';

type PerfBudgetKey = keyof NonNullable<AskedSpec['budgets']>;

/** The key of `budgets` behind each budget rule of `perf` (`PERF_BUDGET_RULES`; a test holds the two together). */
export const BUDGET_KEYS: Readonly<Record<string, PerfBudgetKey>> = {
  'budget-lcp': 'lcpMs',
  'budget-cls': 'cls',
  'budget-transfer': 'transferKb',
  'budget-requests': 'requests',
};

const byRoute = new WeakMap<RunRec, Map<string, AskedSpec[]>>();

function specsOfRoute(run: RunRec, route: string): readonly AskedSpec[] {
  let routes = byRoute.get(run);
  if (routes === undefined) {
    routes = new Map();
    for (const spec of run.asked?.specs ?? []) {
      const list = routes.get(spec.route);
      if (list === undefined) routes.set(spec.route, [spec]);
      else list.push(spec);
    }
    byRoute.set(run, routes);
  }
  return routes.get(route) ?? [];
}

/**
 * The values of one budget on the specs of a route that ran: empty when none of them sets it. Null when the run does not say: it
 * recorded no specs, or its list is cut and holds no spec of the route.
 */
export function budgetsAsked(run: RunRec, route: string, key: PerfBudgetKey): ReadonlySet<number> | null {
  if (run.asked === null) return null;
  const specs = specsOfRoute(run, route);
  if (specs.length === 0 && run.asked.more > 0) return null;
  const values = specs.filter((s) => s.run === 'yes').flatMap((s) => (s.budgets?.[key] === undefined ? [] : [s.budgets[key] as number]));
  return new Set(values);
}

/** The specs of a route that ran; null when the run does not say (no specs recorded, or a cut list with no spec of the route). */
function ranOn(run: RunRec, route: string): readonly AskedSpec[] | null {
  if (run.asked === null) return null;
  const specs = specsOfRoute(run, route);
  return specs.length === 0 && run.asked.more > 0 ? null : specs.filter((s) => s.run === 'yes');
}

const joined = (values: readonly string[]): string => [...new Set(values)].sort().join('\u0000');

/**
 * Whether the specs of a route ask for another sign-in (`auth`) or count duplicate requests in another way (`crossOrigin`) in one
 * run than in the other (D423). Specs with the same digests ask the same, also when one report was written without these keys.
 */
export function reachDiffers(a: RunRec, b: RunRec, route: string, key: 'auth' | 'crossOrigin'): boolean {
  const [x, y] = [ranOn(a, route), ranOn(b, route)];
  if (x === null || y === null) return false;
  if (joined(x.map((s) => s.digest)) === joined(y.map((s) => s.digest))) return false;
  return joined(valuesOf(x, key)) !== joined(valuesOf(y, key));
}

const valuesOf = (specs: readonly AskedSpec[], key: 'auth' | 'crossOrigin'): string[] => specs.flatMap((s) => (s[key] === undefined ? [] : [String(s[key])]));

/** Whether the specs of a route sign in `now` with every state they signed in with `then`, and with one more: a sign-in was added. */
export function signInAdded(then: RunRec, now: RunRec, route: string): boolean {
  if (!reachDiffers(then, now, route, 'auth')) return false;
  const have = new Set(valuesOf(ranOn(now, route) ?? [], 'auth'));
  return valuesOf(ranOn(then, route) ?? [], 'auth').every((state) => have.has(state));
}

const holds = (flow: FlowRec, at: FailedAt): boolean => (at.part === 'expect' ? flow.expect === at.text : (flow.steps.get(at.text) ?? 0) >= at.nth);

/**
 * Whether the step or the expectation a flow failed at is no longer in that flow. Only a flow that ran to its end says so: a flow
 * that stopped early lists the steps it ran, not all the steps it has. `flows` are the flows of the finding's route and widths.
 */
export function failedPartGone(flows: readonly FlowRec[], flowId: string, failedAt: readonly FailedAt[]): boolean {
  return failedAt.some((at) => {
    const own = flows.filter((fl) => fl.specId === at.specId && fl.flowId === flowId);
    return own.length > 0 && own.every((fl) => fl.finished) && own.some((fl) => !holds(fl, at));
  });
}
