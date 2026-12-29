/**
 * What the `layout` check runs in the page. `evalInPage` sends these functions as source (D71): each refers to nothing but
 * the page's globals and the others, so it takes what it reads as a parameter.
 */
import type { Clock } from './in-page';

export interface LayoutArg {
  ignore: string[];
  /** elements looked at */
  cap: number;
  /** findings of one rule */
  max: number;
  /** the least height and width of a fixed or sticky box */
  minBox: number;
  /** a fixed or sticky bar at the top edge, at least this share of the width and at most this share of the height, is the page's header */
  topBar: { width: number; height: number };
  /** how far past its block a text or control must reach */
  spill: number;
  /** covered texts named in one finding */
  named: number;
  /** fixed or sticky boxes looked under */
  maxBoxes: number;
  /** the time a scan may take */
  budgetMs: number;
}

/** What a scan has used up: its time, and the boxes it may look under. */
export interface ScanState extends Clock {
  boxesCut: boolean;
}

export interface LayoutCandidate {
  rule: 'covered' | 'spills';
  selector: string;
  ignoreIdx: number;
  /** `covered`: the first texts and controls under the box */
  covered?: string[];
  /** `covered`: how many texts and controls are under the box */
  count?: number;
  /** `spills`: how far the content reaches past its block, in px */
  past?: number;
  /** `spills`: how many more blocks of the same tag and class list do the same */
  sameKind?: number;
}

export interface LayoutScan {
  candidates: LayoutCandidate[];
  examined: number;
  total: number;
  /** a rule had more findings than `max`, or the page more boxes than `maxBoxes` */
  cut: boolean;
  /** the scan ran out of its time */
  late: boolean;
  viewportWidth: number;
}

/** Once it says yes it keeps saying so. */
export function outOfTime(clock: Clock): boolean {
  if (!clock.late && performance.now() > clock.end) clock.late = true;
  return clock.late;
}
export function styleOf(e: Element): CSSStyleDeclaration {
  return getComputedStyle(e);
}
export function isShown(e: Element): boolean {
  const r = e.getBoundingClientRect();
  // 1 px and less is a screen-reader-only box
  return r.width > 1 && r.height > 1 && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
}
export function isControl(e: Element): boolean {
  return e.matches('a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"]');
}
export function hasOwnText(e: Element): boolean {
  return Array.from(e.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && (n.nodeValue ?? '').trim() !== '');
}
/** A link in a line of text with nothing drawn round it: its padding takes no room and shows nothing. */
export function isBareInline(e: Element): boolean {
  const s = styleOf(e);
  if (s.display !== 'inline' || s.backgroundImage !== 'none' || alphaOf(s.backgroundColor) > 0) return false;
  return ['top', 'right', 'bottom', 'left'].every((side) => parseFloat(s.getPropertyValue(`border-${side}-width`)) === 0 || alphaOf(s.getPropertyValue(`border-${side}-color`)) === 0);
}
/**
 * The box of what is read or used: the whole of a control, else the lines of the element's own text. A bare inline control
 * is the lines of all it holds. A font's box is taller than a tight line, so a line counts no higher than its line height.
 */
export function contentRect(e: Element): DOMRect {
  const bare = isControl(e) && isBareInline(e);
  if (isControl(e) && !bare) return e.getBoundingClientRect();
  const nodes = bare ? [e] : Array.from(e.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE && (n.nodeValue ?? '').trim() !== '');
  const rects = nodes.flatMap((n) => {
    const range = document.createRange();
    range.selectNodeContents(n);
    return Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
  });
  if (rects.length === 0) return bare ? e.getBoundingClientRect() : new DOMRect();
  // `normal` parses to NaN, and then nothing is taken off
  const lineHeight = parseFloat(styleOf(e).lineHeight);
  const overhang = (r: DOMRect) => (lineHeight < r.height ? (r.height - lineHeight) / 2 : 0);
  // a loop, not a spread: a long text has more line boxes than a call takes arguments
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const r of rects) {
    left = Math.min(left, r.left);
    top = Math.min(top, r.top + overhang(r));
    right = Math.max(right, r.right);
    bottom = Math.max(bottom, r.bottom - overhang(r));
  }
  return new DOMRect(left, top, right - left, bottom - top);
}
/** The text of `e`, without what a textarea or an editable element holds: that is what somebody typed or a server filled in. */
export function textOf(e: Element): string {
  const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
  let text = '';
  for (let n = walker.nextNode(); n && text.length <= 100_000; n = walker.nextNode()) {
    const parent = n.parentElement;
    if (parent && !parent.closest('textarea') && !(parent as HTMLElement).isContentEditable) text += n.nodeValue ?? '';
  }
  return text;
}
/**
 * What a covered thing is called: whole, up to a generous bound, because a secret cut here would have no shape left to know it
 * by (D291). Node masks it and cuts it. A `value` names a button only: in any other field it is what the field holds.
 */
