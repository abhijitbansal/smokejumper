'use client';

import { useEffect, useRef } from 'react';

export function ResizeDemo() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = 120;
    // A real ResizeObserver loop: the callback resizes the element it observes.
    const observer = new ResizeObserver(() => {
      if (width < 200) {
        width += 8;
        el.style.width = `${width}px`;
      }
    });
    observer.observe(el);
    el.style.width = `${width + 8}px`;
    return () => observer.disconnect();
  }, []);
  return <div ref={ref} style={{ width: 120, height: 24, background: '#e0e7ff' }} aria-hidden="true" />;
}
