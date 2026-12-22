import { screenForWidth, type Screen } from '@smokejumper/spec';
import { MAX_RUN_SCREENS } from './run-record';
import type { RunScreen, Viewport } from './types';

/** `run.screens` (D411): the screen of each of the widths, narrowest first, at most `MAX_RUN_SCREENS`. */
export function runScreensOf(widths: readonly number[], screens: readonly Screen[]): RunScreen[] {
  const sorted = [...new Set(widths)].sort((a, b) => a - b).slice(0, MAX_RUN_SCREENS);
  return sorted.map((width) => {
    const { name, height } = screens.find((s) => s.width === width) ?? screenForWidth(width);
    return { name, width, height };
  });
}

/** The window a page is opened in at `width`: the run's screen of that width, else the size the width has by itself (D411). */
export function viewportFor(width: number, screens: readonly Screen[] = []): Viewport {
  const { height, isMobile } = screens.find((s) => s.width === width) ?? screenForWidth(width);
  return { width, height, isMobile };
}
