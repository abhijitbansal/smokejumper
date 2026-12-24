// The stop on record for a flow is asked again right before an element is touched (B3, D354): reading the element takes a
// turn of the page, and a navigation the guard stops in that turn must end the flow with no click.
import type { OriginGuard } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { runActions, SafetyStopError, type ActionScope } from '../src/flow-actions';
import { guardHandle, pageOfOneFrame } from './helpers/fake-guard';

/** A page with one element; `onRead` runs while the element is read, as a navigation of the page could. */
function fakePage(onRead: () => void, onWait: () => void = () => undefined): { page: Page; clicks: string[] } {
  const clicks: string[] = [];
  // what the wait for the element and the press are asked of; the wait sends nothing
  const handle = {
    isEnabled: async () => true,
    hover: async () => onWait(),
    evaluateHandle: async () => guardHandle(),
  };
  const mouse = { down: async () => void clicks.push('click'), up: async () => undefined };
  const element = {
    filter: () => element,
    count: async () => 1,
    evaluate: async () => {
      onRead();
      return ['button||Save||', false];
    },
    evaluateHandle: async () => ({ asElement: () => null }),
    elementHandle: async () => handle,
  };
  return { page: { ...pageOfOneFrame(mouse), context: () => ({}), locator: () => element, keyboard: { press: async () => undefined } } as unknown as Page, clicks };
}

function scopeOf(page: Page, halted: () => SafetyStopError | null): ActionScope {
  const guard = { takeBlocked: () => null, foreignOrigin: () => null } as unknown as OriginGuard;
  return { page, base: new URL('http://127.0.0.1/'), guard, halted, timeouts: { resolveMs: 1000, actionMs: 1000, idleMs: 0, settleMs: 0 } };
}

const CLICK = [{ kind: 'click' as const, target: { css: '#save' } }];
const PRESSING = [CLICK[0]!, { kind: 'press' as const, key: 'Enter' }] as const;

describe('a step is on record as having pressed something', () => {
  it.each([
    ['a click', PRESSING[0]],
    ['a key pressed on no element', PRESSING[1]],
  ])('after %s', async (_what, action) => {
    const scope = scopeOf(fakePage(() => undefined).page, () => null);
    await runActions(scope, [action]);
    expect(scope.sent).toBe('clicked');
  });

  it('not when the click fails before anything is sent', async () => {
    const { page } = fakePage(
      () => undefined,
      () => {
        throw new Error('not visible');
      },
    );
    const scope = scopeOf(page, () => null);
    await expect(runActions(scope, CLICK)).rejects.toThrow('not visible');
    expect(scope.sent).toBeUndefined();
  });
});

describe('a stop that comes while the element is read', () => {
  it('ends the flow before the element is clicked', async () => {
    let stop: SafetyStopError | null = null;
    const { page, clicks } = fakePage(() => {
      stop = new SafetyStopError('/logout');
    });
    await expect(runActions(scopeOf(page, () => stop), CLICK)).rejects.toBeInstanceOf(SafetyStopError);
    expect(clicks).toEqual([]);
  });

  it('ends the flow without a click when the stop comes while the click waits for the element', async () => {
    let stop: SafetyStopError | null = null;
    const { page, clicks } = fakePage(
      () => undefined,
      () => {
        stop = new SafetyStopError('/logout');
      },
    );
    await expect(runActions(scopeOf(page, () => stop), CLICK)).rejects.toBeInstanceOf(SafetyStopError);
    expect(clicks).toEqual([]);
  });

  it('clicks while nothing is on record', async () => {
    const { page, clicks } = fakePage(() => undefined);
    await runActions(scopeOf(page, () => null), CLICK);
    expect(clicks).toEqual(['click']);
  });
});
