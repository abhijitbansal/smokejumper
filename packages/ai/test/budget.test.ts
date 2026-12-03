import { describe, expect, it } from 'vitest';
import { Budget } from '../src/index';

describe('Budget', () => {
  it('allows spending up to maxUsd and refuses an estimate that would exceed it', () => {
    const budget = new Budget({ maxUsd: 1, deadline: Number.POSITIVE_INFINITY });
    expect(budget.exhausted).toBe(false);
    expect(budget.canSpend(0.5)).toBe(true);
    budget.charge(0.5);
    expect(budget.spentUsd).toBe(0.5);
    expect(budget.canSpend(0.5)).toBe(true); // exactly at the limit is allowed
    expect(budget.exhausted).toBe(false);
    expect(budget.canSpend(0.75)).toBe(false);
    expect(budget.exhausted).toBe('usd');
  });

  it('stays exhausted once refused, even for a smaller estimate', () => {
    const budget = new Budget({ maxUsd: 1, deadline: Number.POSITIVE_INFINITY });
    expect(budget.canSpend(2)).toBe(false);
    expect(budget.canSpend(0.01)).toBe(false);
    expect(budget.canSpend(0)).toBe(false);
    expect(budget.exhausted).toBe('usd');
  });

  it('accumulates charges', () => {
    const budget = new Budget({ maxUsd: 10, deadline: Number.POSITIVE_INFINITY });
    budget.charge(0.25);
    budget.charge(0.5);
    budget.charge(0);
    expect(budget.spentUsd).toBe(0.75);
  });

  it('flips to time at the deadline (injected clock)', () => {
    let now = 1_000;
    const budget = new Budget({ maxUsd: 1, deadline: 2_000, now: () => now });
    expect(budget.canSpend(0.1)).toBe(true);
    now = 1_999;
    expect(budget.canSpend(0.1)).toBe(true);
    now = 2_000;
    expect(budget.canSpend(0.1)).toBe(false);
    expect(budget.exhausted).toBe('time');
    now = 1_000; // a clock going back does not revive it
    expect(budget.canSpend(0.1)).toBe(false);
    expect(budget.exhausted).toBe('time');
  });

  it('reports time when the deadline has passed even if the estimate is also too big', () => {
    const budget = new Budget({ maxUsd: 1, deadline: 5, now: () => 10 });
    expect(budget.canSpend(5)).toBe(false);
    expect(budget.exhausted).toBe('time');
  });

  it('uses Date.now by default', () => {
    expect(new Budget({ maxUsd: 1, deadline: Date.now() + 60_000 }).canSpend(0.1)).toBe(true);
    const late = new Budget({ maxUsd: 1, deadline: Date.now() - 1 });
    expect(late.canSpend(0.1)).toBe(false);
    expect(late.exhausted).toBe('time');
  });

  it('lets a free (local) model run on a zero budget', () => {
    const budget = new Budget({ maxUsd: 0, deadline: Number.POSITIVE_INFINITY });
    expect(budget.canSpend(0)).toBe(true);
    expect(budget.canSpend(0.000001)).toBe(false);
    expect(budget.exhausted).toBe('usd');
  });

  it('rejects a negative or non-finite charge', () => {
    const budget = new Budget({ maxUsd: 1, deadline: Number.POSITIVE_INFINITY });
    expect(() => budget.charge(-0.1)).toThrow(RangeError);
    expect(() => budget.charge(Number.NaN)).toThrow(RangeError);
    expect(() => budget.charge(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(budget.spentUsd).toBe(0);
  });
});
