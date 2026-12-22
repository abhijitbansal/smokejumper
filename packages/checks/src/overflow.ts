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

/** The elements that reach past the right edge of the viewport and are not inside another one that does, at most `limit`. `cut` says one more qualified. */
function overflowingElements(els: Element[], vw: number, limit: number): { found: Element[]; cut: boolean } {
  const picked = new Set<Element>();
  const found: Element[] = [];
  for (const el of els) {
    if (el === document.body || el === document.documentElement) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.right <= vw + 1) continue;
    const s = styleOf(el);
    if (s.visibility === 'hidden' || s.display === 'none' || s.position === 'fixed') continue;
    if (isExcluded(el) || isSrOnly(el) || inClippingAncestor(el)) continue;
    let covered = false;
    for (let p = el.parentElement; p; p = p.parentElement) {
      if (picked.has(p)) {
        covered = true;
        break;
      }
    }
    if (covered) continue;
    // one more element that qualifies, past the limit: the list is cut
    if (found.length >= limit) return { found, cut: true };
    picked.add(el);
    found.push(el);
  }
  return { found, cut: false };
}

/** The page scrolls sideways (and the root or body does not hide it): the elements that cause it, or the root when none can be named. */
function pageScrollCandidates(els: Element[], arg: { ignore: string[]; maxPageScroll: number }, cssPath: (el: Element) => string, vw: number): { candidates: Candidate[]; cut: boolean } {
  const de = document.documentElement;
  const bodyHides = isClipX(de) || isClipX(document.body);
  if (de.scrollWidth <= de.clientWidth + 1 || bodyHides) return { candidates: [], cut: false };
  const { found, cut } = overflowingElements(els, vw, arg.maxPageScroll);
  const candidates: Candidate[] = [];
  if (found.length === 0) {
    candidates.push({ kind: 'page-scroll', selector: 'html', ignoreIdx: -1, right: de.scrollWidth });
  }
  for (const el of found) {
    candidates.push({
      kind: 'page-scroll',
      selector: cssPath(el),
      ignoreIdx: ignoreIndex(el, arg.ignore),
      right: Math.round(el.getBoundingClientRect().right),
    });
  }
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

/** The elements that hide part of their own text sideways, as text and not as an ellipsis, a line clamp, a scroll container or a screen-reader-only box. */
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
    if (textIsClipped(el, box.right - (parseFloat(s.borderRightWidth) || 0))) {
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
const SCAN_HELPERS = [styleOf, isScrollX, isClipX, inScrollContainer, inClippingAncestor, isSrOnly, isExcluded, ignoreIndex, overflowingElements, pageScrollCandidates, textIsClipped, clipCandidates];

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
