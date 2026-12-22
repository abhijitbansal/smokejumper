import { describe, expect, it } from 'vitest';
import { textPatternProblem } from '../src/patterns';
import { matchTexts, REGEX_LIMIT_MS } from '../src/regex-limit';

describe('textPatternProblem', () => {
  it('refuses an expression that is slow on the empty text, the one probe it runs itself', () => {
    // each of the 28 empty iterations can match in two ways and the empty text has no word boundary, so no match takes 2^28 tries
    expect(textPatternProblem('/(?:a?|b?){28}\\b/')).toBe(
      'took too long on a short text (more than a quarter of a second); write it so that it does not backtrack, for example without a repeated group inside a repeated group',
    );
  });

  it('control: says nothing about an ordinary expression, with flags that keep a position', () => {
    expect([textPatternProblem('/boom$/gy'), textPatternProblem('/a|/')]).toEqual([null, expect.stringContaining('blanket suppressions are not allowed')]);
  });
});

// Every test uses its own pattern: a pattern that runs over the limit is switched off for the rest of the process.
describe('matchTexts', () => {
  it('answers for each text, for a plain text, a regular expression and its flags', () => {
    expect(matchTexts('needle', ['a needle', 'hay', 'NEEDLE'])).toEqual({ hits: [true, false, false], timedOut: false });
    expect(matchTexts('/^ab+c$/i', ['ABBC', 'abc!', 'ac'])).toEqual({ hits: [true, false, false], timedOut: false });
  });

  it('gives each text a fresh start, also with the g flag, which keeps a position between tests', () => {
    expect(matchTexts('/fo+/g', ['foo', 'foo', 'foo']).hits).toEqual([true, true, true]);
  });

  it('is false for an expression that does not compile and for an empty plain text', () => {
    expect(matchTexts('/(/', ['('])).toEqual({ hits: [false], timedOut: false });
    expect(matchTexts('', ['anything']).hits).toEqual([false]);
  });

  it('reads a long text to its end', () => {
    expect(matchTexts('/needle$/', [`${'x'.repeat(5000)}needle`]).hits).toEqual([true]);
  });

  it('stops an expression that runs over the limit and switches the pattern off, so that it matches nothing', () => {
    const slow = 'x'.repeat(45);
    const started = Date.now();
    const first = matchTexts('/(x|x)+y$/', ['xxy', `${slow}!`, 'xy']);
    // not even the text before the slow one, which the expression did match
    expect(first).toEqual({ hits: [false, false, false], timedOut: true });
    // 2^45 steps would take days: only a real limit ends it, so it ends in a small multiple of the limit
    expect(Date.now() - started).toBeLessThan(REGEX_LIMIT_MS * 20);

    const again = matchTexts('/(x|x)+y$/', ['xxy']);
    expect(again).toEqual({ hits: [false], timedOut: true });
  });

  // a clock of the test's own, which moves `step` milliseconds every time it is read: each call of the expression takes one step
  const clock = (step: number) => {
    let at = 0;
    return () => (at += step);
  };
  const many = (count: number) => Array.from({ length: count }, (_, i) => `text ${i} w`);

  it('switches a pattern off when its time over all texts is spent, and then matches nothing', () => {
    // three calls of 750 ms are over the budget, so the fourth is not made
    const result = matchTexts('/w$/', many(1600), clock(750));
    expect([result.timedOut, result.spent]).toEqual([true, true]);
    expect([result.hits.length, result.hits.filter(Boolean).length]).toEqual([1600, 0]);
    expect(matchTexts('/w$/', ['a w'])).toEqual({ hits: [false], timedOut: true, spent: true });
  });

  it('adds up the time of a pattern from one call to the next', () => {
    expect(matchTexts('/w$|a/', ['a w'], clock(1500))).toEqual({ hits: [true], timedOut: false });
    expect(matchTexts('/w$|a/', ['a w'], clock(1500))).toEqual({ hits: [true], timedOut: false });
    expect(matchTexts('/w$|a/', ['a w'], clock(1500))).toEqual({ hits: [false], timedOut: true, spent: true });
  });

  it('keeps a pattern on while its time is under the budget, and says nothing when the last text is answered (controls)', () => {
    expect(matchTexts('/w$|b/', many(1000), clock(750)).timedOut).toBe(false);
    expect(matchTexts('/w$|c/', many(1500), clock(750)).timedOut).toBe(false);
  });

  it('keeps the matches of a long list when only one text is slow', () => {
    const texts = Array.from({ length: 300 }, (_, i) => `item ${i} z`);
    const result = matchTexts('/z$/', texts);
    expect(result.timedOut).toBe(false);
    expect(result.hits.every(Boolean)).toBe(true);
    expect(result.hits).toHaveLength(300);
  });
});
