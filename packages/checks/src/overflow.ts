import type { Page } from 'playwright';
import type { CheckContext, CheckPlugin, CheckSession, RawFinding } from '@smokejumper/core';
import { evalInPage, type Clock } from './in-page';
import { flagOf, listOf, numberOf, recordOf, selectorOf, stringOf } from './scan-answer';

const ELEMENT_CAP = 5000;
const MAX_PAGE_SCROLL_FINDINGS = 10;
const RECHECK_MS = 1000;
/** One scan's time in the page. Generous, so that a busy machine still gives the whole answer; under the 20 s after which a page counts as stalled. */
const BUDGET_MS = 10_000;
/** How much farther than every named element another must reach to be named beside them. */
const FARTHER_PX = 40;
/** Steps of half a window each that a box may be on screen: enough for one that stays there for twenty windows. */
const MAX_SCROLL_STEPS = 40;
/** All steps of a page, those between two boxes too. */
const MAX_SCROLL_STEPS_PAGE = 120;
/** After each step, beside the wait for a frame, so that a script that listens to the scroll has moved the box. */
const SCROLL_STEP_MS = 60;
/** The longest wait for one frame: a machine without a graphics card takes this long for a heavy page. */
const FRAME_MS = 2000;
/** The whole way down, on such a page. */
const WALK_MS = 60_000;
/** At the end of the way, for a script that lets the box glide after the scroll. */
const GLIDE_MS = 600;
const MAX_SCROLLED_BOXES = 50;
const MAX_SCROLLED_TEXTS = 500;

interface Candidate {
  kind: 'page-scroll' | 'clip';
  selector: string;
  ignoreIdx: number;
  right?: number;
  /** The tag and the left edge of the element of a page-scroll finding: with the right edge they say which fix it is (D457). */
  tag?: string;
  left?: number;
  scrollWidth?: number;
  clientWidth?: number;
  /** How many more elements of the same tag and class list reach past the edge. */
  sameKind?: number;
}
interface ScanResult {
  candidates: Candidate[];
  examined: number;
  total: number;
  capped: boolean;
  /** More elements qualified as page-scroll findings than `maxPageScroll`: the rest are not listed. */
  pageScrollCut: boolean;
  /** The scan ran out of its time. */
  late: boolean;
  viewportWidth: number;
}

function candidateOf(value: unknown): Candidate {
  const c = recordOf(value);
  const kind = stringOf(c['kind']);
  if (kind !== 'page-scroll' && kind !== 'clip') throw new Error('the page gave an answer of another shape');
  return {
    kind,
    selector: selectorOf(c['selector']),
    ignoreIdx: numberOf(c['ignoreIdx']),
    ...(c['right'] !== undefined ? { right: numberOf(c['right']) } : {}),
    ...(c['tag'] !== undefined ? { tag: selectorOf(c['tag']) } : {}),
    ...(c['left'] !== undefined ? { left: numberOf(c['left']) } : {}),
    ...(c['scrollWidth'] !== undefined ? { scrollWidth: numberOf(c['scrollWidth']) } : {}),
    ...(c['clientWidth'] !== undefined ? { clientWidth: numberOf(c['clientWidth']) } : {}),
    ...(c['sameKind'] !== undefined ? { sameKind: numberOf(c['sameKind']) } : {}),
  };
}

function scanOf(value: unknown): ScanResult {
  const scan = recordOf(value);
  return {
    // a clipped box is one element, and there are no more page-scroll findings than their limit
    candidates: listOf(scan['candidates'], ELEMENT_CAP + MAX_PAGE_SCROLL_FINDINGS).map(candidateOf),
    examined: numberOf(scan['examined']),
    total: numberOf(scan['total']),
    capped: flagOf(scan['capped']),
    pageScrollCut: flagOf(scan['pageScrollCut']),
    late: flagOf(scan['late']),
    viewportWidth: numberOf(scan['viewportWidth']),
  };
}

// The functions down to `scan` run in the page (evalInPage sends them as source, D71): each refers to nothing but the
// page's globals and the others, so it takes what it reads as a parameter.

