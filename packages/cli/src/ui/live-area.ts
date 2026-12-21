import type { RunEvent } from '@smokejumper/core';
import { EMPTY_LIVE, reduceLive, renderLive, type LiveState } from './live';
import { MIN_COLUMNS, MIN_ROWS } from './mode';
import type { Style } from './style';

export interface TtyOut {
  write(text: string): void;
}

/** Calls `fn` every `everyMs` until the function it returns is called. The real one is `setInterval` that does not keep the process alive. */
export interface Ticker {
  start(fn: () => void, everyMs: number): () => void;
}

export interface LiveArea {
  /** Writes `line` (which may hold line ends) above the area and draws the area again under it, in one write. */
  print(line: string): void;
  onEvent(event: RunEvent): void;
  /** Erases the area and stops the ticker. Every later call does nothing. */
  stop(): void;
}

export const LIVE_TICK_MS = 100;

export const intervalTicker: Ticker = {
  start(fn, everyMs) {
    const timer = setInterval(fn, everyMs);
    timer.unref();
    return () => clearInterval(timer);
  },
};

export interface LiveAreaDeps {
  out: TtyOut;
  ticker: Ticker;
  now: () => number;
  style: Style;
  crawl: boolean;
  /** the terminal now; the session passes `io.stderrColumns` and `io.stderrRows` */
  size?: () => { columns?: number; rows?: number };
}

/** Moves up over `lines` drawn lines and clears from there to the end of the screen. */
function erase(lines: number): string {
  return lines > 0 ? `\u001b[${lines}A\r\u001b[0J` : '';
}

/** Whether the terminal now is wide and tall enough for a frame (one that gives no size is taken to be). */
function fits(size: LiveAreaDeps['size']): boolean {
  const { columns, rows } = size?.() ?? {};
  return !(columns !== undefined && columns < MIN_COLUMNS) && !(rows !== undefined && rows < MIN_ROWS);
}

/**
 * The progress area under the lines a command prints: redrawn in place on a tick, and drawn again under each line printed above it.
 * It draws nothing before the first pass starts. It never hides the cursor, so no signal handler has to put it back.
 * The erase counts the lines it drew, so a frame is empty (and anything printed is one line each) while the terminal is under
 * MIN_COLUMNS or MIN_ROWS: nothing wraps inside a counted frame.
 */
export function createLiveArea(deps: LiveAreaDeps): LiveArea {
  let state: LiveState | null = null;
  let stopTicker: (() => void) | null = null;
  let drawn = 0;
  let frame = 0;
  let stopped = false;

  /** Erases what is drawn, writes `above`, then the next frame: one write, and none when there is nothing to write. */
  const paint = (above: string): void => {
    const lines = state !== null && fits(deps.size) ? renderLive(state, deps.now(), frame, deps.style) : [];
    const text = erase(drawn) + above + lines.map((line) => `${line}\n`).join('');
    drawn = lines.length;
    if (text !== '') deps.out.write(text);
  };

  const tick = (): void => {
    if (stopped) return;
    frame++;
    paint('');
  };

  return {
    print(line) {
      if (stopped) return;
      paint(`${line}\n`);
    },
    onEvent(event) {
      if (stopped) return;
      if (state === null) {
        if (event.type !== 'pass-start') return;
        state = EMPTY_LIVE(deps.now(), deps.crawl);
        stopTicker = deps.ticker.start(tick, LIVE_TICK_MS);
        state = reduceLive(state, event, deps.now());
        paint('');
        return;
      }
      state = reduceLive(state, event, deps.now());
    },
    stop() {
      if (stopped) return;
      stopped = true;
      stopTicker?.();
      stopTicker = null;
      const text = erase(drawn);
      drawn = 0;
      if (text !== '') deps.out.write(text);
    },
  };
}
