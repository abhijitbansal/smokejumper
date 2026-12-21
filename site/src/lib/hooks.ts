import { useEffect, useRef, type RefObject } from 'react';
import { drive, drivePass } from './engine';
import { watchReveals } from './reveals';

type Render = (p: number, rect: DOMRect, vh: number) => void;

/**
 * Run render(p) from the page's one loop for a pinned section (kind "pin": progress through
 * a tall section) or an ordinary block (kind "pass": progress while it crosses the viewport).
 * render may close over refs; it never sets React state except on a discrete change.
 */
export function useScroll<T extends HTMLElement>(render: Render, kind: 'pin' | 'pass' = 'pin'): RefObject<T | null> {
  const ref = useRef<T>(null);
  const latest = useRef(render);
  latest.current = render;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const run = kind === 'pin' ? drive : drivePass;
    return run(el, (p, rect, vh) => latest.current(p, rect, vh));
  }, [kind]);
  return ref;
}

/** Reveal [data-reveal] targets inside this section the first time they are seen. */
export function useReveals<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return watchReveals(el);
  }, []);
  return ref;
}

/** Merge two refs onto one element. */
export function mergeRefs<T>(...refs: (RefObject<T | null> | ((n: T | null) => void))[]) {
  return (node: T | null) => {
    for (const r of refs) {
      if (typeof r === 'function') r(node);
      else (r as { current: T | null }).current = node;
    }
  };
}
