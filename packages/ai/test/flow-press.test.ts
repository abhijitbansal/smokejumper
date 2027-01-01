// The one press of a step, against a fake element and a fake clock: one time limit for all that is waited for before the
// press, the stop read right before it, and what the step makes of what the press hit.
import type { Locator, Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pressOnce, type Press } from '../src/flow-press';
import { guardHandle, NO_ARRIVAL, pageOfOneFrame, type FakeGuard } from './helpers/fake-guard';

const COVERED = { other: '<div id="cover">' };
const never = (): Promise<never> => new Promise(() => undefined);
const timeoutError = (message: string): Error => Object.assign(new Error(message), { name: 'TimeoutError' });

interface Fake {
  /** from when on the element is enabled */
  enabledAfterMs?: number;
  /** how the element answers whether it is enabled, in place of `enabledAfterMs` */
  enabled?: () => Promise<boolean>;
  /** what the last look finds, asked anew each time */
  look?: () => unknown;
  /** what the pointer meets on its way to the element */
  hover?: (count: number) => Promise<void>;
  /** how often the first element is found to be out of the page */
  detached?: number;
  /** what the press hit, as the page says */
  hit?: () => unknown;
  /** what becomes of the button going down */
  down?: () => Promise<void>;
  /** the frames of the page beside the one of the element */
  frames?: unknown[];
}

/** Another frame of the page, which answers after `afterMs`; `listening` says whether its guard is on. */
function otherFrame(afterMs: number) {
  const state = { listening: false };
  const guard = guardHandle({ arm: () => ((state.listening = true), 'armed'), off: () => void (state.listening = false), hit: () => null });
  const frame = { evaluateHandle: () => new Promise((resolve) => void setTimeout(resolve, afterMs, { evaluateHandle: async () => guard })) };
  return { frame, state };
}

/** A press of a fake element with `fake`'s ways. */
function fakePress(fake: Fake, over: Partial<Press> = {}) {
  const start = Date.now();
  const seen = { hovers: [] as number[], presses: [] as number[], ups: 0, sent: false, withheld: false };
  let handles = 0;
  const handle = () => {
    const number = (handles += 1);
    const guard: Partial<FakeGuard> = {
      where: () => (seen.hovers.length > 0 ? { x: 1, y: 1 } : null),
      arm: (anyway) => {
        const found = (fake.look ?? (() => 'armed'))();
        return anyway && found !== 'gone' ? 'armed' : found;
      },
      hit: fake.hit ?? (() => 'element'),
    };
    return {
      isEnabled: fake.enabled ?? (async () => Date.now() - start >= (fake.enabledAfterMs ?? 0)),
      hover: async ({ timeout }: { timeout: number }) => {
        if (number <= (fake.detached ?? 0)) throw new Error('elementHandle.hover: Element is not attached to the DOM');
        seen.hovers.push(timeout);
        await fake.hover?.(seen.hovers.length);
      },
      evaluateHandle: async () => guardHandle(guard),
      ownerFrame: async () => page.mainFrame(),
    };
  };
  const mouse = {
    down: async () => {
      seen.presses.push(handles);
      await fake.down?.();
    },
    up: async () => void (seen.ups += 1),
  };
  const alone = pageOfOneFrame(mouse);
  const page = { ...alone, frames: () => [...alone.frames(), ...(fake.frames ?? [])] };
  const press: Press = {
    page: page as unknown as Page,
    el: { elementHandle: async () => handle() } as unknown as Locator,
    ms: 2000,
    deadline: start + 2000,
    loadMs: 30_000,
    halted: () => null,
    sending: () => {
      const stop = over.halted?.();
      if (stop) throw stop;
      seen.sent = true;
    },
    withheld: () => void (seen.withheld = true),
    arrival: NO_ARRIVAL,
    ...over,
  };
  return { press, seen };
}

