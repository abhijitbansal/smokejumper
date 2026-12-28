/**
 * What the `content` check runs in the page: the runs of visible text that may hold a fault, which `content-rules.ts` judges,
 * and the loaders on the first screen. `evalInPage` sends these functions as source (D71): each refers to nothing but the page's
 * globals and the helpers listed with them.
 */

export interface ContentArg {
  ignore: string[];
  /** text nodes and elements looked at */
  cap: number;
  /** runs sent to be judged */
  maxRuns: number;
  /** the longest run that is sent */
  maxRun: number;
  /** only a text node that matches this can be part of a fault */
  wanted: string;
  /** elements whose text is code, an editor or what somebody typed */
  excluded: string;
  /** the time a scan may take */
  budgetMs: number;
}

export interface TextRun {
  text: string;
  selector: string;
  /** the tag and classes of the element, to fold alike ones into one finding */
  kind: string;
  ignoreIdx: number;
}

export interface TextScan {
  runs: TextRun[];
  /** the title and the first headings of the page */
  headings: string[];
  cut: boolean;
  late: boolean;
  viewportWidth: number;
}

export interface Loader {
  selector: string;
  ignoreIdx: number;
}

/** Which ignore selector covers `e`, or -1. An import cannot be sent to the page, so the helpers of `layout` are not these. */
export function ignoredBy(e: Element, ignore: string[]): number {
  return ignore.findIndex((selector) => {
    try {
      return e.closest(selector) !== null;
    } catch {
      return false;
    }
  });
}

