// The rule `unreachable` of the `keyboard` check (D602): a control that a mouse can use and Tab cannot reach. Everything
// that may be reached another way (arrow keys, a control beside it that does the same) is left alone.
import type { JSHandle, Page } from 'playwright';
import { namedOf } from './keyboard-rules';
import type { CssPath, Named } from './keyboard-scan';
import { flagOf, listOf, recordOf } from './scan-answer';

export interface Candidate extends Named {
  /** It has a click handler that the page shows, or says by its role that it is a control. */
  handles: boolean;
}

/** The most elements with a pointer that one page hands over. */
const MOST = 60;

/**
 * Runs in the page: the outermost elements with the pointer of a control that are neither focusable nor around or inside
 * one. Nothing while a modal is open, as what lies behind it is not to be reached.
 */
export function pointerOnly([cssPath, patterns, most]: [CssPath, string[], number]): Candidate[] {
  const shown = (el: Element): boolean => el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  if (document.querySelector('dialog:modal') !== null || [...document.querySelectorAll('[aria-modal="true"]')].some(shown)) return [];
  const focusable = 'a[href], area[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable]:not([contenteditable="false"]), audio[controls], video[controls]';
  const skipped = 'label, [aria-hidden="true"], [inert], [disabled], [aria-disabled="true"], [role="tablist"], [role="menu"], [role="menubar"], [role="radiogroup"], [role="grid"], [role="treegrid"], [role="listbox"], [role="tree"], [role="toolbar"], [role="combobox"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="gridcell"], [role="treeitem"], [role="radio"]';
  const widget = /calendar|date-?picker|picker|player|carousel|swiper|slider/i;
  const nameOf = (el: Element): string =>
    (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('title') || el.querySelector('img')?.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
  const named = new Set([...document.querySelectorAll(focusable)].map((el) => nameOf(el).toLowerCase()).filter(Boolean));
  const inWidget = (el: Element): boolean => {
    for (let node: Element | null = el; node; node = node.parentElement) if (widget.test(node.getAttribute('class') ?? '')) return true;
    return false;
  };
  const beyondReach = (el: HTMLElement): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.right <= 0 || r.bottom + window.scrollY <= 0 || r.width * r.height > innerWidth * innerHeight * 0.5) return true;
    if (!shown(el) || getComputedStyle(el).pointerEvents === 'none') return true;
    const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
    // what lies over it takes the click; below the screen no point can be asked
    const hit = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight ? document.elementFromPoint(x, y) : el;
    return hit === null || !el.contains(hit);
  };
  const reachedBeside = (el: HTMLElement, name: string): boolean => {
    if (name !== '') return named.has(name.toLowerCase());
    // a nameless element in a box hardly larger than itself, beside a control, is part of that control
    const around = el.parentElement!.getBoundingClientRect();
    const own = el.getBoundingClientRect();
    return around.width * around.height <= own.width * own.height * 4 && el.parentElement!.querySelector(focusable) !== null;
  };
  const handles = (el: HTMLElement): boolean => {
    const react = Object.keys(el).find((key) => key.startsWith('__reactProps$'));
    const record = el as unknown as Record<string, { onClick?: unknown } | undefined>;
    return el.onclick !== null || /^(?:button|link)$/.test(el.getAttribute('role') ?? '') || record[react ?? '']?.onClick !== undefined || record['_vei']?.onClick !== undefined;
  };
  const found: Candidate[] = [];
  for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
    if (found.length >= most) break;
    if (getComputedStyle(el).cursor !== 'pointer' || getComputedStyle(el.parentElement!).cursor === 'pointer') continue;
    if (el.tagName.includes('-') || el.shadowRoot !== null) continue;
    if (el.closest(focusable) !== null || el.querySelector(focusable) !== null || el.closest(skipped) !== null) continue;
    const name = nameOf(el);
    if (inWidget(el) || beyondReach(el) || reachedBeside(el, name)) continue;
    const ignored = patterns.findIndex((pattern) => el.closest(pattern) !== null);
    found.push({ selector: cssPath(el), name: name.slice(0, 200), ignored, handles: handles(el) });
  }
  return found;
}

/** Whether a script listens for a click on the element: the browser's own list, which no page script can read. */
async function listensForClick(page: Page, selectors: readonly string[]): Promise<boolean[]> {
  if (selectors.length === 0) return [];
  const session = await page.context().newCDPSession(page);
  try {
    const heard: boolean[] = [];
    for (const selector of selectors) {
      const { result } = await session.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
      const listeners = result.objectId === undefined ? [] : (await session.send('DOMDebugger.getEventListeners', { objectId: result.objectId })).listeners;
      heard.push(listeners.some((listener) => listener.type === 'click'));
    }
    return heard;
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/** The controls of the page that a mouse can use and Tab cannot reach. */
export async function unreachableControls(page: Page, cssPath: JSHandle<CssPath>, patterns: string[]): Promise<Candidate[]> {
  const answer: unknown = await page.evaluate(pointerOnly, [cssPath, patterns, MOST] as unknown as [CssPath, string[], number]);
  const candidates = listOf(answer, MOST).map((entry): Candidate => ({ ...namedOf(entry), handles: flagOf(recordOf(entry)['handles']) }));
  const asked = candidates.filter((candidate) => !candidate.handles);
  const heard = await listensForClick(page, asked.map((candidate) => candidate.selector));
  return candidates.filter((candidate) => candidate.handles || heard[asked.indexOf(candidate)] === true);
}
