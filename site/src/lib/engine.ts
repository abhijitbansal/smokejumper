import Lenis from 'lenis';
import { passProgress, pinProgress, prefersReducedMotion } from './math';

type Frame = (time: number) => void;

const subscribers = new Set<Frame>();
let lenis: Lenis | null = null;
let raf = 0;
let users = 0;

/**
 * One requestAnimationFrame loop runs the whole page. Lenis advances first, then every
 * scroll-driven section reads its own position and writes styles straight onto its
 * elements. Nothing goes through React state while scrolling.
 *
 * Reference counted so React StrictMode's double mount starts one loop, not two.
 */
export function startScroll(): () => void {
  users += 1;
  if (users === 1) {
    // Smoothing is the only change to how the page scrolls, and reduced motion turns it off.
    if (!prefersReducedMotion()) lenis = new Lenis({ lerp: 0.09, smoothWheel: true, wheelMultiplier: 0.9 });
    const loop = (time: number) => {
      lenis?.raf(time);
      subscribers.forEach((fn) => fn(time));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  }
  return () => {
    users -= 1;
    if (users > 0) return;
    cancelAnimationFrame(raf);
    lenis?.destroy();
    lenis = null;
  };
}

export function onFrame(fn: Frame): () => void {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

/**
 * Run render(p) for one pinned section, only while it is on screen and only when its
 * progress actually moved. This guard is what keeps a long page cheap.
 */
export function drive(section: Element, render: (p: number, rect: DOMRect, vh: number) => void): () => void {
  let last = -1;
  return onFrame(() => {
    const { p, rect, vh } = pinProgress(section);
    if (rect.bottom < 0 || rect.top > vh) return;
    if (Math.abs(p - last) < 0.00005) return;
    last = p;
    render(p, rect, vh);
  });
}

/** Like drive, for an ordinary block: p runs 0..1 while it crosses the viewport. */
export function drivePass(el: Element, render: (p: number, rect: DOMRect, vh: number) => void): () => void {
  let last = -1;
  return onFrame(() => {
    const { p, rect, vh } = passProgress(el);
    if (rect.bottom < -200 || rect.top > vh + 200) return;
    if (Math.abs(p - last) < 0.0002) return;
    last = p;
    render(p, rect, vh);
  });
}

/**
 * Arriving on index.html#report (from the Try it page's top bar, or a shared link): the sections are drawn by
 * script, so the browser's own jump to the hash ran before they existed. Go to the section once they do.
 */
export function jumpToHash(): void {
  let id: string;
  try {
    id = decodeURIComponent(window.location.hash.slice(1));
  } catch {
    // a hash such as #100% is not valid percent-encoding: there is no section to jump to, and the page must still draw
    return;
  }
  const target = id ? document.getElementById(id) : null;
  if (!target) return;
  requestAnimationFrame(() => {
    if (lenis) lenis.scrollTo(target, { immediate: true });
    else target.scrollIntoView();
  });
}

/** In-page links go through Lenis so they glide instead of jumping. */
export function scrollToTarget(selector: string): void {
  const target = document.querySelector(selector);
  if (!target) return;
  if (lenis) lenis.scrollTo(target as HTMLElement, { duration: 1.6 });
  else target.scrollIntoView();
}
