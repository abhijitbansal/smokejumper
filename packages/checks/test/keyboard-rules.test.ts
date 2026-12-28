import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { trapOf } from '../src/keyboard-rules';

/** `0` is a press after which nothing of the page had focus. */
const round = (ids: number[], times: number): number[] => Array.from({ length: times }, () => ids).flat();

describe('trapOf', () => {
  it('names the elements Tab keeps coming back to', () => {
    expect(trapOf([1, 2, 3, 4, 3, 4, 3, 4])).toEqual([3, 4]);
    expect(trapOf([1, 2, ...round([3, 4, 5], 3)])).toEqual([3, 4, 5]);
  });

  it('names one element only after ten presses on it, as a date field takes several', () => {
    expect(trapOf([1, ...round([5], 9)])).toBeNull();
    expect(trapOf([1, ...round([5], 10)])).toEqual([5]);
  });

  it('does not take a field with several parts, and the element before it, for a group', () => {
    expect(trapOf([1, 2, 2, 2, 2, 2, 2])).toBeNull();
  });

  it('says nothing of a page whose round ends outside the page', () => {
    expect(trapOf(round([1, 2, 3, 0], 4))).toBeNull();
  });

  it('says nothing before a group has come round often enough', () => {
    expect(trapOf([1, 2, 3, 4, 3, 4])).toBeNull();
  });

  it('says nothing of a group of more than eight', () => {
    expect(trapOf(round([1, 2, 3, 4, 5, 6, 7, 8, 9], 3))).toBeNull();
  });

  const group = fc.uniqueArray(fc.integer({ min: 1, max: 50 }), { minLength: 2, maxLength: 8 });

  test.prop([fc.array(fc.integer({ min: 0, max: 60 }), { maxLength: 20 }), group])('finds a group of two to eight that Tab goes round, after anything', (before, ids) => {
    expect(trapOf([...before, ...round(ids, 4)])).toEqual([...ids].sort((a, b) => a - b));
  });

  test.prop([group, fc.nat(30)])('says nothing while focus leaves the page in every round, wherever the walk stops', (ids, cut) => {
    const walk = round([...ids, 0], 6);

    expect(trapOf(walk.slice(0, walk.length - cut))).toBeNull();
  });
});
