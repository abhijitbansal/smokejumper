/**
 * The first key of the fix order: what the visitor loses. Severity alone let a rule that its library rates critical stand above
 * a dead link. It only orders the list: no level, gate or count reads it.
 */
import type { Finding } from '@smokejumper/core';
import type { FindingGroup } from '../groups';

/** Worst first: the page does not work; something is missing or cannot be reached; some visitors cannot use a control; the rest. */
export const BROKEN = 0;
export const MISSING = 1;
export const UNUSABLE = 2;
export const OTHER = 3;

/**
 * A sideways scroll of fewer pixels than this is among the rest. It is `FARTHER_PX` of the overflow check
 * (`packages/checks/src/overflow.ts`), the distance below which the check itself does not name a second cause beside the first;
 * its only other limit, 1 px, is what it takes for rounding. `report` cannot import `checks` (D14), so the number stands here.
 */
const FEW_PIXELS = 40;

/** The axe rules whose fault leaves a control or a link that some visitors cannot use: no name, no label, or no way there by keyboard. */
const CONTROL_RULES: ReadonlySet<unknown> = new Set([
  'area-alt', 'aria-command-name', 'aria-dialog-name', 'aria-hidden-body', 'aria-hidden-focus', 'aria-input-field-name',
  'aria-toggle-field-name', 'aria-treeitem-name', 'button-name', 'frame-focusable-content', 'input-button-name', 'input-image-alt',
  'label', 'link-name', 'nested-interactive',
  'scrollable-region-focusable', 'select-name', 'server-side-image-map', 'summary-name',
]);

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** A sideways scroll is missing content, unless the check measured a few pixels only; with no measure nothing says it is small. */
function overflowLoss(d: Record<string, unknown>): number {
  if (d.kind !== 'page-scroll') return MISSING;
  const { rightEdge, viewportWidth } = d;
  return isNumber(rightEdge) && isNumber(viewportWidth) && rightEdge - viewportWidth < FEW_PIXELS ? OTHER : MISSING;
}

/** The last two labels of a host: `www.shop.example` and `static.shop.example` are one site. Too wide for a suffix such as `co.uk`, which only leaves a problem where it was. */
const siteOfHost = (host: string): string => (/^[\d.:[\]]+$/.test(host) ? host : host.split('.').slice(-2).join('.'));

/**
 * A script of another site that did not load: an analytics tag, most often, that a blocker or that site stopped. A picture of
 * another site is seen missing. One that its server answered with an error, on a page that shows nothing, is taken for the
 * app's own bundle on another domain (D641).
 */
function isOthersFile({ source, request, url, details }: Finding): boolean {
  if (source !== 'failed-requests' || request?.resourceType !== 'script' || !URL.canParse(request.url) || !URL.canParse(url)) return false;
  if (request.status !== undefined && details?.blankPage === true) return false;
  return siteOfHost(new URL(request.url).hostname) !== siteOfHost(new URL(url).hostname);
}

/** Whether all that a group says is that scripts of another site did not load. */
export const isOthersScript = (g: FindingGroup): boolean => g.members.every(isOthersFile);

/** By source; a source with no entry is among the rest. */
const LOSS: Partial<Record<Finding['source'], (f: Finding) => number>> = {
  page: () => BROKEN,
  flow: () => BROKEN,
  console: (f) => (f.message.startsWith('Uncaught exception') ? BROKEN : OTHER),
  'broken-links': () => MISSING,
  'failed-requests': (f) => (isOthersFile(f) ? OTHER : MISSING),
  overflow: (f) => overflowLoss(f.details ?? {}),
  layout: (f) => (f.details?.ruleId === 'covered' ? MISSING : OTHER),
  a11y: (f) => (CONTROL_RULES.has(f.details?.ruleId) ? UNUSABLE : OTHER),
};

/**
 * The class of a group, lowest first: that of its worst member. A `console.error` that repeats a failed request is among the
 * rest and so stands behind that request; an uncaught exception that names one stays above it, for the page broke.
 */
export const lossOf = (g: FindingGroup): number => Math.min(...g.members.map((m) => LOSS[m.source]?.(m) ?? OTHER));
