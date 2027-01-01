// A crawl whose sign-in is missing because GitHub gives the run no secrets (0.10.0): it looks at the public pages and at the login page,
// and a page that only needs the sign-in is no problem of the app.
import type { Spec } from '@smokejumper/spec';
import { routeOfUrl, specClaimsRoute } from './hash-page';
import type { RunPlan } from './types';

/** The spec of a route: one that names it, else the first whose pattern covers it (`specClaimsRoute`). */
export function specForRoute(specs: readonly Spec[], route: string): Spec | undefined {
  return specs.find((s) => s.frontmatter.route === route) ?? specs.find((s) => specClaimsRoute(s.frontmatter.route, route));
}

/** The spec whose sign-in was withheld that an address belongs to, when no other spec names it more closely. */
function withheldSpecOf({ specs, crawl }: RunPlan, address: string): Spec | undefined {
  const withheld = crawl?.withheld?.specs ?? [];
  if (withheld.length === 0) return undefined;
  const spec = specForRoute([...withheld, ...specs], routeOfUrl(new URL(address)));
  return spec !== undefined && withheld.includes(spec) ? spec : undefined;
}

/** Whether an address is the page of a spec that is not run for want of its sign-in. */
export const isWithheldPage = (plan: RunPlan, address: string): boolean => withheldSpecOf(plan, address) !== undefined;

/** Whether the page of an address would have been asked for with a sign-in that was withheld. */
export function lacksSignIn(plan: RunPlan, address: string): boolean {
  if (plan.crawl?.withheld === undefined) return false;
  if (isWithheldPage(plan, address)) return true;
  // a spec that signs in by itself still has its own sign-in
  return plan.crawl.withheld.crawl && specForRoute(plan.specs, routeOfUrl(new URL(address)))?.frontmatter.auth === undefined;
}
