import type { Page } from 'playwright';
import type { CheckContext, CheckPlugin, CheckSession, RawFinding } from '@smokejumper/core';
import { evalInPage } from './in-page';

const ELEMENT_CAP = 5000;
const MAX_PAGE_SCROLL_FINDINGS = 10;
const RECHECK_MS = 1000;

interface Candidate {
  kind: 'page-scroll' | 'clip';
  selector: string;
  ignoreIdx: number;
  right?: number;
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
  viewportWidth: number;
}

// The functions down to `scan` run in the page (evalInPage sends them as source, D71): each refers to nothing but the
// page's globals and the others, so it takes what it reads as a parameter.

function styleOf(e: Element): CSSStyleDeclaration {
  return getComputedStyle(e);
}
function isScrollX(e: Element): boolean {
  return ['auto', 'scroll'].includes(styleOf(e).overflowX);
}
function isClipX(e: Element): boolean {
  return ['hidden', 'clip'].includes(styleOf(e).overflowX);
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
function isSrOnly(e: Element): boolean {
  for (let p: Element | null = e; p && p !== document.body; p = p.parentElement) {
    const r = p.getBoundingClientRect();
    const s = styleOf(p);
    if (r.width <= 1 && r.height <= 1) return true;
    if (s.position === 'absolute' && (/^rect\(0(px)?,? ?0(px)?,? ?0(px)?,? ?0(px)?\)$/.test(s.clip) || /inset\(50%\)/.test(s.clipPath))) {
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
  right: number;
  ignoreIdx: number;
  sameKind: number;
}

/**
 * The elements that reach past the right edge of the viewport, not inside another one that does. What is inside a button or a
 * link stands for that control, once, and elements of one kind are one, named by the first. At most `limit` kinds; `cut`
 * says one more qualified.
 */
function overflowingElements(els: Element[], ignore: string[], vw: number, limit: number): { found: Reaching[]; cut: boolean } {
  const picked = new Set<Element>();
  const kinds = new Map<string, Reaching>();
  let cut = false;
  for (const el of els) {
    if (el === document.body || el === document.documentElement) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.right <= vw + 1) continue;
    const s = styleOf(el);
    if (s.visibility === 'hidden' || s.display === 'none') continue;
    if (el.closest('[aria-roledescription*="carousel" i], pre, code') !== null || isSrOnly(el) || inClippingAncestor(el) || inFixedBox(el)) continue;
    const owner = el.closest('button, a[href], [role="button"], summary') ?? el;
    if (isPickedAlready(owner, picked)) continue;
    picked.add(owner);
    const ignoreIdx = ignoreIndex(el, ignore);
    const kind = kindOf(owner, ignoreIdx);
    const known = kinds.get(kind);
    if (known) known.sameKind++;
    else if (kinds.size >= limit) cut = true;
    else kinds.set(kind, { el: owner, right: r.right, ignoreIdx, sameKind: 0 });
  }
  return { found: Array.from(kinds.values()), cut };
}

/** The element of any kind that reaches farthest past the edge, outside fixed and clipping boxes: the cause when nothing else is. */
function widestElement(els: Element[], vw: number): Element | null {
  let widest: Element | null = null;
  let edge = vw + 1;
  for (const el of els) {
    if (el === document.body || el === document.documentElement) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.right <= edge || inFixedBox(el) || inClippingAncestor(el)) continue;
    widest = el;
    edge = r.right;
  }
  return widest;
}

/** The page scrolls sideways (and the root or body does not hide it): the elements that cause it, or the root when none can be named. */
function pageScrollCandidates(els: Element[], arg: { ignore: string[]; maxPageScroll: number }, cssPath: (el: Element) => string, vw: number): { candidates: Candidate[]; cut: boolean } {
  const de = document.documentElement;
  const bodyHides = isClipX(de) || isClipX(document.body);
  if (de.scrollWidth <= de.clientWidth + 1 || bodyHides) return { candidates: [], cut: false };
  const { found, cut } = overflowingElements(els, arg.ignore, vw, arg.maxPageScroll);
  if (found.length === 0) {
    const widest = widestElement(els, vw);
    if (!widest) return { candidates: [{ kind: 'page-scroll', selector: 'html', ignoreIdx: -1, right: de.scrollWidth }], cut };
    found.push({ el: widest, right: widest.getBoundingClientRect().right, ignoreIdx: ignoreIndex(widest, arg.ignore), sameKind: 0 });
  }
  const candidates = found.map(({ el, right, ignoreIdx, sameKind }): Candidate => ({
    kind: 'page-scroll',
    selector: cssPath(el),
    ignoreIdx,
    right: Math.round(right),
    ...(sameKind > 0 ? { sameKind } : {}),
  }));
  return { candidates, cut };
}

/** Some text of `el` reaches past its right edge `limit` (the box less its border) and `el` is what clips it. */
function textIsClipped(el: Element, limit: number): boolean {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if ((n.nodeValue ?? '').trim() === '') continue;
    const parent = n.parentElement;
    if (!parent || styleOf(parent).visibility === 'hidden') continue;
    let owner: Element | null = parent;
    while (owner && owner !== el && !isClipX(owner) && !isScrollX(owner)) owner = owner.parentElement;
    if (owner !== el) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const r = range.getBoundingClientRect();
    if (r.width > 0 && r.right > limit + 1) return true;
  }
  return false;
}

