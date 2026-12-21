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

function scan(
  arg: { ignore: string[]; cap: number; maxPageScroll: number },
  cssPath: (el: Element) => string,
): ScanResult {
  const de = document.documentElement;
  const vw = de.clientWidth;
  const all = Array.from(document.querySelectorAll('*'));
  const capped = all.length > arg.cap;
  const els = capped ? all.slice(0, arg.cap) : all;
  const style = (e: Element): CSSStyleDeclaration => getComputedStyle(e);
  const isScrollX = (e: Element): boolean => ['auto', 'scroll'].includes(style(e).overflowX);
  const isClipX = (e: Element): boolean => ['hidden', 'clip'].includes(style(e).overflowX);
  const inScrollContainer = (e: Element): boolean => {
    for (let p = e.parentElement; p; p = p.parentElement) if (isScrollX(p)) return true;
    return false;
  };
  const inClippingAncestor = (e: Element): boolean => {
    for (let p = e.parentElement; p && p !== document.body && p !== de; p = p.parentElement) {
      if (isScrollX(p) || isClipX(p)) return true;
    }
    return false;
  };
  const srOnly = (e: Element): boolean => {
    for (let p: Element | null = e; p && p !== document.body; p = p.parentElement) {
      const r = p.getBoundingClientRect();
      const s = style(p);
      if (r.width <= 1 && r.height <= 1) return true;
      if (s.position === 'absolute' && (/^rect\(0(px)?,? ?0(px)?,? ?0(px)?,? ?0(px)?\)$/.test(s.clip) || /inset\(50%\)/.test(s.clipPath))) {
        return true;
      }
    }
    return false;
  };
  const excluded = (e: Element): boolean =>
    e.closest('[aria-roledescription*="carousel" i], pre, code') !== null ||
    /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.tagName);
  const ignoreIdx = (e: Element): number =>
    arg.ignore.findIndex((sel) => {
      try {
        return e.closest(sel) !== null;
      } catch {
        return false;
      }
    });

  const candidates: Candidate[] = [];
  let pageScrollCut = false;
  const bodyHides = isClipX(de) || isClipX(document.body);
  if (de.scrollWidth > de.clientWidth + 1 && !bodyHides) {
    const picked = new Set<Element>();
    const found: Element[] = [];
    for (const el of els) {
      if (el === document.body || el === de) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.right <= vw + 1) continue;
      const s = style(el);
      if (s.visibility === 'hidden' || s.display === 'none' || s.position === 'fixed') continue;
      if (excluded(el) || srOnly(el) || inClippingAncestor(el)) continue;
      let covered = false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (picked.has(p)) {
          covered = true;
          break;
        }
      }
      if (covered) continue;
      // one more element that qualifies, past the limit: the list is cut
      if (found.length >= arg.maxPageScroll) {
        pageScrollCut = true;
        break;
      }
      picked.add(el);
      found.push(el);
    }
    if (found.length === 0) {
      candidates.push({ kind: 'page-scroll', selector: 'html', ignoreIdx: -1, right: de.scrollWidth });
    }
    for (const el of found) {
      candidates.push({
        kind: 'page-scroll',
        selector: cssPath(el),
        ignoreIdx: ignoreIdx(el),
        right: Math.round(el.getBoundingClientRect().right),
      });
    }
  }

  for (const el of els) {
    if (el === document.body || el === de || !isClipX(el)) continue;
    if (el.clientWidth <= 0 || el.scrollWidth <= el.clientWidth + 1) continue;
    const s = style(el);
    if (s.textOverflow === 'ellipsis') continue;
    if (s.getPropertyValue('-webkit-line-clamp') !== 'none' && s.getPropertyValue('-webkit-line-clamp') !== '') continue;
    if (excluded(el) || srOnly(el) || inScrollContainer(el)) continue;
    const box = el.getBoundingClientRect();
    const limit = box.right - (parseFloat(s.borderRightWidth) || 0);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let clipped = false;
    for (let n = walker.nextNode(); n && !clipped; n = walker.nextNode()) {
      if ((n.nodeValue ?? '').trim() === '') continue;
      const parent = n.parentElement;
      if (!parent || style(parent).visibility === 'hidden') continue;
      let owner: Element | null = parent;
      while (owner && owner !== el && !isClipX(owner) && !isScrollX(owner)) owner = owner.parentElement;
      if (owner !== el) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (r.width > 0 && r.right > limit + 1) clipped = true;
    }
    if (clipped) {
      candidates.push({
        kind: 'clip',
        selector: cssPath(el),
        ignoreIdx: ignoreIdx(el),
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      });
    }
  }
  return { candidates, examined: els.length, total: all.length, capped, pageScrollCut, viewportWidth: vw };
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
    this.result = { ...second, candidates: second.candidates.filter((c) => stable.has(`${c.kind}:${c.selector}`)) };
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
