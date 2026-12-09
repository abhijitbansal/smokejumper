import { describe, expect, it } from 'vitest';
import { firstLine, plainLine } from '../src/text';

describe('firstLine', () => {
  it.each([
    ['', 'unknown error'],
    ['\nat somewhere', 'unknown error'],
    ['a\nb', 'a'],
    ['only one line', 'only one line'],
  ])('%j gives %j', (message, expected) => {
    expect(firstLine(message)).toBe(expected);
  });
});

describe('plainLine', () => {
  it('leaves ordinary text, punctuation and non-ASCII letters unchanged', () => {
    const text = '[high] a11y /shop/café@375,768: Images must have alternative text (image-alt) — "x" & <y>';
    expect(plainLine(text)).toBe(text);
  });

  it('turns a newline into a space, so a value cannot start a workflow command on a line of its own', () => {
    const out = plainLine('a\n::error::x\u001b[31m');
    expect(out).not.toMatch(/[\n\r\u001b]/);
    expect(out).toBe('a ::error::x [31m');
  });

  it.each([
    ['newline, carriage return and tab', 'a\r\n\tb', 'a b'],
    ['a run of controls', 'a\u0000\u0007\u001b\u007fb', 'a b'],
    ['an ANSI colour escape', '\u001b[31mred\u001b[0m', ' [31mred [0m'],
    ['a line separator is not a control and stays', 'a b', 'a b'],
  ])('replaces %s', (_label, input, expected) => {
    expect(plainLine(input)).toBe(expected);
  });

  it('removes a lone surrogate and keeps a valid pair', () => {
    expect(plainLine('a\ud800b')).toBe('ab');
    expect(plainLine('a\udc00b')).toBe('ab');
    expect(plainLine('a\u{1F600}b')).toBe('a\u{1F600}b');
    expect(plainLine('\ud800\u{1F600}\udc00')).toBe('\u{1F600}');
  });
});
