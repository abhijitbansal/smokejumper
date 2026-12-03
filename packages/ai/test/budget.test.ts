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

  describe('reservations (D93e)', () => {
    const budget = (maxUsd = 1) => new Budget({ maxUsd, deadline: Number.POSITIVE_INFINITY });

    it('reserve holds the estimate so a second estimate that no longer fits is refused without exhausting the budget', () => {
      const b = budget(1);
      const first = b.reserve(0.6);
      expect(first).not.toBeNull();
      expect(b.reservedUsd).toBeCloseTo(0.6, 12);
      expect(b.reserve(0.6)).toBeNull();
      expect(b.canSpend(0.6)).toBe(false);
      expect(b.exhausted).toBe(false);
      expect(b.canSpend(0.4)).toBe(true);
    });

    it('reserve accepts an estimate that exactly fills the remainder and refuses one cent more', () => {
      const b = budget(1);
      expect(b.reserve(0.75)).not.toBeNull();
      expect(b.reserve(0.25)).not.toBeNull();
      const c = budget(1);
      c.reserve(0.75);
      expect(c.reserve(0.26)).toBeNull();
    });

    it('settle replaces the held estimate with the actual cost', () => {
      const b = budget(1);
      b.reserve(0.6)!.settle(0.3);
      expect(b.spentUsd).toBeCloseTo(0.3, 12);
      expect(b.reservedUsd).toBe(0);
      expect(b.reserve(0.7)).not.toBeNull();
    });

    it('settle may exceed the estimate and the overspend counts as spent', () => {
      const b = budget(1);
      b.reserve(0.2)!.settle(0.9);
      expect(b.spentUsd).toBeCloseTo(0.9, 12);
      expect(b.reserve(0.2)).toBeNull();
      expect(b.exhausted).toBe('usd');
    });

    it('release frees the held estimate and spends nothing', () => {
      const b = budget(1);
      b.reserve(0.9)!.release();
      expect(b.spentUsd).toBe(0);
      expect(b.reservedUsd).toBe(0);
      expect(b.reserve(1)).not.toBeNull();
    });

    it('release after settle is a no-op, and settling twice throws', () => {
      const b = budget(1);
      const r = b.reserve(0.5)!;
      r.settle(0.2);
      r.release();
      expect(b.spentUsd).toBeCloseTo(0.2, 12);
      expect(b.reservedUsd).toBe(0);
      expect(() => r.settle(0.1)).toThrow(/already/);
      expect(b.spentUsd).toBeCloseTo(0.2, 12);
    });

    it('settle rejects a negative or non-finite amount and keeps the reservation open', () => {
      const b = budget(1);
      const r = b.reserve(0.5)!;
      expect(() => r.settle(-1)).toThrow(RangeError);
      expect(() => r.settle(Number.NaN)).toThrow(RangeError);
      expect(b.reservedUsd).toBeCloseTo(0.5, 12);
      r.release();
      expect(b.reservedUsd).toBe(0);
    });

    it('reserve refuses and marks time exhausted at the deadline', () => {
      let now = 0;
      const b = new Budget({ maxUsd: 1, deadline: 100, now: () => now });
      expect(b.reserve(0.1)).not.toBeNull();
      now = 100;
      expect(b.reserve(0.1)).toBeNull();
      expect(b.exhausted).toBe('time');
    });

    it('reserve marks usd exhausted when the estimate cannot fit even an empty budget', () => {
      const b = budget(1);
      expect(b.reserve(1.5)).toBeNull();
      expect(b.exhausted).toBe('usd');
    });

    it('rejects a negative or non-finite estimate', () => {
      expect(() => budget().reserve(-0.1)).toThrow(RangeError);
      expect(() => budget().reserve(Number.NaN)).toThrow(RangeError);
    });

    it('lets a free (local) model reserve on a zero budget', () => {
      expect(budget(0).reserve(0)).not.toBeNull();
    });
  });

  describe('error messages and release accounting', () => {
    it('names the offending value in each RangeError', () => {
      const b = new Budget({ maxUsd: 1, deadline: Number.POSITIVE_INFINITY });
      expect(() => b.reserve(-2)).toThrow('Budget.reserve needs a finite, non-negative estimate (got -2)');
      expect(() => b.charge(Number.NaN)).toThrow('Budget.charge needs a finite, non-negative amount (got NaN)');
      const r = b.reserve(0.5)!;
      expect(() => r.settle(-3)).toThrow('Reservation.settle needs a finite, non-negative amount (got -3)');
    });

    it('releasing two reservations frees exactly their own estimates, never below zero', () => {
      const b = new Budget({ maxUsd: 10, deadline: Number.POSITIVE_INFINITY });
      const a = b.reserve(3)!;
      const c = b.reserve(4)!;
      a.release();
      expect(b.reservedUsd).toBe(4);
      a.release();
      expect(b.reservedUsd).toBe(4);
      c.release();
      expect(b.reservedUsd).toBe(0);
    });

    it('a second release does not free anything that was reserved by another call', () => {
      const b = new Budget({ maxUsd: 10, deadline: Number.POSITIVE_INFINITY });
      const a = b.reserve(3)!;
      a.release();
      b.reserve(5);
      a.release();
      expect(b.reservedUsd).toBe(5);
    });
  });

  describe('overspend (R1)', () => {
    it('a settle that brings spent to the maximum makes the budget exhausted, so no new call starts', () => {
      const b = new Budget({ maxUsd: 1, deadline: Number.POSITIVE_INFINITY });
      b.reserve(0.5)!.settle(1);
      expect(b.exhausted).toBe('usd');
      expect(b.reserve(0)).toBeNull();
      expect(b.canSpend(0)).toBe(false);
    });
    it('a settle below the maximum leaves the budget open (positive control), and a free model on a zero budget stays usable', () => {
      const b = new Budget({ maxUsd: 1, deadline: Number.POSITIVE_INFINITY });
      b.reserve(0.5)!.settle(0.99);
      expect(b.exhausted).toBe(false);
      const free = new Budget({ maxUsd: 0, deadline: Number.POSITIVE_INFINITY });
      free.reserve(0)!.settle(0);
      expect(free.exhausted).toBe(false);
      expect(free.reserve(0)).not.toBeNull();
    });
  });
});
