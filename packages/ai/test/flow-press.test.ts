// The one press of a step, against a fake element and a fake clock: one time limit for all that is waited for before the
// press, the stop read right before it, and what becomes of a press whose page does not come.
import type { ElementHandle, Locator } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pressOnce, type Press } from '../src/flow-press';

const HERE = { position: { x: 1, y: 1 } };
const covered = { why: 'covered' as const, by: '<div id="cover">' };
const timeoutError = (message: string): Error => Object.assign(new Error(message), { name: 'TimeoutError' });

interface Fake {
  /** from when on the element is enabled */
  enabledAfterMs?: number;
  /** what the last look finds, asked anew each time */
  look?: () => unknown;
  /** what the press does */
  press?: () => Promise<void>;
  /** how often the first element is found to be out of the page */
  detached?: number;
  /** how the element answers whether it is enabled, in place of `enabledAfterMs` */
  enabled?: () => Promise<boolean>;
}

/** A press of a fake element with `fake`'s ways; `hovers` holds the time each was given, `presses` what was pressed. */
function fakePress(fake: Fake, over: Partial<Press> = {}): { press: Press; hovers: number[]; presses: unknown[]; sent: () => boolean } {
  const start = Date.now();
  const hovers: number[] = [];
  const presses: unknown[] = [];
  let handles = 0;
  let sent = false;
  const handle = () => {
    const number = (handles += 1);
    return {
      number,
      isEnabled: fake.enabled ?? (async () => Date.now() - start >= (fake.enabledAfterMs ?? 0)),
      hover: async ({ timeout }: { timeout: number }) => {
        if (number <= (fake.detached ?? 0)) throw new Error('elementHandle.hover: Element is not attached to the DOM');
        hovers.push(timeout);
      },
      evaluate: async () => (fake.look ?? (() => HERE))(),
    };
  };
  const press: Press = {
    el: { elementHandle: async () => handle() } as unknown as Locator,
    ms: 2000,
    deadline: start + 2000,
    loadMs: 30_000,
    halted: () => null,
    sending: () => void (sent = true),
    stopLoading: async () => undefined,
    input: async (at: ElementHandle) => {
      presses.push((at as unknown as { number: number }).number);
      await fake.press?.();
    },
    ...over,
  };
  return { press, hovers, presses, sent: () => sent };
}

describe('the one press of a step', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('leaves the pointer only what the wait for an enabled element did not use', async () => {
    const { press, hovers, presses } = fakePress({ enabledAfterMs: 600 });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(600);
    await done;
    expect(hovers).toEqual([1400]);
    expect(presses).toEqual([1]);
  });

  it('gives the pointer half a second when the element became enabled late in the limit', async () => {
    const { press, hovers, presses } = fakePress({ enabledAfterMs: 1900 });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(1900);
    await done;
    expect(hovers).toEqual([500]);
    expect(presses).toEqual([1]);
  });

  it('presses an element that becomes enabled in the last moment of the limit', async () => {
    const { press, presses } = fakePress({ enabledAfterMs: 1999 });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(presses).toEqual([1]);
  });

  it('waits for a cover to go without moving the pointer again', async () => {
    let looks = 0;
    const { press, hovers, presses } = fakePress({ look: () => ((looks += 1) < 4 ? covered : HERE) });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(400);
    await done;
    expect(hovers).toHaveLength(1);
    expect(presses).toEqual([1]);
  });

  it.each([
    ['stays disabled', { enabledAfterMs: Number.POSITIVE_INFINITY }, 'stayed disabled'],
    ['stays covered', { look: () => covered }, 'stayed covered by <div id="cover">'],
    ['is disabled by the time of the press', { look: () => ({ why: 'disabled' }) }, 'stayed disabled'],
  ])('presses nothing on an element that %s, and says why', async (_what, fake, why) => {
    const { press, presses, sent } = fakePress(fake);
    const failed = expect(pressOnce(press)).rejects.toThrow(`Timeout 2000ms exceeded: the element ${why}, so it was not pressed`);
    await vi.advanceTimersByTimeAsync(2500);
    await failed;
    expect(presses).toEqual([]);
    expect(sent()).toBe(false);
  });

  it('presses nothing once the flow is stopped while the element is waited for', async () => {
    const stop = new Error('stop');
    let stopped = false;
    setTimeout(() => void (stopped = true), 300);
    const { press, presses, sent } = fakePress({ look: () => (stopped ? HERE : covered) }, { halted: () => (stopped ? stop : null) });
    const failed = expect(pressOnce(press)).rejects.toBe(stop);
    await vi.advanceTimersByTimeAsync(500);
    await failed;
    expect(presses).toEqual([]);
    expect(sent()).toBe(false);
  });

  it('presses the element the page drew in place of the one that was taken out', async () => {
    const { press, presses } = fakePress({ detached: 1 });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(presses).toEqual([2]);
  });

  it.each([
    ['is drawn anew every time it is looked at', { detached: Number.POSITIVE_INFINITY }, 'was gone'],
    ['is drawn anew each time it is about to be pressed', { look: () => ({ why: 'gone' }) }, 'was gone'],
    ['never says whether it is enabled', { enabled: () => new Promise<boolean>(() => undefined) }, 'stayed disabled'],
    ['never answers the last look', { look: () => new Promise(() => undefined) }, 'stayed hidden, covered or moving'],
  ])('gives up, within its limit, on an element that %s', async (_what, fake, why) => {
    const { press, presses } = fakePress(fake);
    let outcome = 'still waiting';
    pressOnce(press).then(
      () => void (outcome = 'pressed'),
      (e: Error) => void (outcome = e.message),
    );
    // the limit is 2000 ms, and half a second is all that may be added to it
    await vi.advanceTimersByTimeAsync(2600);
    expect(outcome).toBe(`Timeout 2000ms exceeded: the element ${why}, so it was not pressed`);
    expect(presses).toEqual([]);
  });

  it('ends the wait for the page of a press when the flow is stopped, with the press on record', async () => {
    const stop = new Error('stop');
    let stopped = false;
    const { press, presses, sent } = fakePress({ press: () => new Promise<void>(() => undefined) }, { halted: () => (stopped ? stop : null) });
    const failed = expect(pressOnce(press)).rejects.toBe(stop);
    await vi.advanceTimersByTimeAsync(300);
    stopped = true;
    await vi.advanceTimersByTimeAsync(100);
    await failed;
    expect(presses).toEqual([1]);
    expect(sent()).toBe(true);
  });

  it('takes a press whose page did not come in time for made, and gives the page up', async () => {
    const waiting = timeoutError('elementHandle.click: Timeout 30000ms exceeded.\nCall log:\n  - click action done\n  - waiting for scheduled navigations to finish');
    let givenUp = 0;
    const { press } = fakePress({ press: () => Promise.reject(waiting) }, { stopLoading: async () => void (givenUp += 1) });
    const done = expect(pressOnce(press)).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(givenUp).toBe(1);
  });

  it('fails a press whose events were not made in time', async () => {
    const stuck = timeoutError('elementHandle.click: Timeout 30000ms exceeded.\nCall log:\n  - performing click action');
    const { press } = fakePress({ press: () => Promise.reject(stuck) });
    const failed = expect(pressOnce(press)).rejects.toBe(stuck);
    await vi.advanceTimersByTimeAsync(100);
    await failed;
  });
});