/** Once it says yes it keeps saying so. */
function outOfTime(clock: Clock): boolean {
  if (!clock.late && performance.now() > clock.end) clock.late = true;
  return clock.late;
}
function styleOf(e: Element): CSSStyleDeclaration {
  return getComputedStyle(e);
}
function isScrollX(e: Element): boolean {
  return ['auto', 'scroll'].includes(styleOf(e).overflowX);
}
function isClipX(e: Element): boolean {
  return ['hidden', 'clip'].includes(styleOf(e).overflowX);
}

/** Where the box ends for what it clips: inside its right border. */
function rightEdge(el: Element): number {
  return el.getBoundingClientRect().right - (parseFloat(styleOf(el).borderRightWidth) || 0);
}
function isNoColour(colour: string): boolean {
  return /^rgba\(.*, 0\)$|\/ 0\)$/.test(colour);
}

/** Whether an indent alone moves the text past the edge of `el`: the block it belongs to starts inside. */
function isIndentedAway(el: Element, n: Node, parent: Element): boolean {
  if (styleOf(parent).textIndent === '0px') return false;
  let block = parent;
  while (block !== el && block.parentElement && styleOf(block).display === 'inline') block = block.parentElement;
  const range = document.createRange();
  range.selectNodeContents(n);
  const edge = rightEdge(el);
  return range.getBoundingClientRect().left >= edge - 1 && block.getBoundingClientRect().left < edge - 1;
}

/** Whether something else than its colour draws the text: a shadow, an outline, a background cut to its letters, or a copy of it. */
function isDrawnOtherwise(parent: Element, text: string): boolean {
  const s = styleOf(parent);
  if (s.textShadow !== 'none' || (parseFloat(s.webkitTextStrokeWidth) > 0 && !isNoColour(s.webkitTextStrokeColor))) return true;
  if (['::before', '::after'].some((part) => getComputedStyle(parent, part).content.includes(text))) return true;
  for (let p: Element | null = parent; p; p = p.parentElement) if (styleOf(p).backgroundClip.includes('text')) return true;
  return false;
}

/** Text that is hidden on purpose behind a picture, as in an icon that keeps its word for a screen reader: indented out of its box, or without any colour. */
function isImageReplaced(el: Element, n: Node): boolean {
  const parent = n.parentElement;
  if (!parent) return false;
  return isIndentedAway(el, n, parent) || (isNoColour(styleOf(parent).webkitTextFillColor) && !isDrawnOtherwise(parent, (n.nodeValue ?? '').trim()));
}

/** Whether the text node `n` is in the hands of `el`: it is not blank or invisible, and no nearer box cuts or scrolls it. */
function holdsText(el: Element, n: Node): boolean {
  const parent = n.parentElement;
  if ((n.nodeValue ?? '').trim() === '' || !parent || styleOf(parent).visibility === 'hidden') return false;
  let owner: Element | null = parent;
  while (owner && owner !== el && !isClipX(owner) && !isScrollX(owner)) owner = owner.parentElement;
  return owner === el;
}

function inScrollContainer(e: Element): boolean {
  for (let p = e.parentElement; p; p = p.parentElement) if (isScrollX(p)) return true;
  return false;
}
function inClippingAncestor(e: Element): boolean {
  for (let p = e.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    if (isScrollX(p) || isClipX(p)) return true;
  }
  return false;
}
/** `clip: rect(...)` that leaves nothing to see: `rect(0 0 0 0)`, `rect(1px, 1px, 1px, 1px)`. `auto` is the edge of the box. */
function isEmptyClip(clip: string): boolean {
  const [top, right, bottom, left] = (/^rect\((.*)\)$/.exec(clip)?.[1] ?? '').split(/,\s*|\s+/).map((side, i) => (side === 'auto' ? [0, Infinity, Infinity, 0][i] : parseFloat(side)));
  return Number(bottom) <= Number(top) || Number(right) <= Number(left);
}
function isSrOnly(e: Element): boolean {
  for (let p: Element | null = e; p && p !== document.body; p = p.parentElement) {
    const r = p.getBoundingClientRect();
    const s = styleOf(p);
    if (r.width <= 1 && r.height <= 1) return true;
    if (['absolute', 'fixed'].includes(s.position) && (isEmptyClip(s.clip) || /inset\(50%\)/.test(s.clipPath))) {
      return true;
    }
  }
  return false;
}
function isExcluded(e: Element): boolean {
  return e.closest('[aria-roledescription*="carousel" i], pre, code') !== null || /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.tagName);
}
function ignoreIndex(e: Element, ignore: string[]): number {
  return ignore.findIndex((sel) => {
    try {
      return e.closest(sel) !== null;
    } catch {
      return false;
    }
  });
}