describe('the one press of a step', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('leaves the pointer only what the wait for an enabled element did not use', async () => {
    const { press, seen } = fakePress({ enabledAfterMs: 600 });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(600);
    await done;
    expect(seen.hovers).toEqual([1400]);
    expect(seen.presses).toEqual([1]);
  });

  it('gives the pointer half a second when the element became enabled late in the limit', async () => {
    const { press, seen } = fakePress({ enabledAfterMs: 1900 });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(1900);
    await done;
    expect(seen.hovers).toEqual([500]);
    expect(seen.presses).toEqual([1]);
  });

  it('presses an element that becomes enabled in the last moment of the limit', async () => {
    const { press, seen } = fakePress({ enabledAfterMs: 1999 });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(seen.presses).toEqual([1]);
  });

  it('waits for a cover to go without moving the pointer again', async () => {
    let looks = 0;
    const { press, seen } = fakePress({ look: () => ((looks += 1) < 4 ? COVERED : 'armed') });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(400);
    await done;
    expect(seen.hovers).toHaveLength(1);
    expect(seen.presses).toEqual([1]);
  });

  it('moves the pointer again when the element is not under it after half a second, and presses once', async () => {
    const { press, seen } = fakePress({ look: () => (seen.hovers.length < 2 ? COVERED : 'armed') });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(700);
    await done;
    expect(seen.hovers).toHaveLength(2);
    expect(seen.presses).toEqual([1]);
  });

  it('moves the pointer to an element that is drawn anew and then covered', async () => {
    let looks = 0;
    const { press, seen } = fakePress({ look: () => ((looks += 1) === 1 ? 'gone' : seen.hovers.length < 2 ? COVERED : 'armed') });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(seen.hovers).toHaveLength(2);
    expect(seen.presses).toEqual([2]);
  });

  it('gives a cover that every move brings back more time to go after the second move', async () => {
    let moved = 0;
    const { press, seen } = fakePress({ hover: async () => void (moved = Date.now()), look: () => (Date.now() - moved < 700 ? COVERED : 'armed') });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(2500);
    await done;
    expect(seen.hovers).toHaveLength(2);
    expect(seen.presses).toEqual([1]);
  });

  it('presses nothing on a covered element that the pointer had time to reach only once', async () => {
    const { press, seen } = fakePress({ enabledAfterMs: 1900, look: () => COVERED });
    const failed = expect(pressOnce(press)).rejects.toThrow('Timeout 2000ms exceeded: the element stayed covered by <div id="cover">, so it was not pressed');
    await vi.advanceTimersByTimeAsync(2700);
    await failed;
    expect(seen.presses).toEqual([]);
  });

  it('leaves it to the press when the look never finds the element and the pointer always reaches it', async () => {
    const { press, seen } = fakePress({ look: () => COVERED });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(2500);
    await done;
    expect(seen.presses).toEqual([1]);
    expect(seen.withheld).toBe(false);
  });

  it.each<[string, Fake, string]>([
    ['stays disabled', { enabledAfterMs: Number.POSITIVE_INFINITY }, 'stayed disabled'],
    ['is disabled by the pointer', { enabled: async () => false }, 'stayed disabled'],
    [
      'stays covered',
      { look: () => COVERED, hover: async (count) => (count === 1 ? undefined : Promise.reject(timeoutError('elementHandle.hover: Timeout\n  - <div id="cover"></div> intercepts pointer events'))) },
      'stayed covered by <div id="cover"></div>',
    ],
  ])('presses nothing on an element that %s, and says why', async (_what, fake, why) => {
    const { press, seen } = fakePress(fake);
    const failed = expect(pressOnce(press)).rejects.toThrow(`Timeout 2000ms exceeded: the element ${why}, so it was not pressed`);
    await vi.advanceTimersByTimeAsync(2700);
    await failed;
    expect(seen.presses).toEqual([]);
    expect(seen.sent).toBe(false);
  });

  it('presses nothing once the flow is stopped while the element is waited for', async () => {
    const stop = new Error('stop');
    let stopped = false;
    setTimeout(() => void (stopped = true), 300);
    const { press, seen } = fakePress({ look: () => (stopped ? 'armed' : COVERED) }, { halted: () => (stopped ? stop : null) });
    const failed = expect(pressOnce(press)).rejects.toBe(stop);
    await vi.advanceTimersByTimeAsync(500);
    await failed;
    expect(seen.presses).toEqual([]);
    expect(seen.sent).toBe(false);
  });

  it('ends the wait for a covered element when the flow is stopped, not at the limit', async () => {
    const stop = new Error('stop');
    let stopped = false;
    setTimeout(() => void (stopped = true), 300);
    const { press } = fakePress({ look: () => COVERED }, { halted: () => (stopped ? stop : null) });
    let outcome: unknown = 'still waiting';
    pressOnce(press).catch((e: unknown) => void (outcome = e));
    await vi.advanceTimersByTimeAsync(500);
    expect(outcome).toBe(stop);
  });

  // the pointer disables the element, and the first round of looks ends at 500 ms: the question asked at 300 ms is answered at `answerMs`
  const lateAnswer = (answerMs: number, freeMs: number) => {
    const start = Date.now();
    let asked = 0;
    return async (): Promise<boolean> => {
      const at = Date.now() - start;
      asked += 1;
      if (asked === 1) return true;
      if (at >= 300 && at < answerMs) await new Promise((resolve) => void setTimeout(resolve, answerMs - at));
      return Date.now() - start >= freeMs;
    };
  };

  it('goes on waiting when one answer comes after the end of a round of looks, and presses once', async () => {
    const { press, seen } = fakePress({ enabled: lateAnswer(800, 1000) });
    const done = pressOnce(press);
    done.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1500);
    await done;
    expect(seen.presses).toEqual([1]);
  });

  it('presses nothing when one answer comes after the limit and the element is still disabled', async () => {
    const { press, seen } = fakePress({ enabled: lateAnswer(2200, Number.POSITIVE_INFINITY) });
    const failed = expect(pressOnce(press)).rejects.toThrow('Timeout 2000ms exceeded: the element stayed disabled, so it was not pressed');
    await vi.advanceTimersByTimeAsync(2500);
    await failed;
    expect(seen.presses).toEqual([]);
  });

  it('ends on a stop that comes while an answer is late, not when the answer is there', async () => {
    const stop = new Error('stop');
    let stopped = false;
    setTimeout(() => void (stopped = true), 400);
    const { press, seen } = fakePress({ enabled: lateAnswer(1500, 1500) }, { halted: () => (stopped ? stop : null) });
    let outcome: unknown = 'still waiting';
    pressOnce(press).catch((e: unknown) => void (outcome = e));
    await vi.advanceTimersByTimeAsync(600);
    expect(outcome).toBe(stop);
    expect(seen.presses).toEqual([]);
  });

  it('presses the element the page drew in place of the one that was taken out', async () => {
    const { press, seen } = fakePress({ detached: 1 });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(seen.presses).toEqual([2]);
  });

  it.each<[string, Fake, string]>([
    ['is drawn anew every time it is looked at', { detached: Number.POSITIVE_INFINITY }, 'was gone'],
    ['is drawn anew each time it is about to be pressed', { look: () => 'gone' }, 'was gone'],
    ['is out of the page whenever it is asked about', { enabled: () => Promise.reject(new Error('elementHandle.isEnabled: Element is not attached to the DOM')) }, 'was gone'],
    ['never says whether it is enabled', { enabled: never }, 'stayed disabled'],
    ['never answers the last look', { look: never }, 'stayed hidden, covered or moving'],
  ])('gives up, within its limit, on an element that %s', async (_what, fake, why) => {
    const { press, seen } = fakePress(fake);
    let outcome = 'still waiting';
    pressOnce(press).then(
      () => void (outcome = 'pressed'),
      (e: Error) => void (outcome = e.message),
    );
    // the limit is 2000 ms, and half a second is all that may be added to it
    await vi.advanceTimersByTimeAsync(2700);
    expect(outcome).toBe(`Timeout 2000ms exceeded: the element ${why}, so it was not pressed`);
    expect(seen.presses).toEqual([]);
  });

  it.each<[string, unknown, string]>([
    ['something else', COVERED, 'the element was covered by <div id="cover"> at the moment of the press, so it was not pressed'],
    ['what holds the element', { other: '' }, 'the element was hidden, moved or gone at the moment of the press, so it was not pressed'],
    ['the element, disabled by then', 'disabled', 'the element was disabled at the moment of the press, so it was not pressed'],
  ])('fails, and says that nothing was pressed, when the press hit %s', async (_what, hit, why) => {
    const { press, seen } = fakePress({ hit: () => hit });
    const failed = expect(pressOnce(press)).rejects.toThrow(why);
    await vi.advanceTimersByTimeAsync(100);
    await failed;
    expect(seen.presses).toHaveLength(1);
    expect(seen.withheld).toBe(true);
  });

  it.each<[string, () => unknown]>([
    ['was left', () => Promise.reject(new Error('Execution context was destroyed'))],
    ['does not answer', never],
  ])('takes the press for made when the page %s before it says what was hit', async (_what, hit) => {
    const { press, seen } = fakePress({ hit });
    const done = expect(pressOnce(press)).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(1100);
    await done;
    expect(seen.presses).toHaveLength(1);
    expect(seen.withheld).toBe(false);
  });

  it.each<[string, unknown[]]>([
    ['the only frame of the page', []],
    ['every frame of the page', [otherFrame(0).frame]],
  ])('takes the press for made when %s is watched and nothing was heard: the page took it first', async (_what, frames) => {
    const { press, seen } = fakePress({ hit: () => null, frames });
    const done = expect(pressOnce(press)).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    await done;
    expect(seen).toMatchObject({ presses: [1], sent: true, withheld: false });
  });

  it('says that a frame may have the press when nothing was heard and one could not be watched, with the press on record', async () => {
    const { press, seen } = fakePress({ hit: () => null, frames: [{ evaluateHandle: never }] });
    const failed = expect(pressOnce(press)).rejects.toThrow('the press may have gone to a frame of the page that could not be watched');
    await vi.advanceTimersByTimeAsync(1500);
    await failed;
    expect(seen).toMatchObject({ presses: [1], sent: true, withheld: false });
  });

  it('waits for a frame that never answers once, not at every look', async () => {
    let looks = 0;
    const { press, seen } = fakePress({ look: () => ((looks += 1) < 5 ? COVERED : 'armed'), frames: [{ evaluateHandle: never }] });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen.presses).toEqual([1]);
    await vi.advanceTimersByTimeAsync(1000);
    await done;
  });

  it.each([
    ['in time', 200],
    ['too late', 700],
  ])('leaves no guard in a frame that answers %s, after a stop', async (_what, afterMs) => {
    const stop = new Error('stop');
    let stopped = false;
    setTimeout(() => void (stopped = true), 100);
    const { frame, state } = otherFrame(afterMs);
    const { press } = fakePress({ frames: [frame] }, { halted: () => (stopped ? stop : null) });
    const failed = expect(pressOnce(press)).rejects.toBe(stop);
    await vi.advanceTimersByTimeAsync(2000);
    await failed;
    expect(state.listening).toBe(false);
  });

  it('ends the wait for a page that is busy with the press when the flow is stopped, with the press on record', async () => {
    const stop = new Error('stop');
    let stopped = false;
    let release = (): void => undefined;
    const { press, seen } = fakePress({ down: () => new Promise<void>((resolve) => void (release = resolve)) }, { halted: () => (stopped ? stop : null) });
    const failed = expect(pressOnce(press)).rejects.toBe(stop);
    await vi.advanceTimersByTimeAsync(300);
    stopped = true;
    await vi.advanceTimersByTimeAsync(100);
    await failed;
    expect(seen.sent).toBe(true);
    expect(seen.withheld).toBe(false);
    // the button does not stay down for the next step
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.ups).toBe(1);
  });

  it('lets the button up with no wait for the page, whose timers could bring something under the pointer meanwhile', async () => {
    const { press, seen } = fakePress({ down: () => new Promise((resolve) => void setTimeout(resolve, 1000)) });
    const done = pressOnce(press);
    await vi.advanceTimersByTimeAsync(500);
    expect(seen).toMatchObject({ presses: [1], ups: 1 });
    await vi.advanceTimersByTimeAsync(600);
    await done;
  });

  it('fails, with the press on record, when the page does not take it within the time of a page load', async () => {
    const { press, seen } = fakePress({ down: never });
    const failed = expect(pressOnce(press)).rejects.toThrow('the page gave no answer in 30000ms');
    await vi.advanceTimersByTimeAsync(30_100);
    await failed;
    expect(seen).toMatchObject({ sent: true, withheld: false });
  });

  it('ends with the stop when the flow is stopped while the page that was asked for is waited for', async () => {
    const stop = new Error('stop');
    let stopped = false;
    const come = async (): Promise<boolean> => (stopped = true);
    const { press, seen } = fakePress({}, { halted: () => (stopped ? stop : null), arrival: { ...NO_ARRIVAL, come } });
    await expect(pressOnce(press)).rejects.toBe(stop);
    expect(seen).toMatchObject({ sent: true, withheld: false });
  });

  it('says whether the press left the page', async () => {
    const { press } = fakePress({}, { arrival: { ...NO_ARRIVAL, come: async () => true } });
    await expect(pressOnce(press)).resolves.toBe(true);
  });
});
