// The wait for the page that a press asks for, against a fake page and a fake clock.
import { EventEmitter } from 'node:events';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchArrival } from '../src/flow-arrival';

const LOAD_MS = 30_000;

/** A page that says what a browser says of a navigation; `stops` counts the loads that were given up. */
function fakePage() {
  const heard = new EventEmitter();
  const main = {};
  const child = {};
  const state = { stops: 0 };
  const session = { send: async (method: string) => void (state.stops += method === 'Page.stopLoading' ? 1 : 0), detach: async () => undefined };
  const page = {
    on: (event: string, listener: () => void) => void heard.on(event, listener),
    off: (event: string, listener: () => void) => void heard.off(event, listener),
    mainFrame: () => main,
    isClosed: () => false,
    context: () => ({ newCDPSession: async () => session }),
  };
  const ask = (frame: object = main) => {
    const request = { isNavigationRequest: () => true, frame: () => frame };
    heard.emit('request', request);
    return {
      answer: (status = 200) => void heard.emit('response', { request: () => request, status: () => status }),
      fail: () => void heard.emit('requestfailed', request),
    };
  };
  return { page: page as unknown as Page, heard, state, ask, child, shown: () => void heard.emit('framenavigated', main), loaded: () => void heard.emit('load') };
}

describe('the page that a press asks for', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function waiting(halted: () => Error | null = () => null) {
    const fake = fakePage();
    const arrival = watchArrival(fake.page, LOAD_MS, halted);
    let outcome: boolean | 'waiting' = 'waiting';
    const come = (graceMs = 100): void => {
      outcome = 'waiting';
      arrival.come(graceMs).then((came) => void (outcome = came), () => undefined);
    };
    return { ...fake, arrival, come, outcome: () => outcome, pass: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
  }

  it('is waited for no longer than the grace when the press asks for none', async () => {
    const { come, pass, outcome } = waiting();
    come();
    await pass(49);
    expect(outcome()).toBe('waiting');
    await pass(100);
    expect(outcome()).toBe(false);
  });

  it('is waited for until it is loaded, not only shown', async () => {
    const { ask, shown, loaded, come, pass, outcome } = waiting();
    const request = ask();
    come();
    await pass(20_000);
    request.answer();
    shown();
    await pass(5000);
    expect(outcome()).toBe('waiting');
    loaded();
    await pass(50);
    expect(outcome()).toBe(true);
  });

  it('is waited for when a script asks for it after the press was over', async () => {
    const { ask, shown, loaded, come, pass, outcome } = waiting();
    come();
    await pass(200);
    expect(outcome()).toBe(false);
    const request = ask();
    come(0);
    await pass(3000);
    expect(outcome()).toBe('waiting');
    request.answer();
    shown();
    loaded();
    await pass(50);
    expect(outcome()).toBe(true);
  });

  it('is the last of them when the page that came goes on to another', async () => {
    const { ask, shown, loaded, come, pass, outcome } = waiting();
    const first = ask();
    come();
    first.answer();
    shown();
    const second = ask();
    loaded();
    await pass(1000);
    expect(outcome()).toBe('waiting');
    second.answer();
    shown();
    loaded();
    await pass(50);
    expect(outcome()).toBe(true);
  });

  it.each<[string, (request: { answer: (status?: number) => void; fail: () => void }) => void]>([
    ['is a download or was stopped', (request) => request.fail()],
    ['is answered with no content', (request) => request.answer(204)],
  ])('is waited for no longer when it %s', async (_what, end) => {
    const { ask, come, pass, outcome, state } = waiting();
    const request = ask();
    come();
    await pass(2000);
    end(request);
    await pass(50);
    expect(outcome()).toBe(false);
    expect(state.stops).toBe(0);
  });

  it('is not taken for there by a new place in the old page', async () => {
    const { ask, shown, come, pass, outcome, state } = waiting();
    ask();
    come();
    shown();
    await pass(1000);
    expect(outcome()).toBe('waiting');
    await pass(LOAD_MS);
    expect(outcome()).toBe(false);
    expect(state.stops).toBe(1);
  });

  it('is said to have come once, not again for the next press', async () => {
    const { ask, shown, loaded, come, pass, outcome } = waiting();
    ask().answer();
    shown();
    loaded();
    come();
    await pass(50);
    expect(outcome()).toBe(true);
    come();
    await pass(200);
    expect(outcome()).toBe(false);
  });

  it('is there once it is loaded, when it began a download before that', async () => {
    const { ask, shown, loaded, come, pass, outcome } = waiting();
    ask().answer();
    shown();
    come();
    const download = ask();
    loaded();
    download.fail();
    await pass(50);
    expect(outcome()).toBe(true);
  });

  it('is none when only a frame of the page is sent elsewhere', async () => {
    const { ask, child, come, pass, outcome } = waiting();
    ask(child);
    come();
    await pass(150);
    expect(outcome()).toBe(false);
  });

  it('is given up after the time of a page load, and not waited for again', async () => {
    const { ask, come, pass, outcome, state } = waiting();
    ask();
    come();
    await pass(LOAD_MS - 100);
    expect(outcome()).toBe('waiting');
    await pass(200);
    expect(outcome()).toBe(false);
    expect(state.stops).toBe(1);
    come(0);
    await pass(0);
    expect(outcome()).toBe(false);
  });

  it('is left as it is when it was shown and never says that it is loaded', async () => {
    const { ask, shown, come, pass, outcome, state } = waiting();
    const request = ask();
    come();
    request.answer();
    shown();
    await pass(LOAD_MS + 100);
    expect(outcome()).toBe(true);
    expect(state.stops).toBe(0);
  });

  it('is not waited for once the flow is stopped', async () => {
    let stopped = false;
    const { ask, come, pass, outcome, state } = waiting(() => (stopped ? new Error('stop') : null));
    ask();
    come();
    await pass(1000);
    stopped = true;
    await pass(50);
    expect(outcome()).toBe(false);
    expect(state.stops).toBe(0);
  });

  it('is not listened for after the watch is closed', () => {
    const { arrival, heard } = waiting();
    arrival.close();
    expect(heard.eventNames()).toEqual([]);
  });
});
