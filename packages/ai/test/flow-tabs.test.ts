import type { OriginGuard } from '@smokejumper/core';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { watchTabs } from '../src/flow-tabs';

/** A context that says what was waited for; nothing it is waited for ever comes. `stopped` is what the guard stopped. */
function quietContext(stopped: string | null = null) {
  const waited: Array<[string, number | undefined]> = [];
  const listeners = new Map<string, (value: unknown) => void>();
  const context = {
    on: (event: string, listener: (value: unknown) => void) => void listeners.set(event, listener),
    off: () => undefined,
    pages: () => [],
    waitForEvent: (event: string, options: { timeout?: number }) => {
      waited.push([event, options.timeout]);
      return Promise.reject(new Error('timeout'));
    },
  };
  const first = { context: () => context, isClosed: () => false } as unknown as Page;
  let blocked: string[] = [];
  const takeBlockedNewTabs = () => {
    const taken = blocked;
    blocked = [];
    return taken;
  };
  // as the real guard does, it knows the origin of a tab it stopped by the tab's page
  const guard = { takeBlockedNewTabs, foreignOrigin: (page: Page) => (page === (stoppedTab as unknown as Page) ? stopped : null) } as unknown as OriginGuard;
  /** The guard stops the tab's first request, as it does before the request leaves. */
  const stop = (origin: string | null = stopped) => {
    if (origin !== null) blocked.push(origin);
  };
  const emit = (event: string, value: unknown) => listeners.get(event)?.(value);
  /** A clock that moves only when a test moves it. */
  let time = 0;
  const pass = (ms: number) => {
    time += ms;
  };
  return { tabs: watchTabs(first, guard, 5000, () => time), first, waited, emit, stop, pass };
}

/** The first request of a new tab: a navigation with no frame yet. */
const request = (url: string) => ({
  isNavigationRequest: () => true,
  url: () => url,
  method: () => 'GET',
  frame: () => {
    throw new Error('no frame yet');
  },
});
const tabRequest = request('http://127.0.0.1/help');
const openedTab = { isClosed: () => false, url: () => 'http://127.0.0.1/help', waitForLoadState: async () => undefined, close: async () => undefined };
/** The page of a tab whose request the guard stopped. */
const stoppedTab = { ...openedTab, url: () => 'chrome-error://chromewebdata/', waitForURL: async () => undefined };

describe('the wait for a tab', () => {
  it.each(['none', 'can-open'] as const)('is none when nothing was heard of a tab and the last action was "%s"', async (effect) => {
    const { tabs, first, waited } = quietContext();
    tabs.mark();
    tabs.acted(effect);
    expect(await tabs.follow(first)).toBe(first);
    expect(waited).toEqual([]);
  });

  it('is at most 2 seconds after a click on a link that opens a new tab, and only once', async () => {
    const { tabs, first, waited } = quietContext();
    tabs.mark();
    tabs.acted('opens');
    await tabs.follow(first);
    await tabs.follow(first);
    expect(waited).toEqual([
      ['request', 2000],
      ['page', 2000],
    ]);
  });

  it('for a tab that was asked for and never came, as a download does, is not made a second time', async () => {
    const { tabs, first, waited, emit } = quietContext();
    tabs.mark();
    tabs.acted('can-open');
    emit('request', tabRequest);
    expect(tabs.late()).toBe(true);
    await tabs.follow(first);
    expect(tabs.late()).toBe(false);
    await tabs.follow(first);
    expect(waited).toEqual([['page', 5000]]);
  });
});

describe('a tab that is heard of after a step', () => {
  it('is late, and stays late over the next step, when the last action was a click or a press', () => {
    const { tabs, emit } = quietContext();
    tabs.mark();
    tabs.acted('can-open');
    emit('page', openedTab);
    tabs.mark();
    expect(tabs.late()).toBe(true);
  });

  it('is late when its request was stopped and its page had already come, with no web address', async () => {
    const { tabs, first, emit, stop } = quietContext('http://other.test');
    tabs.mark();
    tabs.acted('can-open');
    emit('request', request('http://other.test/x'));
    stop();
    emit('page', stoppedTab);
    expect(tabs.late()).toBe(true);
    expect(await tabs.follow(first)).toBe(first);
    expect(tabs.elsewhere()).toEqual(['other.test']);
  });

  it('is not late when the last action opens no tab', () => {
    const { tabs, emit } = quietContext();
    tabs.mark();
    tabs.acted('can-open');
    tabs.acted('none');
    emit('page', openedTab);
    expect(tabs.late()).toBe(false);
  });
});