export function nameOfElement(e: Element): string {
  const caption = e.matches('input[type="submit" i], input[type="button" i], input[type="reset" i]') ? e.getAttribute('value') : null;
  const text = textOf(e).replace(/\s+/g, ' ').trim() || e.getAttribute('aria-label') || caption || `<${e.tagName.toLowerCase()}>`;
  return text.slice(0, 100_001);
}
export function ignoreIndex(e: Element, ignore: string[]): number {
  return ignore.findIndex((sel) => {
    try {
      return e.closest(sel) !== null;
    } catch {
      return false;
    }
  });
}

export function alphaOf(color: string): number {
  const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color);
  if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
  const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(color);
  if (rgba) return Number(rgba[1]);
  return color === 'transparent' ? 0 : 1;
}
/** A background picture hides what is behind it; a gradient with a stop that is clear does not. */
export function isPainted(image: string): boolean {
  return image !== 'none' && (image.includes('url(') || !/rgba\([^()]*,\s*0\)|\/\s*0\)|\btransparent\b/.test(image));
}
/** Whether what is drawn at `hit`, inside `box`, hides what is behind it. An iframe is often clear: its background tells. */
export function hides(hit: Element, box: Element): boolean {
  for (let p: Element | null = hit; p; p = p.parentElement) {
    const s = styleOf(p);
    if (Number(s.opacity) < 0.9) return false;
    if (/^(IMG|VIDEO|CANVAS|INPUT|SELECT|TEXTAREA)$/.test(p.tagName) || isPainted(s.backgroundImage) || alphaOf(s.backgroundColor) >= 0.9) return true;
    if (p === box) return false;
  }
  return false;
}
/**
 * Whether the box lies over `e`, whose content is at `r`: at the centre and the four inner corners, at least three points show
 * the box. A point outside the screen hits nothing, so an element less than half inside it never gets three.
 *
 * Not when the centre shows `e` itself: a box that covers three corners of a rectangle covers its centre too, so what shows at
 * the corners of a round button is what lies behind it. And a hit test passes through what takes no clicks, painted above
 * or not: such an element is read once more with its clicks on, and its `style` is put back.
 */
export function liesOver(box: Element, r: DOMRect, e: Element): boolean {
  const inset = 2;
  const centre: [number, number] = [r.left + r.width / 2, r.top + r.height / 2];
  const points: Array<[number, number]> = [
    centre,
    [r.left + inset, r.top + inset],
    [r.right - inset, r.top + inset],
    [r.left + inset, r.bottom - inset],
    [r.right - inset, r.bottom - inset],
  ];
  const covers = () => {
    const front = document.elementFromPoint(...centre);
    if (front !== null && e.contains(front)) return false;
    return points.filter(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return hit !== null && box.contains(hit) && hides(hit, box);
    }).length >= 3;
  };
  if (!covers()) return false;
  if (styleOf(e).pointerEvents !== 'none') return true;
  // put back through the CSSOM: a CSP with no `'unsafe-inline'` refuses a write of the attribute, and says so in the console
  const { style } = e as HTMLElement;
  const had = e.hasAttribute('style');
  const value = style.getPropertyValue('pointer-events');
  const priority = style.getPropertyPriority('pointer-events');
  style.setProperty('pointer-events', 'auto', 'important');
  try {
    return covers();
  } finally {
    // Chromium writes a CSSOM change to the attribute only when it is read: unread, a removed one comes back as `style=""`
    if (!had) {
      e.getAttribute('style');
      e.removeAttribute('style');
    } else if (value === '') style.removeProperty('pointer-events');
    else style.setProperty('pointer-events', value, priority);
  }
}
/** Whether `e` is fixed or sticky, or part of a box that is: it does not move with the page. */
export function isPinned(e: Element): boolean {
  for (let p: Element | null = e; p; p = p.parentElement) {
    const { position } = styleOf(p);
    if (position === 'fixed' || position === 'sticky') return true;
  }
  return false;
}
/**
 * Whether the reader can scroll `e` out from under the box and still see it: what a fixed bar lies over in the middle of a
 * long page is one scroll away. Content of a fixed or sticky box does not move with the page.
 */
