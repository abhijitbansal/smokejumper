// A crawl whose sign-in is missing because GitHub gives the run no secrets (0.10.0): it looks at the public pages and at the login page,
// and a page that only needs the sign-in is no problem of the app.
import type { Spec } from '@smokejumper/spec';
import { routeOfUrl, specClaimsRoute } from './hash-page';
import type { LinkStatusCache, RunPlan } from './types';

/** The spec of a route: one that names it, else the first whose pattern covers it (`specClaimsRoute`). */
export function specForRoute(specs: readonly Spec[], route: string): Spec | undefined {
  return specs.find((s) => s.frontmatter.route === route) ?? specs.find((s) => specClaimsRoute(s.frontmatter.route, route));
}

/** Whether an address is the page of a spec that is not run for want of its sign-in. */
export function isWithheldPage({ crawl }: RunPlan, address: string): boolean {
  if (crawl?.withheld === undefined || crawl.withheld.specs.length === 0) return false;
  const spec = specForRoute(crawl.withheld.all, routeOfUrl(new URL(address)));
  return spec !== undefined && crawl.withheld.specs.includes(spec);
}

/** Whether the page of an address would have been asked for with a sign-in that was withheld. */
export function lacksSignIn(plan: RunPlan, address: string): boolean {
  if (plan.crawl?.withheld === undefined) return false;
  if (isWithheldPage(plan, address)) return true;
  // a spec that signs in by itself still has its own sign-in
  return plan.crawl.withheld.crawl && specForRoute(plan.specs, routeOfUrl(new URL(address)))?.frontmatter.auth === undefined;
}

/**
 * `links` for the check of the links of a page: one to the page of a withheld spec is not asked for, and a 403 to a visitor without the
 * sign-in says that the page is there. A 404 stays a broken link: a page that hides so cannot be told from one that is gone.
 */
export function withoutWithheld(plan: RunPlan, links: LinkStatusCache): LinkStatusCache {
  if (plan.crawl?.withheld === undefined) return links;
  return {
    check: async (url, again) => {
      if (isWithheldPage(plan, url)) return { status: null, method: 'HEAD', skipped: true };
      const answer = await links.check(url, again);
      return answer.status === 403 && lacksSignIn(plan, url) ? { ...answer, status: null, skipped: true } : answer;
    },
  };
}

/** Why a crawl ends (exit 2) when its start page is behind the login of another site. */
export const noPageWithoutSignIn = (start: string, place: string): string => `cannot crawl ${start}: without the sign-in it goes to ${place}, so there is no page to check`;