describe('how long after an action a tab counts as its own', () => {
  /** A context after one click, `ms` ago. */
  function clickedAgo(ms: number, stopped: string | null = null) {
    const quiet = quietContext(stopped);
    quiet.tabs.mark();
    const ended = quiet.tabs.acting();
    quiet.tabs.acted('can-open');
    ended();
    quiet.pass(ms);
    return quiet;
  }

  it('is followed when heard 5 seconds after the action ended', async () => {
    const { tabs, first, emit } = clickedAgo(5000);
    emit('request', tabRequest);
    emit('page', openedTab);
    expect(await tabs.follow(first)).toBe(openedTab);
    expect(tabs.openedLater()).toBe(false);
  });

  it.each([
    ['its request and its page', ['request', 'page']],
    ['its page only, as a blank one', ['page']],
  ])('is not followed when %s are heard later than that, and is told of as such', async (_what, events) => {
    const { tabs, first, emit } = clickedAgo(5001);
    for (const event of events) emit(event, event === 'request' ? tabRequest : openedTab);
    expect(tabs.late()).toBe(false);
    expect(await tabs.follow(first)).toBe(first);
    expect(tabs.openedLater()).toBe(true);
  });

  it('counts a tab whose request was heard in time, although its page comes later', async () => {
    const { tabs, first, emit, pass } = clickedAgo(1000);
    emit('request', tabRequest);
    await tabs.follow(first); // the wait for its page runs out
    pass(20_000);
    emit('page', openedTab);
    expect(await tabs.follow(first)).toBe(openedTab);
    expect(tabs.openedLater()).toBe(false);
  });

  it('names the tab of the click, although a later one was stopped before the flow looked', async () => {
    const { tabs, first, emit, pass, stop } = clickedAgo(0, 'http://partner.test');
    emit('request', request('http://partner.test/x'));
    stop();
    emit('page', stoppedTab);
    pass(5001);
    emit('request', request('http://ads.test/y'));
    stop('http://ads.test');
    emit('page', stoppedTab);
    expect(await tabs.follow(first)).toBe(first);
    expect(tabs.elsewhere()).toEqual(['partner.test']);
  });

  it.each([
    ['gave no page, as a download does', ['request']],
    ['was heard after its page', ['page', 'request']],
  ])('gives a tab of much later no claim from a request that %s', async (_what, events) => {
    const { tabs, first, emit, pass } = clickedAgo(1000);
    for (const event of events) emit(event, event === 'request' ? tabRequest : openedTab);
    const current = await tabs.follow(first);
    pass(60_000);
    emit('page', { ...openedTab });
    expect(await tabs.follow(current)).toBe(current);
    expect(tabs.openedLater()).toBe(true);
  });

  it.each([
    ['on the app', tabRequest, null, ['request', 'page']],
    ['on another origin', request('http://other.test/x'), 'http://other.test', ['request', 'page']],
    ['on the app, page first', tabRequest, null, ['page', 'request']],
    ['on another origin, page first', request('http://other.test/x'), 'http://other.test', ['page', 'request']],
  ])('gives a tab asked for too late, %s, no place of an older one that never came', async (_what, asked, stopped, events) => {
    const { tabs, first, emit, pass, stop } = clickedAgo(1000, stopped);
    emit('request', tabRequest); // a download: no page comes of it
    await tabs.follow(first);
    pass(9000);
    stop();
    for (const event of events) emit(event, event === 'request' ? asked : stopped === null ? openedTab : stoppedTab);
    expect(await tabs.follow(first)).toBe(first);
    expect(tabs.openedLater()).toBe(true);
  });

  it('counts from the end of the action, not from its start', async () => {
    const { tabs, first, emit, pass } = quietContext();
    tabs.mark();
    const ended = tabs.acting();
    pass(4900);
    tabs.acted('can-open');
    ended();
    pass(4900);
    emit('page', openedTab);
    expect(await tabs.follow(first)).toBe(openedTab);
  });

  it('counts a tab heard while the next action runs', async () => {
    const { tabs, first, emit, pass } = clickedAgo(30_000);
    tabs.mark();
    const ended = tabs.acting();
    pass(40);
    emit('page', openedTab);
    tabs.acted('can-open');
    ended();
    expect(await tabs.follow(first)).toBe(openedTab);
  });

  it('counts a tab heard while an action still runs, however long that takes', async () => {
    const { tabs, first, emit, pass } = quietContext();
    tabs.mark();
    const ended = tabs.acting();
    pass(6000);
    emit('request', tabRequest);
    emit('page', openedTab);
    tabs.acted('can-open');
    ended();
    expect(await tabs.follow(first)).toBe(openedTab);
    expect(tabs.openedLater()).toBe(false);
  });

  it('names such a tab when it is for another origin', async () => {
    const { tabs, first, emit, pass, stop } = quietContext('http://other.test');
    tabs.mark();
    const ended = tabs.acting();
    pass(6000);
    emit('request', request('http://other.test/x'));
    stop();
    emit('page', stoppedTab);
    tabs.acted('can-open');
    ended();
    expect(await tabs.follow(first)).toBe(first);
    expect(tabs.elsewhere()).toEqual(['other.test']);
  });

  it('fails the step when what the tab was to send there was stopped', async () => {
    const { tabs, first, emit, stop } = clickedAgo(0, 'http://other.test');
    emit('request', { ...request('http://other.test/x'), method: () => 'POST' });
    stop();
    emit('page', stoppedTab);
    await expect(tabs.follow(first)).rejects.toThrow('the link opened a new tab on other.test, and the form it sends there was stopped');
  });

  it('names no later tab on another origin, which the guard stopped all the same', async () => {
    const { tabs, first, emit, stop } = clickedAgo(5001, 'http://other.test');
    emit('request', request('http://other.test/x'));
    stop();
    emit('page', stoppedTab);
    expect(await tabs.follow(first)).toBe(first);
    expect(tabs.openedLater()).toBe(true);
    expect(tabs.elsewhere()).toEqual([]);
  });
});

