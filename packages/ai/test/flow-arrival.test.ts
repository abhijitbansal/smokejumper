// The wait for the page that a press asks for, against a fake page and a fake clock.
import { EventEmitter } from 'node:events';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settle, type ActionScope } from '../src/flow-actions';
import { watchArrival } from '../src/flow-arrival';

const LOAD_MS = 30_000;

/** A page that says what a browser says of a navigation; `stops` counts the loads that were given up. */
function fakePage() {
  const heard = new EventEmitter();
  const main = {};
  const child = {};
  const state: { stops: number; fault?: Error } = { stops: 0 };
  const send = async (method: string): Promise<void> => {
    state.stops += method === 'Page.stopLoading' ? 1 : 0;
    if (state.fault) throw state.fault;
  };
  const session = { send, detach: async () => undefined };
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
  return { page: page as unknown as Page, heard, state, ask, child, shown: () => void heard.emit('framenavigated', main), ready: () => void heard.emit('domcontentloaded'), loaded: () => void heard.emit('load') };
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

  it('has five more seconds for the rest once its document is there', async () => {
    const { ask, shown, ready, come, pass, outcome, state } = waiting();
    ask().answer();
    shown();
    come();
    // the document itself may take as long as a page load
    await pass(20_000);
    ready();
    await pass(4900);
    expect(outcome()).toBe('waiting');
    await pass(200);
    expect(outcome()).toBe(true);
    expect(state.stops).toBe(0);
  });

  it('has the time of a page load for its document again when the page before it was there already', async () => {
    const { ask, shown, ready, come, pass, outcome } = waiting();
    ask().answer();
    shown();
    ready();
    come();
    ask().answer();
    shown();
    await pass(8000);
    expect(outcome()).toBe('waiting');
    ready();
    await pass(5100);
    expect(outcome()).toBe(true);
  });

  it('is left as it is when its document never ends', async () => {
    const { ask, shown, come, pass, outcome, state } = waiting();
    ask().answer();
    shown();
    come();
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

  it('is given up without a fault when the tab goes to another document in that moment', async () => {
    const { arrival, ask, pass, state } = waiting();
    state.fault = new Error('cdpSession.send: Protocol error (Page.stopLoading): Not attached to an active page');
    ask();
    const came = expect(arrival.come(0)).resolves.toBe(false);
    await pass(LOAD_MS + 100);
    await came;
    expect(state.stops).toBe(1);
  });

  it('says so when it cannot be given up for another reason', async () => {
    const { arrival, ask, pass, state } = waiting();
    state.fault = new Error('the browser is gone');
    ask();
    const came = expect(arrival.come(0)).rejects.toBe(state.fault);
    await pass(LOAD_MS + 100);
    await came;
  });

  /** A step that settles on a page whose network is quiet after 400 ms; `come` is asked after each round. */
  function settling(come: (round: number, limitMs: number) => Promise<boolean>) {
    const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    let rounds = 0;
    const scope = {
      page: { waitForLoadState: (_state: string, { timeout }: { timeout: number }) => ((rounds += 1), wait(Math.min(timeout, 400))), waitForTimeout: wait },
      timeouts: { idleMs: 2000, settleMs: 300, loadMs: LOAD_MS },
      arrival: { come: (_graceMs: number, limitMs = LOAD_MS) => come(rounds, limitMs), close: () => undefined },
    } as unknown as ActionScope;
    let ended = false;
    void settle(scope).then(() => void (ended = true));
    return { rounds: () => rounds, ended: () => ended };
  }

  it.each<[string, number, (round: number) => Promise<boolean>]>([
    ['no page came', 1, async () => false],
    ['a page came during the first round', 2, async (round) => round === 1],
    ['a page comes during every round', 2, async () => true],
  ])('lets a step settle when %s, in %i rounds', async (_what, count, come) => {
    const { rounds, ended } = settling(come);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(ended()).toBe(true);
    expect(rounds()).toBe(count);
  });

  it('lets a step settle within the time of a page load, however long a page is waited for', async () => {
    const { ended } = settling((_round, limitMs) => new Promise((resolve) => void setTimeout(resolve, limitMs, true)));
    await vi.advanceTimersByTimeAsync(LOAD_MS + 100);
    expect(ended()).toBe(true);
  });

  it('is waited for no longer than the caller has time', async () => {
    const { arrival, ask, pass } = waiting();
    ask();
    let came: boolean | 'waiting' = 'waiting';
    void arrival.come(0, 2000).then((answer) => void (came = answer));
    await pass(2100);
    expect(came).toBe(false);
  });

  it('is not listened for after the watch is closed', () => {
    const { arrival, heard } = waiting();
    arrival.close();
    expect(heard.eventNames()).toEqual([]);
  });
});
