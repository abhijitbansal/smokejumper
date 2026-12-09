/** One warning of one pass: the page pass or the flows pass of `route` at `width`. */
export interface PassWarning {
  route: string;
  kind: 'page' | 'flows';
  width: number;
  message: string;
}

/**
 * The run's pass warnings as report lines, in an order that does not depend on which pass finished first (D203).
 * A message that does not depend on the width is one line for the route and kind, naming every width that gave it,
 * `/pricing@375,768,1440: <message>` (widths ascending; the flows pass reads `/pricing@1440 (flows): <message>`).
 * The lines are sorted with `localeCompare`.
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
      return `${route}@${at}${kind === 'flows' ? ' (flows)' : ''}: ${message}`;
    })
    .sort((a, b) => a.localeCompare(b));
}