describe('what was to be sent to another origin', () => {
  const OTHER = 'http://other.test';
  const inFrame = (first: Page) => ({ ...request(`${OTHER}/pay`), method: () => 'POST', frame: () => ({ parentFrame: () => ({}), page: () => first }) });
  const tabPost = { ...request(`${OTHER}/x`), method: () => 'POST' };

  /** After what `earlier` emits, a step that clicks a plain link to the other origin in a new tab, which the guard stops. */
  async function plainLinkAfter(earlier: (quiet: ReturnType<typeof quietContext>) => void) {
    const quiet = quietContext(OTHER);
    earlier(quiet);
    quiet.tabs.mark();
    const ended = quiet.tabs.acting();
    quiet.tabs.acted('can-open');
    ended();
    quiet.emit('request', request(`${OTHER}/x`));
    quiet.stop();
    quiet.emit('page', stoppedTab);
    const current = await quiet.tabs.follow(quiet.first);
    return { current, first: quiet.first, elsewhere: quiet.tabs.elsewhere() };
  }

  it('is not the form that a frame of the page sent: a later plain link to that origin passes', async () => {
    const { current, first, elsewhere } = await plainLinkAfter(({ emit, first }) => emit('request', inFrame(first)));
    expect([current === first, elsewhere]).toEqual([true, ['other.test']]);
  });

  it('is forgotten with the step that sent it', async () => {
    const { current, first, elsewhere } = await plainLinkAfter(({ emit }) => emit('request', tabPost));
    expect([current === first, elsewhere]).toEqual([true, ['other.test']]);
  });

  it('is kept for a late tab of the last click that is heard before the next step: that step still fails', async () => {
    const { tabs, first, emit, stop } = quietContext(OTHER);
    tabs.mark();
    const ended = tabs.acting();
    tabs.acted('can-open');
    ended();
    emit('request', tabPost);
    stop();
    emit('page', stoppedTab);
    tabs.mark();
    await expect(tabs.follow(first)).rejects.toThrow('the link opened a new tab on other.test, and the form it sends there was stopped');
  });

  it('is not the error of a tab of an earlier step either', async () => {
    const answered = { status: () => 404, request: () => request(`${OTHER}/gone`) };
    const { current, first, elsewhere } = await plainLinkAfter(({ emit }) => emit('response', answered));
    expect([current === first, elsewhere]).toEqual([true, ['other.test']]);
  });
});