/** What a control is called and how it is classed: an arrow is often an icon, with its meaning in a label or a class. */
function wordsOf(control: Element): string {
  const labelled = (control.getAttribute('aria-labelledby') ?? '').split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '');
  const images = Array.from(control.querySelectorAll('img[alt]'), (img) => img.getAttribute('alt'));
  return [control.getAttribute('aria-label'), control.getAttribute('title'), control.getAttribute('value'), control.getAttribute('class'), control.textContent, ...labelled, ...images].join(' ');
}

/**
 * Whether the reader moves the content of `box`: it snaps as it scrolls, or a visible next or previous control sits in it or
 * in one of its two nearest ancestors (not the body, where any such link of the page would count).
 */
function isPaged(box: Element): boolean {
  if (styleOf(box).getPropertyValue('scroll-snap-type') !== 'none') return true;
  let around: Element | null = box;
  for (let level = 0; around && level <= 2 && around !== document.body; level++, around = around.parentElement) {
    for (const control of Array.from(around.querySelectorAll('button, a[href], [role="button"], input[type="button"], input[type="image"]'))) {
      const r = control.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0 || styleOf(control).visibility === 'hidden') continue;
      if (/\b(next|prev|previous|forward|back)\b/i.test(wordsOf(control))) return true;
    }
  }
  return false;
}

/** The elements that hide part of their own text sideways, as text and not as an ellipsis, a line clamp, a scroll container, a screen-reader-only box or a carousel. */
function clipCandidates(els: Element[], arg: { ignore: string[] }, cssPath: (el: Element) => string): Candidate[] {
  const candidates: Candidate[] = [];
  for (const el of els) {
    if (el === document.body || el === document.documentElement || !isClipX(el)) continue;
    if (el.clientWidth <= 0 || el.scrollWidth <= el.clientWidth + 1) continue;
    const s = styleOf(el);
    if (s.textOverflow === 'ellipsis') continue;
    if (s.getPropertyValue('-webkit-line-clamp') !== 'none' && s.getPropertyValue('-webkit-line-clamp') !== '') continue;
    if (isExcluded(el) || isSrOnly(el) || inScrollContainer(el)) continue;
    const box = el.getBoundingClientRect();
    if (textIsClipped(el, box.right - (parseFloat(s.borderRightWidth) || 0)) && !isPaged(el)) {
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
  arg: { ignore: string[]; cap: number; maxPageScroll: number },
  cssPath: (el: Element) => string,
): ScanResult {
  const vw = document.documentElement.clientWidth;
  const all = Array.from(document.querySelectorAll('*'));
  const capped = all.length > arg.cap;
  const els = capped ? all.slice(0, arg.cap) : all;
  const pageScroll = pageScrollCandidates(els, arg, cssPath, vw);
  const candidates = [...pageScroll.candidates, ...clipCandidates(els, arg, cssPath)];
  return { candidates, examined: els.length, total: all.length, capped, pageScrollCut: pageScroll.cut, viewportWidth: vw };
}

/** What `scan` calls, in the page, by name. */
const SCAN_HELPERS = [styleOf, isScrollX, isClipX, inScrollContainer, inClippingAncestor, isSrOnly, isExcluded, ignoreIndex, inFixedBox, isPickedAlready, kindOf, overflowingElements, widestElement, pageScrollCandidates, textIsClipped, wordsOf, isPaged, clipCandidates];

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

class OverflowSession implements CheckSession {
  private result: ScanResult | null = null;
  constructor(private readonly ctx: CheckContext) {}

  async setup(): Promise<void> {}

  private measure(page: Page): Promise<ScanResult> {
    return evalInPage(
      page,
      scan,
      { ignore: this.ctx.suppressions.map((s) => s.pattern), cap: ELEMENT_CAP, maxPageScroll: MAX_PAGE_SCROLL_FINDINGS },
      SCAN_HELPERS,
    );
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
    const whole = stays.some((c) => c.ignoreIdx < 0) ? [] : wholePageScroll(first, second, stays.length > 0);
    this.result = { ...second, candidates: [...whole, ...kept] };
  }

  warnings(): string[] {
    const r = this.result;
    return r?.capped ? [`overflow examined ${r.examined} of ${r.total} elements`] : [];
  }

  /** `overflow` when the scan looked at the first 5000 elements only, or listed the first page-scroll findings and left more out. */
  capped(): string[] {
    return this.result?.capped || this.result?.pageScrollCut ? ['overflow'] : [];
  }

  async evaluate(): Promise<RawFinding[]> {
    const r = this.result;
    if (!r) return [];
    return r.candidates.map((c): RawFinding => {
      const details: Record<string, unknown> = { kind: c.kind, viewportWidth: r.viewportWidth };
      if (c.right !== undefined) details.rightEdge = c.right;
      if (c.scrollWidth !== undefined) details.scrollWidth = c.scrollWidth;
      if (c.clientWidth !== undefined) details.clientWidth = c.clientWidth;
      if (c.sameKind !== undefined) details.sameKind = c.sameKind;
      if (r.capped) Object.assign(details, { capped: true, examined: r.examined, totalElements: r.total });
      const message =
        c.kind === 'page-scroll'
          ? `Page scrolls sideways at ${r.viewportWidth}px: ${c.selector} extends past the right edge (to ${c.right}px)`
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
