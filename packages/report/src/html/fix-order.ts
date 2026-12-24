/**
 * The first key of the fix order: what the visitor loses. Severity alone let a rule that its library rates critical stand above
 * a dead link. It only orders the list: no level, gate or count reads it.
 */
import type { Finding } from '@smokejumper/core';
import type { FindingGroup } from '../groups';

/** Worst first: the page does not work; something is missing or cannot be reached; some visitors cannot use a control; the rest. */
const BROKEN = 0;
const MISSING = 1;
const UNUSABLE = 2;
const OTHER = 3;

/**
 * A sideways scroll of fewer pixels than this is among the rest. It is `FARTHER_PX` of the overflow check
 * (`packages/checks/src/overflow.ts`), the distance below which the check itself does not name a second cause beside the first;
 * its only other limit, 1 px, is what it takes for rounding. `report` cannot import `checks` (D14), so the number stands here.
 */
const FEW_PIXELS = 40;

/** The axe rules whose fault leaves a control or a link that some visitors cannot use: no name, no label, or no way there by keyboard. */
const CONTROL_RULES: ReadonlySet<unknown> = new Set([
  'area-alt', 'aria-command-name', 'aria-hidden-focus', 'aria-input-field-name', 'aria-toggle-field-name', 'aria-treeitem-name',
  'button-name', 'frame-focusable-content', 'input-button-name', 'input-image-alt', 'label', 'link-name', 'nested-interactive',
  'scrollable-region-focusable', 'select-name', 'server-side-image-map', 'summary-name',
]);

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A sideways scroll is missing content, unless the check measured a few pixels only; with no measure nothing says it is small. */
function overflowLoss(d: Record<string, unknown>): number {
  if (d.kind !== 'page-scroll') return MISSING;
  const { rightEdge, viewportWidth } = d;
  return isNumber(rightEdge) && isNumber(viewportWidth) && rightEdge - viewportWidth < FEW_PIXELS ? OTHER : MISSING;
}

/** By source; a source with no entry is among the rest. */
const LOSS: Partial<Record<Finding['source'], (f: Finding) => number>> = {
  page: () => BROKEN,
  flow: () => BROKEN,
  console: (f) => (f.message.startsWith('Uncaught exception') ? BROKEN : OTHER),
  'broken-links': () => MISSING,
  'failed-requests': () => MISSING,
  overflow: (f) => overflowLoss(f.details ?? {}),
  layout: (f) => (f.details?.ruleId === 'covered' ? MISSING : OTHER),
  a11y: (f) => (CONTROL_RULES.has(f.details?.ruleId) ? UNUSABLE : OTHER),
};

/** Characters that carry an address on: a path followed by one of them is another address. */
const PATH_CHAR = /[\w\-.~%/]/;

/** Whether `text` holds `path` as a whole address: `/api/cart` is not in `/api/cart-items`. */
function namesPath(text: string, path: string): boolean {
  for (let at = text.indexOf(path); at !== -1; at = text.indexOf(path, at + 1)) {
    const next = text[at + path.length];
    if (next === undefined || !PATH_CHAR.test(next)) return true;
  }
  return false;
}

/** The paths of the failed requests of each route; a path of one slash says nothing about what was asked. */
function failedPaths(groups: readonly FindingGroup[]): Map<string, string[]> {
  const paths = new Map<string, string[]>();
  for (const m of groups.flatMap((g) => (g.first.source === 'failed-requests' ? g.members : []))) {
    const address = m.request?.url;
    if (address === undefined || !URL.canParse(address)) continue;
    const { pathname } = new URL(address);
    if (pathname.length > 1) paths.set(m.route, [...(paths.get(m.route) ?? []), pathname]);
  }
  return paths;
}

/**
 * The class of each group of the list, lowest first, found by the id of its first finding. A console message that names the
 * address of a failed request of its route, also on the list, only repeats it, so it is among the rest and stands behind that
 * request.
 */
export function lossesOf(groups: readonly FindingGroup[]): (g: FindingGroup) => number {
  const failed = failedPaths(groups);
  const repeats = (m: Finding): boolean => m.source === 'console' && (failed.get(m.route) ?? []).some((path) => namesPath(m.message, path));
  const losses = new Map(groups.map((g) => [g.first.id, Math.min(...g.members.map((m) => (repeats(m) ? OTHER : (LOSS[m.source]?.(m) ?? OTHER))))] as const));
  return (g) => losses.get(g.first.id) ?? OTHER;
}
