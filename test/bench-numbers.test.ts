import { describe, expect, it } from 'vitest';
import { fixed, mean, median, signFlip } from '../bench/numbers';

describe('fixed', () => {
  it.each([
    [0.0625, 3, '0.062'], // an exact half goes to the even digit, as in the first scripts
    [0.1875, 3, '0.188'],
    [0.25, 1, '0.2'],
    [0.75, 1, '0.8'],
    [-0.25, 1, '-0.2'],
    [0.15, 1, '0.1'], // the stored value is a little under 0.15
    [0.35, 1, '0.3'],
    [2.675, 2, '2.67'],
    [72.04, 1, '72.0'],
    [0, 1, '0.0'],
    [-0.04, 1, '0.0'],
  ])('fixed(%d, %d) is %s', (value, digits, want) => expect(fixed(value, digits)).toBe(want));

  it('refuses a value that is no number', () => {
    expect(() => fixed(Number.NaN, 1)).toThrow('NaN is not a number to print');
  });
});

describe('mean and median', () => {
  it('mean of 1, 2 and 6 is 3, and the median is 2', () => {
    expect(mean([1, 2, 6])).toBe(3);
    expect(median([6, 1, 2])).toBe(2);
  });
  it('median of an even count is the middle of the two in the middle', () => expect(median([4, 1, 3, 10])).toBe(3.5));
  it('refuses an empty list', () => {
    expect(() => mean([])).toThrow('no value to take a mean of');
    expect(() => median([])).toThrow('no value to take a median of');
  });
});

describe('signFlip', () => {
  it.each([
    ['nine sites that all gain', [4, 6, 1, 3, 3, 2, 1, 4, 2], 2 / 512],
    ['one site', [5], 1],
    ['no difference anywhere', [0, 0, 0], 1],
    ['two of three, by hand: 6 of 8 signs give a mean as far from 0', [1, 1, -1], 1],
    ['three equal gains: only all plus and all minus', [1, 1, 1], 2 / 8],
    ['equal decimals do not lose a sign to rounding', [0.1, 0.2, 0.3], 2 / 8],
  ])('%s', (_, differences, want) => expect(signFlip(differences)).toBe(want));

  it('is the same for a loss as for a gain', () => {
    expect(signFlip([-2, -1, 3, -5])).toBe(signFlip([2, 1, -3, 5]));
  });
  it('refuses more sites than it can count out', () => {
    expect(() => signFlip(new Array(21).fill(1))).toThrow('21 sites are too many for the exact test (at most 20)');
  });
});
