import { describe, expect, it } from 'vitest';
import { ext, lit, ph, renderCommand, shellWord } from '../src/next-steps/words';
import { shellSplit, shWords } from './next-steps-shell';

/** values a page, a file name, a diff or a flag could hold, each as it would arrive */
const HOSTILE = [
  `it's`,
  `a'b'c`,
  '$(touch /tmp/pwned)',
  '`touch /tmp/pwned`',
  '${HOME}',
  'a;b',
  'a&&b',
  'a|b',
  'a b',
  'a*b?[c]',
  '~/x',
  '#c',
  'a\\b',
  '"q"',
  '<url>',
  '!!',
  'é ü 日本',
];

const UNSAFE = [
  ['a newline', 'a\nb'],
  ['a carriage return', 'a\rb'],
  ['a tab', 'a\tb'],
  ['an escape sequence', 'a\u001b[31mb'],
  ['a NUL', 'a\u0000b'],
  ['a DEL', 'a\u007fb'],
  ['a C1 control (CSI)', 'a\u009bb'],
  ['a bidi override', 'a\u202eb'],
  ['a zero-width space', 'a\u200bb'],
  ['a byte order mark', '\ufeffab'],
  ['a no-break space', 'a\u00a0b'],
  ['a line separator', 'a\u2028b'],
  ['a lone surrogate', 'a\ud800b'],
  ['an empty value', ''],
  ['a leading dash', '-rf'],
  ['a leading double dash', '--config'],
  ['an over-long value', 'a'.repeat(301)],
] as const;

describe('shellWord', () => {
  it.each([
    ['a plain URL stays as typed', 'http://localhost:3000', 'http://localhost:3000'],
    ['a route stays as typed', '/checkout/step-2', '/checkout/step-2'],
    ['a name stays as typed', 'user_1', 'user_1'],
    ['a relative path stays as typed', '../app', '../app'],
  ])('%s', (_name, value, expected) => {
    expect(shellWord(value)).toBe(expected);
  });

  it('quotes a value with a space, and a quote inside it as \'\\\'\'', () => {
    expect(shellWord('my app')).toBe("'my app'");
    expect(shellWord("it's")).toBe("'it'\\''s'");
  });

  it('quotes a URL with a query, because ? and & are live in a shell', () => {
    expect(shellWord('http://localhost:3000/a?b=1&c=2')).toBe("'http://localhost:3000/a?b=1&c=2'");
  });

  it.each(HOSTILE)('hands a shell exactly the value %j back', (value) => {
    const quoted = shellWord(value);
    expect(quoted).not.toBeNull();
    expect(shellSplit(quoted as string)).toEqual([value]);
    expect(shWords(quoted as string)).toEqual([value]);
  });

  it.each(UNSAFE)('has no word for %s', (_what, value) => {
    expect(shellWord(value)).toBeNull();
  });
});

describe('renderCommand', () => {
  it('joins the prefix, literals, a quoted value and a placeholder', () => {
    const line = renderCommand('npx smokejumper', [lit('plan'), ext('/a b', 'route'), lit('--base'), ph('ref')]);
    expect(line).toBe("npx smokejumper plan '/a b' --base <ref>");
  });

  it('puts the placeholder where a value cannot be made safe, so the command is still one to edit', () => {
    expect(renderCommand('npx smokejumper', [lit('crawl'), ext('http://a/\nb', 'url')])).toBe('npx smokejumper crawl <url>');
    expect(renderCommand('npx smokejumper', [lit('plan'), ext('-x', 'route')])).toBe('npx smokejumper plan <route>');
  });

  it.each(HOSTILE)('keeps the value %j as one word', (value) => {
    const line = renderCommand('smokejumper', [lit('plan'), ext(value, 'route')]);
    expect(shellSplit(line)).toEqual(['smokejumper', 'plan', value]);
  });
});
