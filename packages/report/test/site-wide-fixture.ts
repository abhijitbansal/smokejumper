import type { Finding, PageResult, Report } from '@smokejumper/core';
import { finding, report } from './helpers';

export const routeAt = (i: number): string => `/p${i}`;
export const routesUpTo = (n: number): string[] => Array.from({ length: n }, (_, i) => routeAt(i + 1));

export const page = (route: string, over: Partial<PageResult> = {}): PageResult => ({
  route, url: `http://localhost:3100${route}`, viewport: 375, kind: 'page', status: 200, durationMs: 10, metrics: {}, ...over,
});

/** One finding of one problem on `route`: advice by default, with an id of its own. */
export function on(route: string, key: string, over: Partial<Finding> = {}): Finding {
  const id = `${key}${route}`.replace(/\W/g, '-');
  return finding({
    id, fingerprint: id.padEnd(64, '0'), groupKey: key, source: 'a11y', severity: 'medium', gating: false, route, url: `http://localhost:3100${route}`,
    message: `problem ${key}`, selector: 'header > a.logo', details: { ruleId: 'link-name' }, evidence: {}, ...over,
  });
}

/** A `missing-headers` finding for the header `subject` on `route`. */
export const header = (route: string, subject: string, over: Partial<Finding> = {}): Finding =>
  on(route, `hdr-${subject}`, {
    source: 'security', severity: 'low', selector: undefined, message: `missing-headers: the document response has no ${subject}`,
    details: { ruleId: 'missing-headers', subject }, ...over,
  });

/** A report over `routes` pages, all checked, with these findings. */
export const siteReport = (routes: readonly string[], findings: Finding[], over: Partial<Report> = {}): Report => report(findings, { pages: routes.map((r) => page(r)), ...over });
