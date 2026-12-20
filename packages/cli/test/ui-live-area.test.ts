import { describe, expect, it } from 'vitest';
import type { RunEvent } from '@smokejumper/core';
import { createLiveArea, LIVE_TICK_MS } from '../src/ui/live-area';
import type { UiMode } from '../src/ui/mode';
import { styleFor } from '../src/ui/style';

const MODE: UiMode = { layout: 'rich', color: false, unicode: true, links: false };
const ERASE_2 = '\u001b[2A\r\u001b[0J';

const start = (label: string, scheduled: number): RunEvent => ({ type: 'pass-start', label, route: '/a', url: 'http://localhost/a', width: 375, kind: 'page', scheduled });
const end = (label: string, finished: number, scheduled: number): RunEvent => ({
  type: 'pass-end', label, route: '/a', url: 'http://localhost/a', width: 375, kind: 'page', outcome: 'ok', findings: 0, durationMs: 100, finished, scheduled,
});

/** a fake TTY stream that records every write, a ticker the test fires by hand, a clock and a terminal size the test sets */
function harness(initialSize: { columns?: number; rows?: number } = { columns: 80, rows: 24 }) {
  const writes: string[] = [];
  let fn: (() => void) | null = null;
  const ticker = { started: 0, stopped: 0, everyMs: -1 };
  let nowMs = 0;
  let terminal = initialSize;
  const area = createLiveArea({
    out: { write: (text) => void writes.push(text) },
    ticker: {
      start(callback, everyMs) {
        ticker.started++;
        ticker.everyMs = everyMs;
        fn = callback;
        return () => void ticker.stopped++;
      },
    },
    now: () => nowMs,
    style: styleFor(MODE, () => terminal.columns),
    crawl: false,
    size: () => terminal,
  });
  return {
    area,
    writes,
    ticker,
    // the callback is kept after the ticker was stopped, so a late tick can be tried
    tick: () => fn?.(),
    clock: { set: (ms: number) => void (nowMs = ms) },
    size: { set: (next: { columns?: number; rows?: number }) => void (terminal = next) },
  };
}

describe('createLiveArea', () => {
  it('redraws in place: the second frame first moves up over the first and erases it', () => {
    const { area, writes, tick, clock } = harness();
    area.onEvent(start('/a@375', 2));
    clock.set(100);
    tick();
    expect(writes[0]).toBe('⠋ [░░░░░░░░░░░░░░░░░░░░] 0/2  0:00 elapsed\n  ▸ /a@375  0.0s\n');
    expect(writes[1]).toBe(`${ERASE_2}⠙ [░░░░░░░░░░░░░░░░░░░░] 0/2  0:00 elapsed\n  ▸ /a@375  0.1s\n`);
    expect(writes).toHaveLength(2);
  });

  it('starts the ticker at the first pass, every LIVE_TICK_MS, and only once', () => {
    const { area, ticker } = harness();
    expect(ticker.started).toBe(0);
    area.onEvent({ type: 'round', round: 1, pages: 1 });
    expect(ticker.started).toBe(0);
    area.onEvent(start('/a@375', 2));
    area.onEvent(start('/b@375', 2));
    expect(ticker.started).toBe(1);
    expect(ticker.everyMs).toBe(LIVE_TICK_MS);
    expect(LIVE_TICK_MS).toBe(100);
  });

  it('a printed line goes above the area, which is drawn again under it, in one write', () => {
    const { area, writes } = harness();
    area.onEvent(start('/a@375', 2));
    area.print('warning: x');
    expect(writes).toHaveLength(2);
    expect(writes[1]).toBe(`${ERASE_2}warning: x\n⠋ [░░░░░░░░░░░░░░░░░░░░] 0/2  0:00 elapsed\n  ▸ /a@375  0.0s\n`);
  });

  it('draws nothing before the first pass starts, and a line printed then is written as it is', () => {
    const { area, writes, tick } = harness();
    area.onEvent({ type: 'round', round: 1, pages: 3 });
    area.onEvent(end('/a@375', 1, 2));
    tick();
    expect(writes).toEqual([]);
    area.print('plan: 3 pages');
    expect(writes).toEqual(['plan: 3 pages\n']);
  });

  it('a finished pass takes its line out of the frame and its counters into the bar', () => {
    const { area, writes, tick } = harness();
    area.onEvent(start('/a@375', 2));
    area.onEvent(end('/a@375', 1, 2));
    tick();
    expect(writes.at(-1)).toBe(`${ERASE_2}⠙ [██████████░░░░░░░░░░] 1/2  0:00 elapsed\n`);
    // the next frame has one line to erase
    tick();
    expect(writes.at(-1)).toBe('\u001b[1A\r\u001b[0J⠹ [██████████░░░░░░░░░░] 1/2  0:00 elapsed\n');
  });

  it('stop erases the area, stops the ticker and silences later ticks and events', () => {
    const { area, writes, tick, ticker } = harness();
    area.onEvent(start('/a@375', 2));
    area.stop();
    expect(writes.at(-1)).toBe(ERASE_2);
    expect(ticker.stopped).toBe(1);
    const count = writes.length;
    tick();
    area.onEvent(start('/b@375', 2));
    area.print('late');
    expect(writes).toHaveLength(count);
  });

  it('stop twice writes the erase once', () => {
    const { area, writes, ticker } = harness();
    area.onEvent(start('/a@375', 2));
    area.stop();
    area.stop();
    expect(writes.filter((w) => w === ERASE_2)).toHaveLength(1);
    expect(ticker.stopped).toBe(1);
  });

  it('stop before any pass writes nothing and stops no ticker', () => {
    const { area, writes, ticker } = harness();
    area.stop();
    expect(writes).toEqual([]);
    expect(ticker.stopped).toBe(0);
  });

  it.each([
    ['30 columns', { columns: 30 }],
    ['5 rows', { rows: 5 }],
  ] as const)('a terminal that got down to %s gets no frame, and its printed lines still come', (_name, small) => {
    const { area, writes, tick, size } = harness();
    area.onEvent(start('/a@375', 2));
    // control: a two-line frame is up
    expect(writes[0]?.endsWith('  ▸ /a@375  0.0s\n')).toBe(true);
    size.set(small);
    tick();
    expect(writes.at(-1)).toBe(ERASE_2);
    area.print('warning: x');
    expect(writes.at(-1)).toBe('warning: x\n');
    size.set({ columns: 80, rows: 24 });
    tick();
    expect(writes.at(-1)?.startsWith('\u001b')).toBe(false);
    expect(writes.at(-1)?.split('\n')[1]).toBe('  ▸ /a@375  0.0s');
  });

  it.each([
    ['39 columns', { columns: 39 }, false],
    ['40 columns', { columns: 40 }, true],
    ['7 rows', { rows: 7 }, false],
    ['8 rows', { rows: 8 }, true],
    ['an unknown size', {}, true],
  ] as const)('a terminal of %s gets a frame: %s', (_name, terminal, drawn) => {
    const { area, writes, tick } = harness(terminal);
    area.onEvent(start('/a@375', 2));
    tick();
    expect(writes.some((w) => w.includes('▸ /a@375'))).toBe(drawn);
  });

  it('writes nothing on a tick that has nothing to erase and nothing to draw', () => {
    const { area, writes, tick, size } = harness({ columns: 30 });
    area.onEvent(start('/a@375', 2));
    tick();
    tick();
    expect(writes).toEqual([]);
    size.set({ columns: 80 });
    tick();
    expect(writes).toHaveLength(1);
  });
});