/**
 * Whether `e` is, or is inside, a box that is fixed to the screen: it never widens the page. A fixed box that a transformed
 * ancestor holds is placed in that ancestor (it has an `offsetParent`) and does widen it.
 */
function inFixedBox(e: Element): boolean {
  for (let p: Element | null = e; p; p = p.parentElement) {
    if (styleOf(p).position === 'fixed' && !(p as HTMLElement).offsetParent) return true;
  }
  return false;
}
function isPickedAlready(e: Element, picked: Set<Element>): boolean {
  for (let p: Element | null = e; p; p = p.parentElement) if (picked.has(p)) return true;
  return false;
}
/** What makes two elements one kind: the tag, the class list, and whether (and by which entry) a spec ignores them. */
function kindOf(e: Element, ignoreIdx: number): string {
  return JSON.stringify([e.tagName, Array.from(e.classList).sort(), ignoreIdx]);
}

interface Reaching {
  el: Element;
  left: number;
  right: number;
  ignoreIdx: number;
  sameKind: number;
}

/**
 * The elements that reach past the right edge of the viewport, not inside another one that does. What is inside a button or a
 * link stands for that control, once, and elements of one kind are one, named by the first. At most `limit` kinds; `cut`
 * says one more qualified. `picked` holds every element counted, and `reach` is how far the farthest of them goes.
 */
function overflowingElements(els: Element[], ignore: string[], vw: number, limit: number, clock: Clock): { found: Reaching[]; cut: boolean; picked: Set<Element>; reach: number } {
  const picked = new Set<Element>();
  const kinds = new Map<string, Reaching>();
  let cut = false;
  let reach = 0;
  for (const el of els) {
    if (outOfTime(clock)) break;
    if (el === document.body || el === document.documentElement) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.right <= vw + 1) continue;
    const s = styleOf(el);
    if (s.visibility === 'hidden' || s.display === 'none') continue;
    if (el.closest('[aria-roledescription*="carousel" i], pre, code') !== null || isSrOnly(el) || inClippingAncestor(el) || inFixedBox(el)) continue;
    const owner = el.closest('button, a[href], [role="button"], summary') ?? el;
    if (isPickedAlready(owner, picked)) continue;
    picked.add(owner);
    reach = Math.max(reach, r.right);
    const ignoreIdx = ignoreIndex(el, ignore);
    const kind = kindOf(owner, ignoreIdx);
    const known = kinds.get(kind);
    if (known) known.sameKind++;
    else if (kinds.size >= limit) cut = true;
    // the box of what is named: a link or a button stands for what is inside it
    else kinds.set(kind, { el: owner, left: owner.getBoundingClientRect().left, right: r.right, ignoreIdx, sameKind: 0 });
  }
  return { found: Array.from(kinds.values()), cut, picked, reach };
}

/** The element of any kind that reaches farthest past the edge, outside fixed and clipping boxes: the cause when nothing else is. */
function widestElement(els: Element[], vw: number, clock: Clock): Element | null {
  let widest: Element | null = null;
  let edge = vw + 1;
  for (const el of els) {
    if (outOfTime(clock)) break;
    if (el === document.body || el === document.documentElement) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.right <= edge || inFixedBox(el) || inClippingAncestor(el)) continue;
    widest = el;
    edge = r.right;
  }
  return widest;
}

/**
 * The page scrolls sideways (and the root or body does not hide it): the elements that cause it, or the root when none can be
 * named. The widest element of any kind is named too when it reaches `farther` past all of them: a code block behind a span
 * that sticks out by 2 px is the cause that stays.
 */