export function canScrollClear(e: Element, r: DOMRect, box: DOMRect): boolean {
  if (isPinned(e)) return false;
  let down = 0;
  let up = 0;
  // `body` scrolls by itself only when `html` keeps its overflow to itself: else the overflow of `body` is the page's
  const root = styleOf(document.documentElement);
  const bodyScrolls = root.overflowX !== 'visible' || root.overflowY !== 'visible';
  for (let p: Element | null = e; p; p = p.parentElement) {
    const s = styleOf(p);
    if ((p !== document.body || bodyScrolls) && p !== document.documentElement && p !== e && (s.overflowY === 'auto' || s.overflowY === 'scroll')) {
      down += p.scrollHeight - p.clientHeight - p.scrollTop;
      up += p.scrollTop;
    }
  }
  const page = document.documentElement;
  down += page.scrollHeight - page.clientHeight - window.scrollY;
  up += window.scrollY;
  const roomAbove = box.top >= r.height;
  const roomBelow = page.clientHeight - box.bottom >= r.height;
  return (roomAbove && r.bottom - box.top <= down) || (roomBelow && box.bottom - r.top <= up);
}
export function fillsViewport(r: DOMRect): boolean {
  const page = document.documentElement;
  return r.left <= 1 && r.top <= 1 && r.right >= page.clientWidth - 1 && r.bottom >= page.clientHeight - 1;
}
/** A modal is open: a dialog that says so, or a see-through layer over the whole screen that takes the clicks. */
export function isModalOpen(els: Element[], clock: Clock): boolean {
  return els.some((e) => {
    if (outOfTime(clock)) return false;
    if (e.matches('[aria-modal="true"], dialog:modal')) return isShown(e);
    const s = styleOf(e);
    if (s.position !== 'fixed' || s.pointerEvents === 'none' || !fillsViewport(e.getBoundingClientRect()) || !isShown(e)) return false;
    // a backdrop is as often a solid colour made clear by the element's opacity
    const alpha = alphaOf(s.backgroundColor) * Number(s.opacity);
    return alpha > 0 && alpha < 0.9;
  });
}
/** The fixed and sticky boxes that could lie over the page's content: not the page's header, not one that is the whole screen. */
export function overlayBoxes(els: Element[], arg: LayoutArg, state: ScanState): Element[] {
  const page = document.documentElement;
  const boxes: Element[] = [];
  for (const e of els) {
    if (outOfTime(state)) break;
    const position = styleOf(e).position;
    if ((position !== 'fixed' && position !== 'sticky') || !isShown(e) || boxes.some((outer) => outer.contains(e))) continue;
    const r = e.getBoundingClientRect();
    if (r.width < arg.minBox || r.height < arg.minBox || fillsViewport(r)) continue;
    if (r.top <= 1 && r.width >= arg.topBar.width * page.clientWidth && r.height <= arg.topBar.height * page.clientHeight) continue;
    if (boxes.length >= arg.maxBoxes) {
      state.boxesCut = true;
      break;
    }
    boxes.push(e);
  }
  return boxes;
}
/** Whether the reader can close the box: it shows a button. What it hides is then read once it is closed. */
export function canBeClosed(box: Element): boolean {
  return Array.from(box.querySelectorAll('button, [role="button"], input[type="button" i], input[type="submit" i], input[type="reset" i]')).some(isShown);
}
/** Whether these words on a control say that it puts its box away: close, dismiss, accept, reject and their like. */
export function isDismissName(name: string): boolean {
  const words = name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}×✕✖]+/gu, ' ')
    .trim();
  return (
    /^(?:[×✕✖x]|got it|ok|okay|understood|i understand|no thanks?(?: you)?|not now|maybe later|continue without accepting)$/u.test(words) ||
    /^(?:close|dismiss|hide|minimi[sz]e)(?: (?:the|this|and|all|banner|popup|pop up|dialog|window|notice|notification|message|chat|widget|offer|alert|consent|cookies?))*$/.test(words) ||
    /^(?:yes )?(?:i )?(?:accept|agree|allow|reject|decline|deny|refuse)(?: (?:all|the|only|and|close|continue|essential|necessary|optional|non|additional|selected|analytics|cookies?))*$/.test(words) ||
    /^(?:use )?(?:only )?(?:necessary|essential)(?: cookies)?(?: only)?$/.test(words)
  );
}
/** What a control is called: its label, else what it shows, else its title. */
export function controlName(e: Element): string {
  const labelledBy = (e.getAttribute('aria-labelledby') ?? '')
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim();
  const caption = e.matches('input') ? e.getAttribute('value') : textOf(e).trim();
  return (e.getAttribute('aria-label') || labelledBy || caption || e.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
}
/** Whether the box shows a control that puts it away. A link that leads elsewhere is none, whatever its words. */
export function canBeDismissed(box: Element): boolean {
  const controls = 'button, [role="button"], input[type="button" i], input[type="submit" i], input[type="reset" i], a:not([href]), a[href^="#"], a[href^="javascript:" i]';
  return Array.from(box.querySelectorAll(controls)).some((e) => isShown(e) && isDismissName(controlName(e)));
}
export function coveredCandidates(els: Element[], arg: LayoutArg, cssPath: (el: Element) => string, state: ScanState): LayoutCandidate[] {
  if (isModalOpen(els, state)) return [];
  const boxes = overlayBoxes(els, arg, state);
  if (boxes.length === 0) return [];
  const page = document.documentElement;
  const content = els.filter((e) => !outOfTime(state) && e !== document.body && e !== page && (isControl(e) || hasOwnText(e)) && isShown(e));
  const found: LayoutCandidate[] = [];
  for (const box of boxes) {
    const boxRect = box.getBoundingClientRect();
    const under: Element[] = [];
    const closable = canBeClosed(box);
    // a notice, popup or chat that a press puts away is left out, but for what no scrolling would free it from: a control
    // that is itself pinned to the screen
    const dismissable = canBeDismissed(box);
    for (const e of content) {
      if (outOfTime(state)) break;
      // what is inside a control already named is that control; under a box that closes, only a control counts
      if (box.contains(e) || e.contains(box) || (closable && !isControl(e)) || under.some((named) => named.contains(e))) continue;
      const r = contentRect(e);
      if (r.width <= 1 || r.height <= 1) continue;
      // hit tests are the slow part: only for what the box's own rect touches
      if (r.right <= boxRect.left || r.left >= boxRect.right || r.bottom <= boxRect.top || r.top >= boxRect.bottom) continue;
      if (dismissable && !(isControl(e) && isPinned(e))) continue;
      if (!liesOver(box, r, e) || canScrollClear(e, r, boxRect)) continue;
      under.push(e);
    }
    if (under.length === 0) continue;
    found.push({ rule: 'covered', selector: cssPath(box), ignoreIdx: ignoreIndex(box, arg.ignore), covered: under.slice(0, arg.named).map(nameOfElement), count: under.length });
  }
  return found;
}

/** A block the flow of the page places: not taken out of it, not shifted or turned. */
export function isPlacedByFlow(e: Element): boolean {
  const s = styleOf(e);
  if (s.position === 'absolute' || s.position === 'fixed') return false;
  if (s.transform !== 'none' || s.getPropertyValue('translate') !== 'none' || s.getPropertyValue('rotate') !== 'none' || s.getPropertyValue('scale') !== 'none') return false;
  return s.position !== 'relative' || [s.top, s.left, s.right, s.bottom].every((v) => v === 'auto' || v === '0px');
}
export function isBlock(e: Element): boolean {
  return ['block', 'flex', 'grid', 'flow-root', 'list-item', 'inline-block', 'inline-flex', 'inline-grid'].includes(styleOf(e).display);
}
/** A negative margin pulls a box out of its block on purpose. */
export function isPulledOut(e: Element): boolean {
  const s = styleOf(e);
  return [s.marginTop, s.marginRight, s.marginBottom, s.marginLeft].some((v) => parseFloat(v) < 0);
}
/** How far the part of `r` that is past `own` reaches into `next`: 0 when it does not. */
export function spillInto(r: DOMRect, own: DOMRect, next: DOMRect, least: number): number {
  const overlaps = (top: number, bottom: number, left: number, right: number) => bottom - top > 1 && right - left > 1;
  const top = Math.max(r.top, next.top);
  const bottom = Math.min(r.bottom, next.bottom);
  const left = Math.max(r.left, next.left);
  const right = Math.min(r.right, next.right);
  const below = r.bottom - own.bottom;
  if (below > least && overlaps(Math.max(top, own.bottom), bottom, left, right)) return below;
  const after = r.right - own.right;
  if (after > least && overlaps(top, bottom, Math.max(left, own.right), right)) return after;
  const before = own.left - r.left;
  return before > least && overlaps(top, bottom, left, Math.min(right, own.left)) ? before : 0;
}
/** The innermost block around `e` whose next sibling `e` reaches into, or null. */
export function spilledBlock(e: Element, least: number): { block: Element; past: number } | null {
  const r = contentRect(e);
  if (r.width <= 1 || r.height <= 1) return null;
  for (let block: Element | null = e; block && block !== document.body; block = block.parentElement) {
    // what a block clips is never drawn past it; a control's own box is what is drawn
    const s = styleOf(block);
    if ((s.overflowX !== 'visible' || s.overflowY !== 'visible') && !(block === e && isControl(e))) return null;
    const next = block.nextElementSibling;
    if (next && isBlock(block) && isBlock(next) && isShown(next) && isPlacedByFlow(next) && isPlacedByFlow(block)) {
      const past = spillInto(r, block.getBoundingClientRect(), next.getBoundingClientRect(), least);
      if (past > 0) return { block, past };
    }
    // nothing past a float: a wrapper does not grow round one, so sticking out of it is how floats work
    if (!isPlacedByFlow(block) || isPulledOut(block) || s.cssFloat !== 'none') return null;
  }
  return null;
}
export function spillCandidates(els: Element[], arg: LayoutArg, cssPath: (el: Element) => string, clock: Clock): LayoutCandidate[] {
  const kinds = new Map<string, LayoutCandidate>();
  const seen = new Set<Element>();
  for (const e of els) {
    if (outOfTime(clock)) break;
    if (!(isControl(e) || hasOwnText(e)) || !isShown(e)) continue;
    const spill = spilledBlock(e, arg.spill);
    if (!spill || seen.has(spill.block)) continue;
    seen.add(spill.block);
    const ignoreIdx = ignoreIndex(spill.block, arg.ignore);
    const kind = JSON.stringify([spill.block.tagName, Array.from(spill.block.classList).sort(), ignoreIdx]);
    const known = kinds.get(kind);
    if (known) known.sameKind = (known.sameKind ?? 0) + 1;
    else kinds.set(kind, { rule: 'spills', selector: cssPath(spill.block), ignoreIdx, past: Math.round(spill.past) });
  }
  return Array.from(kinds.values());
}

export function scanLayout(arg: LayoutArg, cssPath: (el: Element) => string): LayoutScan {
  const state: ScanState = { end: performance.now() + arg.budgetMs, late: false, boxesCut: false };
  const all = Array.from(document.querySelectorAll('body *'));
  const els = all.slice(0, arg.cap);
  const rules = [coveredCandidates(els, arg, cssPath, state), spillCandidates(els, arg, cssPath, state)];
  return {
    candidates: rules.flatMap((found) => found.slice(0, arg.max)),
    examined: els.length,
    total: all.length,
    cut: state.boxesCut || rules.some((found) => found.length > arg.max),
    late: state.late,
    viewportWidth: document.documentElement.clientWidth,
  };
}

/** What `scanLayout` calls, in the page, by name. */
export const LAYOUT_HELPERS = [
  outOfTime, styleOf,isShown, isControl, hasOwnText, isBareInline, contentRect, textOf, nameOfElement, ignoreIndex, alphaOf, isPainted, hides,liesOver, isPinned, canScrollClear, fillsViewport, isModalOpen,
  overlayBoxes, canBeClosed, isDismissName, controlName, canBeDismissed, coveredCandidates,isPlacedByFlow, isBlock, isPulledOut, spillInto, spilledBlock, spillCandidates,
];
