/** One warning of one pass: the page pass or the flows pass of `route` at `width`. */
export interface PassWarning {
  route: string;
  kind: 'page' | 'flows';
  width: number;
  message: string;
}

/** How the warning of a page that stopped answering begins (D291): it is usually the cause of an exit code 3 (not when only the links, the page size or a crop were lost), so it is shown first. */
export const STALL_WARNING_PREFIX = 'the page did not answer a read';

/**
 * What `pages[].incomplete` lists, beside check ids, when a crawl could not read the links of its start page: the crawl then
 * looked for no other page. It stays on the page of a draft spec too, since it is not a finding of that page.
 */
export const UNREAD_LINKS = 'links';

/**
 * What `pages[].incomplete` lists on the start page of a signed-in crawl whose every link was sent to another origin: no
 * linked page was checked, and the sign-in may be lost. It too stays on the page of a draft spec.
 */
export const LOST_SIGN_IN = 'sign-in';

/**
 * What `pages[].incomplete` lists on a page of a crawl that the site refused (403 or 429, D451; a 405 that turns the visit away, D570): no check ran on it. It too
 * stays on the page of a draft spec.
 */
export const REFUSED = 'refused';

const CRAWL_MARKS: ReadonlySet<string> = new Set([UNREAD_LINKS, LOST_SIGN_IN, REFUSED]);

/** Whether an entry of `pages[].incomplete` is the id of a check, and not one of the marks of a crawl. */
export const isCheckId = (id: string): boolean => !CRAWL_MARKS.has(id);

/**
 * The run's pass warnings as report lines, in an order that does not depend on which pass finished first (D203).
 * A message that does not depend on the width is one line for the route and kind, naming every width that gave it,
 * `/pricing@375,768,1440: <message>` (widths ascending; the flows pass reads `/pricing@1440 (flows): <message>`).
 * The lines are sorted with `localeCompare`, the stall warnings (`STALL_WARNING_PREFIX`) before the others: the Markdown
 * report cuts its table of warnings at a number of rows.
 */
export function mergePassWarnings(items: readonly PassWarning[]): string[] {
  const groups = new Map<string, { route: string; kind: PassWarning['kind']; message: string; widths: Set<number> }>();
  for (const { route, kind, width, message } of items) {
    const key = JSON.stringify([route, kind, message]);
    const group = groups.get(key) ?? { route, kind, message, widths: new Set<number>() };
    group.widths.add(width);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ route, kind, message, widths }) => {
      const at = [...widths].sort((a, b) => a - b).join(',');
      return { stalled: message.startsWith(STALL_WARNING_PREFIX), line: `${route}@${at}${kind === 'flows' ? ' (flows)' : ''}: ${message}` };
    })
    .sort((a, b) => Number(b.stalled) - Number(a.stalled) || a.line.localeCompare(b.line))
    .map((entry) => entry.line);
}