function pageScrollCandidates(els: Element[], arg: { ignore: string[]; maxPageScroll: number; farther: number }, cssPath: (el: Element) => string, vw: number, clock: Clock): { candidates: Candidate[]; cut: boolean } {
  const de = document.documentElement;
  const bodyHides = isClipX(de) || isClipX(document.body);
  if (de.scrollWidth <= de.clientWidth + 1 || bodyHides) return { candidates: [], cut: false };
  const { found, cut, picked, reach } = overflowingElements(els, arg.ignore, vw, arg.maxPageScroll, clock);
  const widest = widestElement(els, vw, clock);
  const right = widest?.getBoundingClientRect().right ?? 0;
  if (widest && (found.length === 0 || (right >= reach + arg.farther && !isPickedAlready(widest, picked)))) {
    found.push({ el: widest, left: widest.getBoundingClientRect().left, right, ignoreIdx: ignoreIndex(widest, arg.ignore), sameKind: 0 });
  }
  if (found.length === 0) return { candidates: [{ kind: 'page-scroll', selector: 'html', ignoreIdx: -1, right: de.scrollWidth }], cut };
  const candidates = found.map(({ el, left, right, ignoreIdx, sameKind }): Candidate => ({
    kind: 'page-scroll',
    selector: cssPath(el),
    ignoreIdx,
    right: Math.round(right),
    tag: el.tagName.toLowerCase(),
    left: Math.round(left),
    ...(sameKind > 0 ? { sameKind } : {}),
  }));
  return { candidates, cut };
}

/** Some text of `el` reaches past its right edge `limit` (the box less its border) and `el` is what clips it. */
function textIsClipped(el: Element, limit: number, clock: Clock): boolean {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (outOfTime(clock)) return false;
    if (!holdsText(el, n) || isImageReplaced(el, n)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const r = range.getBoundingClientRect();
    if (r.width > 0 && r.right > limit + 1) return true;
  }
  return false;
}

