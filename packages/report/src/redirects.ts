/** The redirects of a run (D571), said once for every surface that names them. */
import type { Report } from '@smokejumper/core';

export interface Redirect {
  route: string;
  /** where it landed: a route of its own origin */
  to: string;
  /** its spec expects it, so nothing was checked on the page; else the checks ran where it landed */
  expected: boolean;
}

/** What a redirect is, after the route it left: the words of the Routes tab, the terminal and summary.md. */
export const redirectWords = ({ to, expected }: Pick<Redirect, 'to' | 'expected'>): string =>
  expected ? `redirects as expected to ${to}` : `redirects to ${to}; the checks ran there`;

/** Each route that redirected, once for each place it landed, in report order. */
export function redirectsOf(report: Pick<Report, 'pages'>): Redirect[] {
  const found = new Map<string, Redirect>();
  for (const { route, kind, redirect } of report.pages) {
    if (kind !== 'page' || redirect === undefined) continue;
    const key = JSON.stringify([route, redirect.to, redirect.expected]);
    if (!found.has(key)) found.set(key, { route, to: redirect.to, expected: redirect.expected });
  }
  return [...found.values()];
}
