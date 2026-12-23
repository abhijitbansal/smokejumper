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
  let blocked: string | null = null;
  const takeBlockedNewTab = () => {
    const taken = blocked;
    blocked = null;
    return taken;
  };
  const guard = { takeBlockedNewTab, foreignOrigin: () => null } as unknown as OriginGuard;
  /** The guard stops the tab's first request, as it does before the request leaves. */
  const stop = () => {
    blocked = stopped;
  };
  const emit = (event: string, value: unknown) => listeners.get(event)?.(value);
  return { tabs: watchTabs(first, guard, 5000), first, waited, emit, stop };
}

/** The first request of a new tab: a navigation with no frame yet. */
const tabRequest = {
  isNavigationRequest: () => true,
  frame: () => {
    throw new Error('no frame yet');
  },
};
const openedTab = { isClosed: () => false, url: () => 'http://127.0.0.1/help' };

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
    emit('request', tabRequest);
    stop();
    emit('page', { ...openedTab, url: () => 'chrome-error://chromewebdata/', waitForURL: async () => undefined, waitForLoadState: async () => undefined });
    expect(tabs.late()).toBe(true);
    await expect(tabs.follow(first)).rejects.toThrow('the link opened a new tab on other.test');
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