/** What a control is called: an arrow is often an icon, with its name in a label. */
function nameOf(control: Element): string {
  const labelled = (control.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
  const text = [control.textContent, ...Array.from(control.querySelectorAll('img[alt]'), (img) => img.getAttribute('alt'))].join(' ').trim();
  return labelled || control.getAttribute('aria-label') || text || control.getAttribute('title') || control.getAttribute('value') || control.getAttribute('alt') || '';
}

/** A short name that says next or back, or a class that says so on a control with no words. A sentence that holds the word is not one. */
function isNamedArrow(control: Element): boolean {
  const name = nameOf(control);
  const says = /\b(next|prev|previous|forward|back)\b/i;
  if (says.test(name) && name.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length <= 3) return true;
  return says.test(control.getAttribute('class') ?? '') && !/[\p{L}\p{N}]/u.test(control.textContent ?? '');
}

/** A link to another page moves the reader, not what is on this one. */
function leavesPage(control: Element): boolean {
  if (control.tagName !== 'A' || control.getAttribute('role') === 'button') return false;
  const href = control.getAttribute('href');
  return href !== null && !/^\s*(#|javascript:)/i.test(href);
}

/** Whether `control` turns the pages of a list or walks a trail: it is in a nav, a pagination or a breadcrumb. */
function turnsPages(control: Element): boolean {
  for (let p: Element | null = control; p && p !== document.body; p = p.parentElement) {
    if (p.matches('nav, [role="navigation"]') || /pagination|breadcrumb/i.test(`${p.getAttribute('class') ?? ''} ${p.getAttribute('aria-label') ?? ''}`)) return true;
  }
  return false;
}

/** A button or an in-page link that moves a carousel on or back. */
function isArrow(control: Element): boolean {
  return control.matches('button, a, [role="button"], summary, input[type="button"], input[type="image"]') && !leavesPage(control) && isNamedArrow(control) && !turnsPages(control);
}

/**
 * Whether `box` holds two items beside each other, as a carousel does. Wrappers are looked through, widest first: a track
 * holds a row of slides, and often its dots below it. Arrows are not items.
 */
function holdsRow(box: Element): boolean {
  let around: Element | undefined = box;
  while (around) {
    // the first fifty are enough to tell a row, and every one is compared with every other
    const items: Array<{ el: Element; rect: DOMRect }> = Array.from(around.children)
      .slice(0, 50)
      .map((el) => ({ el, rect: el.getBoundingClientRect() }))
      .filter(({ el, rect }) => rect.width > 1 && rect.height > 1 && !isArrow(el));
    if (items.some(({ rect: a }) => items.some(({ rect: b }) => b.left >= a.right - 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1))) return true;
    around = items.sort((a, b) => Math.max(b.rect.width, b.el.scrollWidth) - Math.max(a.rect.width, a.el.scrollWidth))[0]?.el;
  }
  return false;
}

/**
 * Whether the reader moves the content of `box`: it snaps as it scrolls, or it holds a row of items and a visible arrow sits
 * in it or in one of its two nearest ancestors (not the body, where any such control of the page would count).
 */
function isPaged(box: Element, clock: Clock): boolean {
  if (styleOf(box).getPropertyValue('scroll-snap-type') !== 'none') return true;
  if (!holdsRow(box)) return false;
  let around: Element | null = box;
  for (let level = 0; around && level <= 2 && around !== document.body; level++, around = around.parentElement) {
    for (const control of Array.from(around.querySelectorAll('button, a, [role="button"], summary, input'))) {
      // out of time, the box stands as one with arrows: a finding this check gates on is not guessed
      if (outOfTime(clock)) return true;
      const r = control.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && styleOf(control).visibility !== 'hidden' && isArrow(control)) return true;
    }
  }
  return false;
}

/** The elements that hide part of their own text sideways, as text and not as an ellipsis, a line clamp, a scroll container, a screen-reader-only box or a carousel. */
function clipCandidates(els: Element[], arg: { ignore: string[] }, cssPath: (el: Element) => string, clock: Clock): Candidate[] {
  const candidates: Candidate[] = [];
  for (const el of els) {
    if (outOfTime(clock)) break;
    if (el === document.body || el === document.documentElement || !isClipX(el)) continue;
    if (el.clientWidth <= 0 || el.scrollWidth <= el.clientWidth + 1) continue;
    const s = styleOf(el);
    if (s.textOverflow === 'ellipsis') continue;
    if (s.getPropertyValue('-webkit-line-clamp') !== 'none' && s.getPropertyValue('-webkit-line-clamp') !== '') continue;
    if (isExcluded(el) || isSrOnly(el) || inScrollContainer(el)) continue;
    const box = el.getBoundingClientRect();
    if (textIsClipped(el, box.right - (parseFloat(s.borderRightWidth) || 0), clock) && !isPaged(el, clock)) {
      candidates.push({
        kind: 'clip',
        selector: cssPath(el),
        ignoreIdx: ignoreIndex(el, arg.ignore),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      });
    }
  }
  return candidates;
}

function scan(
  arg: { ignore: string[]; cap: number; maxPageScroll: number; farther: number; budgetMs: number },
  cssPath: (el: Element) => string,
): ScanResult {
  const clock: Clock = { end: performance.now() + arg.budgetMs, late: false };
  const vw = document.documentElement.clientWidth;
  const all = Array.from(document.querySelectorAll('*'));
  const capped = all.length > arg.cap;
  const els = capped ? all.slice(0, arg.cap) : all;
  const pageScroll = pageScrollCandidates(els, arg, cssPath, vw, clock);
  const candidates = [...pageScroll.candidates, ...clipCandidates(els, arg, cssPath, clock)];
  return { candidates, examined: els.length, total: all.length, capped, pageScrollCut: pageScroll.cut, late: clock.late, viewportWidth: vw };
}

/** What `scan` calls, in the page, by name. */
const SCAN_HELPERS = [outOfTime, styleOf, isScrollX, isClipX, rightEdge, isNoColour, isIndentedAway, isDrawnOtherwise, isImageReplaced, holdsText, inScrollContainer, inClippingAncestor, isEmptyClip, isSrOnly, isExcluded, ignoreIndex, inFixedBox, isPickedAlready, kindOf, overflowingElements, widestElement, pageScrollCandidates, textIsClipped, nameOf, isNamedArrow, leavesPage, turnsPages, isArrow, holdsRow, isPaged, clipCandidates];

/**
 * The page scrolled sideways in both scans and no element that is not ignored did it in both (they move, or are drawn
 * anew): the page itself is then the finding. It is suppressed only when an entry matched every element of both scans. An
 * ignored element that stays wide explains itself only, so beside one (`ignoredStays`) only the others count.
 */
function wholePageScroll(first: ScanResult, second: ScanResult, ignoredStays: boolean): Candidate[] {
  const [before, now] = [first, second].map((r) => r.candidates.filter((c) => c.kind === 'page-scroll' && (!ignoredStays || c.ignoreIdx < 0))) as [Candidate[], Candidate[]];
  if (before.length === 0 || now.length === 0) return [];
  const ignored = [...before, ...now].every((c) => c.ignoreIdx >= 0);
  return [{ kind: 'page-scroll', selector: 'html', ignoreIdx: ignored ? (now[0] as Candidate).ignoreIdx : -1, right: Math.max(...now.map((c) => c.right ?? 0)) }];
}

/**
 * How far each text of `el` ends outside its edges, by its place among them: past the right one, or out to the left where a
 * script moved it. Null for one that is not drawn or is hidden behind a picture; a faded one counts as far outside, since nobody can read it.
 */
function pastEdge(el: Element, max: number): Array<number | null> {
  const box = el.getBoundingClientRect();
  const limit = rightEdge(el);
  const FADED = 9999;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const past: Array<number | null> = [];
  for (let n = walker.nextNode(); n && past.length < max; n = walker.nextNode()) {
    if (!holdsText(el, n)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const r = range.getBoundingClientRect();
    const isFaded = n.parentElement?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) === false;
    past.push(r.width === 0 || isImageReplaced(el, n) ? null : isFaded ? FADED : Math.max(r.right - limit, box.left - r.right + 2));
  }
  return past;
}

interface Step {
  boxes: Array<Array<number | null>>;
  y: number;
  /** every open box is above the window, or the page goes no further down */
  over: boolean;
  /** by box: it is open and in the window */
  near: boolean[];
}

/**
 * Where the texts of the boxes stand now; then the page goes on: to just above the first box, and half a window at a time. It never
 * jumps from one box to the next: a page that animates with the scroll would stop half way, and the checks after this one see that.
 */
function atStep(arg: { selectors: string[]; open: boolean[]; first: boolean; max: number }): Step {
  // a selector that fits several boxes does not say which one was measured, so none of them is judged
  const found = arg.selectors.map((selector) => {
    const all = document.querySelectorAll(selector);
    return all.length === 1 ? (all[0] as Element) : null;
  });
  const boxes = found.map((el) => (el === null ? [] : pastEdge(el, arg.max)));
  const rects = found.map((el, i) => (el === null || !arg.open[i] ? null : el.getBoundingClientRect()));
  const ahead = rects.filter((r) => r !== null && r.bottom >= 0) as DOMRect[];
  const y = window.scrollY;
  const over = ahead.length === 0 || y + window.innerHeight >= document.documentElement.scrollHeight - 1;
  const start = y + Math.min(...ahead.map((r) => r.top)) - window.innerHeight;
  if (!over) window.scrollTo({ top: arg.first && start > y ? start : y + window.innerHeight / 2, left: window.scrollX, behavior: 'instant' });
  return { boxes, y, over, near: rects.map((r) => r !== null && r.bottom >= 0 && r.top < window.innerHeight) };
}

/** Ends when the page has drawn once more, or after `ms`: what a script does at a scroll or in a frame is then done, however slow the machine. */
function drawn(ms: number): Promise<void> {
  return new Promise((done) => {
    setTimeout(done, ms);
    requestAnimationFrame(() => done());
  });
}

function backTo(top: number): void {
  window.scrollTo({ top, left: window.scrollX, behavior: 'instant' });
}

function stepOf(value: unknown): Step {
  const step = recordOf(value);
  return {
    boxes: listOf(step['boxes'], MAX_SCROLLED_BOXES).map((texts) => listOf(texts, MAX_SCROLLED_TEXTS).map((past) => (past === null ? null : numberOf(past)))),
    y: numberOf(step['y']),
    over: flagOf(step['over']),
    near: listOf(step['near'], MAX_SCROLLED_BOXES).map(flagOf),
  };
}

const isPast = (past: number | null | undefined): boolean => typeof past === 'number' && past > 1;

/**
 * Text that a box clips now and that comes into view as the visitor scrolls down is not clipped: a script moves a timeline or
 * a row of cards sideways with the page. No style says so, so the page is scrolled past the box and its texts are looked at
 * (D529). The answer is the boxes of `selectors` whose every clipped text was inside the edge at some place of the way down. One whose texts are
 * not the same in number on the way is drawn anew and is not judged: it is not in the answer. The page goes back to where it was.
 * `late` says that the time ran out on the way.
 */
async function shownByScroll(page: Page, selectors: readonly string[]): Promise<{ shown: Set<string>; late: boolean }> {
  const asked = selectors.slice(0, MAX_SCROLLED_BOXES);
  if (asked.length === 0) return { shown: new Set(), late: false };
  const end = Date.now() + WALK_MS;
  let late = false;
  const look = async (open: boolean[], first = false): Promise<Step> => stepOf(await evalInPage(page, atStep, { selectors: asked, open, first, max: MAX_SCROLLED_TEXTS }, [styleOf, isScrollX, isClipX, rightEdge, isNoColour, isIndentedAway, isDrawnOtherwise, isImageReplaced, holdsText, pastEdge]));
  const start = await look(asked.map(() => true), true);
  const hidden = start.boxes.map((texts) => new Set(texts.flatMap((past, i) => (isPast(past) ? [i] : []))));
  // a box whose text list was cut has texts nobody looked at
  const judged = start.boxes.map((texts, box) => texts.length > 0 && texts.length < MAX_SCROLLED_TEXTS && (hidden[box]?.size ?? 0) > 0);
  const see = (step: Step): void =>
    step.boxes.forEach((texts, box) => {
      if (texts.length !== start.boxes[box]?.length) judged[box] = false;
      texts.forEach((past, i) => past !== null && !isPast(past) && hidden[box]?.delete(i));
    });
  // one that stays on screen, such as a bar at the top, does not use up the steps of those below it
  const steps = asked.map(() => 0);
  const open = (): boolean[] => hidden.map((left, box) => judged[box] === true && left.size > 0 && (steps[box] ?? 0) < MAX_SCROLL_STEPS);
  const isOpen = (): boolean => open().includes(true);
  try {
    let over = start.over;
    for (let n = 0; n < MAX_SCROLL_STEPS_PAGE && !over && isOpen(); n++) {
      late = Date.now() >= end;
      if (late) break;
      await page.waitForTimeout(SCROLL_STEP_MS);
      await evalInPage(page, drawn, FRAME_MS);
      const step = await look(open());
      see(step);
      over = step.over;
      step.near.forEach((isNear, box) => void (isNear && (steps[box] = (steps[box] ?? 0) + 1)));
    }
    if (hidden.some((left, box) => judged[box] === true && left.size > 0) && !start.over) {
      await page.waitForTimeout(GLIDE_MS);
      await evalInPage(page, drawn, FRAME_MS);
      see(await look(open()));
    }
  } finally {
    await evalInPage(page, backTo, start.y);
    // the checks after this one read the page as it is at the top
    await evalInPage(page, drawn, FRAME_MS);
  }
  return { shown: new Set(asked.filter((_, box) => judged[box] === true && hidden[box]?.size === 0)), late };
}

class OverflowSession implements CheckSession {
  private result: ScanResult | null = null;
  private walkLate = false;
  constructor(private readonly ctx: CheckContext) {}

  async setup(): Promise<void> {}

  private async measure(page: Page): Promise<ScanResult> {
    const arg = { ignore: this.ctx.suppressions.map((s) => s.pattern), cap: ELEMENT_CAP, maxPageScroll: MAX_PAGE_SCROLL_FINDINGS, farther: FARTHER_PX, budgetMs: BUDGET_MS };
    return scanOf(await evalInPage(page, scan, arg, SCAN_HELPERS));
  }

  async collect(page: Page): Promise<void> {
    const first = await this.measure(page);
    if (first.candidates.length === 0) {
      this.result = first;
      return;
    }
    await page.waitForTimeout(RECHECK_MS);
    const second = await this.measure(page);
    const stable = new Set(first.candidates.map((c) => `${c.kind}:${c.selector}`));
    const kept = second.candidates.filter((c) => stable.has(`${c.kind}:${c.selector}`));
    const stays = kept.filter((c) => c.kind === 'page-scroll');
    // a page that cannot be read on the way down shows nothing: every finding stays
    const walk = await shownByScroll(page, kept.flatMap((c) => (c.kind === 'clip' && c.ignoreIdx < 0 ? [c.selector] : []))).catch(() => ({ shown: new Set<string>(), late: false }));
    this.walkLate = walk.late;
    const whole = stays.some((c) => c.ignoreIdx < 0) ? [] : wholePageScroll(first, second, stays.length > 0);
    this.result = { ...second, late: first.late || second.late, candidates: [...whole, ...kept.filter((c) => c.kind !== 'clip' || !walk.shown.has(c.selector))] };
  }

  warnings(): string[] {
    const r = this.result;
    const notes = r?.late ? [`overflow stopped after ${BUDGET_MS / 1000} s and examined part of the page only`] : [];
    if (this.walkLate) notes.push(`overflow stopped scrolling after ${WALK_MS / 1000} s, as the page draws slowly: text it calls clipped may come into view further down`);
    return r?.capped ? [...notes, `overflow examined ${r.examined} of ${r.total} elements`] : notes;
  }

  /** `overflow` when the scan looked at part of the page only, or listed the first page-scroll findings and left more out. */
  capped(): string[] {
    const r = this.result;
    return r?.capped || r?.pageScrollCut || r?.late ? ['overflow'] : [];
  }

  async evaluate(): Promise<RawFinding[]> {
    const r = this.result;
    if (!r) return [];
    return r.candidates.map((c): RawFinding => {
      const details: Record<string, unknown> = { kind: c.kind, viewportWidth: r.viewportWidth };
      if (c.right !== undefined) details.rightEdge = c.right;
      if (c.tag !== undefined) details.tag = c.tag;
      if (c.left !== undefined) details.leftEdge = c.left;
      if (c.scrollWidth !== undefined) details.scrollWidth = c.scrollWidth;
      if (c.clientWidth !== undefined) details.clientWidth = c.clientWidth;
      if (c.sameKind !== undefined) details.sameKind = c.sameKind;
      if (r.capped) Object.assign(details, { capped: true, examined: r.examined, totalElements: r.total });
      const like = c.sameKind === undefined ? '' : ` (and ${c.sameKind} more like it)`;
      const message =
        c.kind === 'page-scroll'
          ? `Page scrolls sideways at ${r.viewportWidth}px: ${c.selector} extends past the right edge (to ${c.right}px)${like}`
          : `Text is clipped horizontally by ${c.selector} (content is ${c.scrollWidth}px wide in a ${c.clientWidth}px box)`;
      const finding: RawFinding = {
        checkId: 'overflow',
        severity: 'high',
        gating: true,
        message,
        target: `${c.kind}:${c.selector}`,
        selector: c.selector,
        details,
      };
      const rule = c.ignoreIdx >= 0 ? this.ctx.suppressions[c.ignoreIdx] : undefined;
      if (rule) {
        finding.suppressedBy = rule;
        finding.gating = false;
      }
      return finding;
    });
  }
}

export const overflow: CheckPlugin = {
  id: 'overflow',
  listener: false,
  create: (ctx) => new OverflowSession(ctx),
};
