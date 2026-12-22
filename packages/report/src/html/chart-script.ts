/**
 * The second script of `report.html`, only on a page with a chart (D415): the Chart.js bundle and the code that draws with it, as one
 * constant text with one hash. The page loads nothing: the library is in the page.
 */
import { createHash } from 'node:crypto';
import { CHART_DRAW } from './chart-draw';
import { CHART_BUNDLE } from './vendor/chart-bundle';

export const CHART_SCRIPT = `${CHART_BUNDLE}\n${CHART_DRAW}`;

const HASH = createHash('sha256').update(CHART_SCRIPT).digest('base64');

/** base64 of the sha256 of `CHART_SCRIPT`: the second value the CSP of such a page allows. */
export function chartScriptHash(): string {
  return HASH;
}