/** Whether the reader can see this text: drawn, on the page, and in no box of one pixel that hides it from the eye. */
export function isReadText(node: Node, parent: Element): boolean {
  let drawn = parent;
  while (drawn.parentElement !== null && getComputedStyle(drawn).display === 'contents') drawn = drawn.parentElement;
  if (!drawn.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  for (let p: Element | null = drawn; p !== null && p !== document.body; p = p.parentElement) {
    const box = p.getBoundingClientRect();
    if ((box.width <= 1 || box.height <= 1) && getComputedStyle(p).overflow !== 'visible' && getComputedStyle(p).display !== 'inline') return false;
  }
  const range = document.createRange();
  range.selectNodeContents(node);
  const r = range.getBoundingClientRect();
  return r.width > 1 && r.height > 1 && r.right + window.scrollX > 0 && r.bottom + window.scrollY > 0;
}

export function isInLine(node: Node): boolean {
  if (node.nodeType !== Node.ELEMENT_NODE) return true;
  const e = node as Element;
  const display = getComputedStyle(e).display;
  return e.tagName !== 'BR' && (display === 'inline' || display === 'contents');
}

/** The line a text node is part of: it and the text and inline elements beside it, as one string. */
export function lineOf(node: Node): { first: Node; text: string } {
  let top: Node = node;
  while (top.parentElement !== null && top.parentElement !== document.body && isInLine(top.parentElement)) top = top.parentElement;
  const parts: Node[] = [top];
  for (let s = top.previousSibling; s !== null && isInLine(s) && parts.length < 50; s = s.previousSibling) parts.unshift(s);
  for (let s = top.nextSibling; s !== null && isInLine(s) && parts.length < 100; s = s.nextSibling) parts.push(s);
  const text = parts.map((p) => (p.nodeType === Node.COMMENT_NODE ? '' : (p.textContent ?? ''))).join('');
  return { first: parts[0] as Node, text: text.replace(/\s+/g, ' ').trim() };
}

/** A part of a page with a block of code in it writes about code: what reads as a fault there is its subject. */
export function writesOfCode(e: Element): boolean {
  const region = e.closest('article, main, [role="main"]') ?? document.body;
  return Array.from(region.querySelectorAll('pre')).some((pre) => (pre.textContent ?? '').trim() !== '');
}

export function scanText(arg: ContentArg, cssPath: (el: Element) => string): TextScan {
  const end = performance.now() + arg.budgetMs;
  let late = false;
  const wanted = new RegExp(arg.wanted);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const runs: TextRun[] = [];
  const seen = new Set<Node>();
  let looked = 0;
  let cut = false;
  for (let n = walker.nextNode(); n !== null && !cut && !late; n = walker.nextNode()) {
    late = performance.now() > end;
    if (++looked > arg.cap) cut = true;
    const parent = n.parentElement;
    if (cut || parent === null || !wanted.test(n.nodeValue ?? '') || parent.closest(arg.excluded) !== null) continue;
    if (!isReadText(n, parent) || writesOfCode(parent)) continue;
    const line = lineOf(n);
    if (seen.has(line.first) || line.text.length > arg.maxRun) continue;
    seen.add(line.first);
    if (runs.length >= arg.maxRuns) cut = true;
    else runs.push({ text: line.text, selector: cssPath(parent), kind: `${parent.tagName} ${Array.from(parent.classList).sort().join(' ')}`, ignoreIdx: ignoredBy(parent, arg.ignore) });
  }
  const headings = [document.title, ...Array.from(document.querySelectorAll('h1'), (h) => h.textContent ?? '').slice(0, 5)];
  return { runs, headings: headings.map((h) => h.slice(0, arg.maxRun)), cut, late, viewportWidth: document.documentElement.clientWidth };
}

/** Whether something in `e` turns without end, as a spinner does. */
export function turns(e: Element): boolean {
  if (e.querySelector('animate[repeatCount="indefinite"], animateTransform[repeatCount="indefinite"]') !== null) return true;
  return e.getAnimations({ subtree: true }).some((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity);
}

/** Whether the box of `p` holds a fixed element in it, as only a few styles make it do. */
export function holdsFixed(style: CSSStyleDeclaration): boolean {
  return style.transform !== 'none' || style.filter !== 'none' || style.perspective !== 'none' || /paint|layout|strict|content/.test(style.contain) || /transform|filter|perspective/.test(style.willChange);
}

/** What is left of the box of `e`, once the boxes it lies in and the screen have cut it off. */
export function seenBox(e: Element): { left: number; top: number; right: number; bottom: number } {
  let { left, top, right, bottom } = e.getBoundingClientRect();
  let position = getComputedStyle(e).position;
  for (let inner = e, p = e.parentElement; p !== null && p !== document.body && !inner.matches(':modal, :popover-open'); inner = p, p = p.parentElement) {
    const style = getComputedStyle(p);
    // a box cuts off only what is placed in it: not a fixed element, nor an absolute one when the box itself has no position
    const holds = position === 'fixed' ? holdsFixed(style) : position !== 'absolute' || style.position !== 'static' || holdsFixed(style);
    if (!holds) continue;
    position = style.position;
    if (style.display === 'contents' || style.display === 'inline') continue;
    const box = p.getBoundingClientRect();
    if (style.overflowX !== 'visible') [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
    if (style.overflowY !== 'visible') [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
  }
  return { left: Math.max(left, 0), top: Math.max(top, 0), right: Math.min(right, window.innerWidth), bottom: Math.min(bottom, window.innerHeight) };
}

/** Whether nothing can be seen through `e`: a picture, or a colour or an image behind it, that is not see-through. */
export function isOpaque(e: Element): boolean {
  let opacity = 1;
  for (let p: Element | null = e; p !== null; p = p.parentElement) opacity *= Number(getComputedStyle(p).opacity);
  if (opacity < 0.95) return false;
  const style = getComputedStyle(e);
  if (e.matches('img, video, iframe') || style.backgroundImage.includes('url(')) return true;
  const alpha = /^rgba\(.*,\s*([\d.]+)\)$/.exec(style.backgroundColor)?.[1] ?? /\/\s*([\d.]+)\)$/.exec(style.backgroundColor)?.[1] ?? '1';
  return Number(alpha) >= 0.95;
}

/** Whether a reader can see `e`: some of it is left by the boxes that cut it off, and nothing opaque lies over all of that. */
export function isInSight(e: Element): boolean {
  if (e.closest('[inert][aria-hidden="true"]') !== null) return false;
  const { left, top, right, bottom } = seenBox(e);
  if (right - left < 2 || bottom - top < 2) return false;
  // the page gives what lies in front only for what takes the pointer
  if (getComputedStyle(e).pointerEvents === 'none' || e.closest('[inert]') !== null) return true;
  const at = [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]] as const;
  return at.some(([x, y]) => {
    const hits = document.elementsFromPoint(left + (right - left) * x, top + (bottom - top) * y);
    const own = hits.findIndex((hit) => e.contains(hit) || (e instanceof SVGElement && hit === e.ownerSVGElement));
    return own >= 0 && !hits.slice(0, own).some(isOpaque);
  });
}

export function isLoader(e: Element): boolean {
  const box = e.getBoundingClientRect();
  if (box.width < 4 || box.height < 4 || box.top >= window.innerHeight || box.bottom <= 0 || box.left >= window.innerWidth || box.right <= 0) return false;
  const own = Array.from(e.childNodes, (n) => (n.nodeType === Node.TEXT_NODE ? (n.nodeValue ?? '') : '')).join('').trim();
  const words = /^(?:loading|please wait)\b[^.!?]{0,40}(?:…|\.{2,})$/i;
  const named = Array.from(e.classList).some((c) => /(?:^|[-_])(?:spinner|loading|loader)(?:$|[-_])/i.test(c) && !/loaded|done|complete/i.test(c));
  const declared = e.matches('[aria-busy="true"], [role="progressbar"]:not([aria-valuenow]), progress:not([value])');
  if (!declared && !named && !words.test(own)) return false;
  if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  if (declared || words.test(own)) return isInSight(e);
  // a class alone says little: what it names must be small in words, and turn or say that it loads
  const text = (e.textContent ?? '').trim();
  return text.length <= 60 && (words.test(text) || turns(e)) && isInSight(e);
}

/** The loaders on the first screen, each once: what is below is often loaded only when the reader gets there. */
export function scanLoaders(arg: Pick<ContentArg, 'ignore' | 'cap' | 'excluded'>, cssPath: (el: Element) => string): Loader[] {
  const found: Element[] = [];
  for (const e of Array.from(document.querySelectorAll('body *')).slice(0, arg.cap)) {
    if (!found.some((outer) => outer.contains(e)) && e.closest(arg.excluded) === null && isLoader(e)) found.push(e);
  }
  return found.slice(0, 10).map((e) => ({ selector: cssPath(e), ignoreIdx: ignoredBy(e, arg.ignore) }));
}

/** What the two scans call, in the page, by name. */
export const TEXT_HELPERS = [ignoredBy, isReadText, isInLine, lineOf, writesOfCode];
export const LOADER_HELPERS = [ignoredBy, turns, holdsFixed, seenBox, isOpaque, isInSight, isLoader];
