/**
 * The page of `report --live` (D413): `report.html` as `renderHtml` draws it, with a part added to its script that shows Save and
 * Undo, the token that part sends, its style, and a policy that lets it ask the server it came from. It is made from the drawn
 * page, so the page on disk and its policy are those of `renderHtml`: nothing live is ever in them.
 */
import { createHash } from 'node:crypto';
import type { Report } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import { dataBlock } from './embed';
import type { ReportExtras } from './extras';
import { renderHtml } from './render';
import { csp, SCRIPT, scriptHash } from './script';
import { LIVE_CSS, LIVE_PART } from './script-live';

/** The end of the script's one closure: the live part goes before it, and shares what the page's script knows. */
const CLOSURE_END = '})();';
const LIVE_SCRIPT = `${SCRIPT.slice(0, -CLOSURE_END.length)}${LIVE_PART}\n${CLOSURE_END}`;
const LIVE_HASH = createHash('sha256').update(LIVE_SCRIPT).digest('base64');

/** `page` with `part`, which it must hold, written as `with_`; a function, so no `$` of the text is read as a pattern. */
function swap(page: string, part: string, with_: string): string {
  if (!page.includes(part)) throw new Error('the live report cannot be made from this page');
  return page.replace(part, () => with_);
}

export function renderLiveHtml(report: Report, extras: ReportExtras, token: string): { html: string; policy: string } {
  const disk = renderHtml(report, extras);
  const charts = disk.includes(`content="${e(csp(true))}"`);
  const policy = `${csp(charts).replace(scriptHash(), () => LIVE_HASH)}; connect-src 'self'`;
  // each part is the first of its kind in the page, before any word of the report
  const allowed = swap(disk, `content="${e(csp(charts))}"`, `content="${e(policy)}"`);
  const scripted = swap(allowed, `<script>${SCRIPT}</script>`, `<script>${LIVE_SCRIPT}</script>`);
  const html = swap(scripted, '</head>', `<style data-live>${LIVE_CSS}</style>\n${dataBlock('sj-live', { token })}\n</head>`);
  return { html, policy };
}
