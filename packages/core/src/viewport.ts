import type { Viewport } from './types';

export function viewportFor(width: number): Viewport {
  return width < 768
    ? { width, height: 812, isMobile: true }
    : { width, height: 900, isMobile: false };
}
