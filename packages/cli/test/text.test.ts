import { describe, expect, it } from 'vitest';
import { firstLine, jsonText, plainLine, redactTyped } from '../src/text';

describe('redactTyped', () => {
  it.each([
    ['user info after a scheme', 'https://ci:s3cret@host/x', 'https://REDACTED@host/x'],
    ['user info after a scheme, password with an at sign', 'https://ci:p@ss@host/x', 'https://REDACTED@host/x'],
    ['user info without a scheme', 'ci:s3cret@host', 'REDACTED@host'],
    ['user info without a scheme, password with an at sign (no leak of the part after it)', 'ci:p@ss@host', 'REDACTED@host'],
    ['user info without a scheme, password with a slash', 'ci:pa/ss@host', 'REDACTED@host'],
    ['user info without a scheme, password with a slash and an at sign', 'ci:p/a@ss@host/x', 'REDACTED@host/x'],
    ['user info after a scheme, password with a slash (the URL parser rejects it)', 'https://ci:pa/ss@host/x', 'https://REDACTED@host/x'],
    ['user info after a scheme, password with a hash', 'https://ci:p#ss@host/x', 'https://REDACTED@host/x'],
    ['user info after a scheme, password with a question mark', 'https://ci:p?ss@host/', 'https://REDACTED@host/'],
    ['user info after a scheme, password with a slash and an at sign', 'https://ci:p/a@ss@host/x', 'https://REDACTED@host/x'],
    ['a rejected URL inside a quoted message', 'bad "https://ci:pa/ss@host/x" given', 'bad "https://REDACTED@host/x" given'],
    ['protocol-relative user info with an at sign', '//ci:p@ss@host/x', '//REDACTED@host/x'],
    ['a typed value inside a quoted message', 'bad "ci:p@ss@host" given', 'bad "REDACTED@host" given'],
  ])('redacts %s', (_label, input, expected) => {
    expect(redactTyped(input)).toBe(expected);
  });

  it.each([
    ['an at sign in the path of a URL with a scheme', 'https://host/a@b'],
    ['an at sign in the path after a port', 'https://host:8080/a@b'],
    ['an at sign in the path after a port and a path (the URL parses)', 'https://host:8080/a/b@c'],
    ['an at sign in the query of a URL with a scheme', 'https://host/x?e=a@b'],
    ['a plain host', 'localhost'],
    ['a host and port with no at sign', 'host:3000/path'],
  ])('leaves %s as it is', (_label, input) => {
    expect(redactTyped(input)).toBe(input);
  });
});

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
  ])('replaces %s', (_label, input, expected) => {
    expect(plainLine(input)).toBe(expected);
  });

  it.each([
    ['an 8-bit CSI (U+009B) is a control and becomes a space', 'a\u009b31mb', 'a 31mb'],
    ['a run of C1 controls becomes one space', 'a\u0085\u0090b', 'a b'],
    ['the bidi overrides and isolates are removed', 'a\u202eb\u2066c\u2069', 'abc'],
    ['every bidi control of both ranges is removed', '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069x', 'x'],
    ['the direction marks are removed', 'a\u200eb\u200fc\u061cd', 'abcd'],
    ['the line and paragraph separators are removed', 'a\u2028b\u2029c', 'abc'],
    ['a zero-width joiner, which emoji need, is kept (control)', 'a\u200db', 'a\u200db'],
    ['text above U+00A0 is kept (control)', 'día ñ 日本', 'día ñ 日本'],
    ['U+00A0, the first character after the C1 range, is kept (boundary)', 'a\u00a0b', 'a\u00a0b'],
  ])('%s', (_label, input, expected) => {
    expect(plainLine(input)).toBe(expected);
  });

  it('removes a lone surrogate and keeps a valid pair', () => {
    expect(plainLine('a\ud800b')).toBe('ab');
    expect(plainLine('a\udc00b')).toBe('ab');
    expect(plainLine('a\u{1F600}b')).toBe('a\u{1F600}b');
    expect(plainLine('\ud800\u{1F600}\udc00')).toBe('\u{1F600}');
  });
});

describe('jsonText', () => {
  it('writes DEL, C1 and bidi controls as escapes, and the text parses back to the value', () => {
    const input = { a: 'x\u009by\u007f\u202ez' };
    const out = jsonText(input);
    expect(out).toContain('\\u009b');
    expect(out).toContain('\\u007f');
    expect(out).toContain('\\u202e');
    expect(out).not.toMatch(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(JSON.parse(out)).toEqual(input);
  });

  it.each([
    ['the first and last C1 control', { a: '\u0080\u009f' }],
    ['every bidi embedding, override and isolate', { a: '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069' }],
    ['a control in a key', { 'k\u009b': 1 }],
    ['a control in a nested array', { a: [{ b: ['\u0085'] }] }],
    ['the direction marks', { a: '\u200e\u200f\u061c' }],
  ])('escapes %s', (_label, input) => {
    const out = jsonText(input);
    expect(out).not.toMatch(/[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
    expect(JSON.parse(out)).toEqual(input);
  });

  it('leaves other text as JSON.stringify writes it', () => {
    expect(jsonText({ a: 'día 日本' })).toBe(JSON.stringify({ a: 'día 日本' }, null, 2));
    expect(jsonText({ a: 'a\u00a0b\u2028c' })).toBe(JSON.stringify({ a: 'a\u00a0b\u2028c' }, null, 2));
  });
});
