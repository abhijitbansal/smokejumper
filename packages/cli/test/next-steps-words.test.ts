import { describe, expect, it } from 'vitest';
import { ext, lit, ph, renderCommand, shellWord } from '../src/next-steps/words';
import { shellSplit, shWords } from './next-steps-shell';

/** values that are safe in a POSIX shell inside single quotes and in PowerShell: a hint puts them in quotes (S9) */
const QUOTABLE = [
  '$(touch /tmp/pwned)',
  '${HOME}',
  'a;b',
  'a|b',
  'a b',
  'a*b?[c]',
  '~/x',
  '#c',
  '<url>',
  'a,b',
  '@x',
  'a=b',
  'é ü 日本',
];

/** values no shell word can hold safely in all of sh, bash, zsh, fish, PowerShell and cmd: a hint never prints them (S9) */
const NEVER_PRINTED = [
  ['a single quote', `it's`],
  ['a quote that closes and opens again', `x';calc;'y`],
  ['curly single quotes (U+2018, U+2019)', 'x\u2019;calc;\u2018y'],
  ['a low-9 quote (U+201A)', 'a\u201Ab'],
  ['a reversed-9 quote (U+201B)', 'a\u201Bb'],
  ['curly double quotes (U+201C, U+201D)', 'a\u201Cb\u201D'],
  ['a double quote', '"q"'],
  ['a backtick', '`touch /tmp/pwned`'],
  ['a backslash', 'a\\b'],
  ['a backslash before a quote (fish)', `/a\\';touch pwned;#`],
  ['a percent sign (cmd)', '%PATH%'],
  ['an exclamation mark (history expansion)', '!!'],
  ['a caret (cmd)', 'a^b'],
  ['an ampersand', '/a&calc'],
  ['two ampersands', 'a&&b'],
] as const;

/** values that are not plain: only a POSIX shell can quote them, cmd cannot */
const NEEDS_QUOTING_ON_WINDOWS = [...QUOTABLE];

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

describe('shellWord on a POSIX machine', () => {
  it.each([
    ['a plain URL stays as typed', 'http://localhost:3000', 'http://localhost:3000'],
    ['a route stays as typed', '/checkout/step-2', '/checkout/step-2'],
    ['a name stays as typed', 'user_1', 'user_1'],
    ['a relative path stays as typed', '../app', '../app'],
  ])('%s', (_name, value, expected) => {
    expect(shellWord(value, 'linux')).toBe(expected);
  });

  it('quotes a value with a space in single quotes', () => {
    expect(shellWord('my app', 'darwin')).toBe("'my app'");
  });

  it('quotes a URL with a query, because ? and & are live in a shell, but the ampersand then keeps it out of every hint', () => {
    expect(shellWord('http://localhost:3000/a?b=1', 'linux')).toBe("'http://localhost:3000/a?b=1'");
    expect(shellWord('http://localhost:3000/a?b=1&c=2', 'linux')).toBeNull();
  });

  it.each(QUOTABLE)('hands a shell exactly the value %j back', (value) => {
    const quoted = shellWord(value, 'linux');
    expect(quoted).not.toBeNull();
    expect(shellSplit(quoted as string)).toEqual([value]);
    expect(shWords(quoted as string)).toEqual([value]);
  });

  it.each(NEVER_PRINTED)('has no word for %s', (_what, value) => {
    expect(shellWord(value, 'linux')).toBeNull();
    expect(shellWord(value, 'darwin')).toBeNull();
  });

  it.each(UNSAFE)('has no word for %s', (_what, value) => {
    expect(shellWord(value, 'linux')).toBeNull();
  });
});

describe('shellWord on Windows: a plain word with no quoting at all, else nothing', () => {
  it.each([
    ['http://localhost:3000'],
    ['/checkout/step-2'],
    ['../app'],
    ['user_1'],
    ['a+b'],
  ])('%s stays as it is', (value) => {
    expect(shellWord(value, 'win32')).toBe(value);
  });

  it.each(NEEDS_QUOTING_ON_WINDOWS)('has no word for %j, which only a POSIX shell can quote', (value) => {
    expect(shellWord(value, 'win32')).toBeNull();
  });

  it.each(NEVER_PRINTED)('has no word for %s', (_what, value) => {
    expect(shellWord(value, 'win32')).toBeNull();
  });

  it.each(UNSAFE)('has no word for %s', (_what, value) => {
    expect(shellWord(value, 'win32')).toBeNull();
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

  it.each(QUOTABLE)('keeps the value %j as one word', (value) => {
    const line = renderCommand('smokejumper', [lit('plan'), ext(value, 'route')]);
    expect(shellSplit(line)).toEqual(['smokejumper', 'plan', value]);
  });

  it.each(NEVER_PRINTED)('names a placeholder for %s on either platform', (_what, value) => {
    for (const platform of ['linux', 'win32'] as const) {
      expect(renderCommand('smokejumper', [lit('plan'), ext(value, 'route')], platform)).toBe('smokejumper plan <route>');
    }
  });

  it('on Windows quotes nothing: a value that a POSIX shell would quote becomes the placeholder', () => {
    expect(renderCommand('npx smokejumper', [lit('plan'), ext('/a b', 'route')], 'win32')).toBe('npx smokejumper plan <route>');
    expect(renderCommand('npx smokejumper', [lit('plan'), ext('/a-b', 'route')], 'win32')).toBe('npx smokejumper plan /a-b');
  });
});

describe('an address in a hint (S11)', () => {
  const crawl = (value: string, platform: 'linux' | 'win32' = 'linux'): string => renderCommand('npx smokejumper', [lit('crawl'), ext(value, 'url')], platform);

  it('keeps an address with an origin and a path as it is', () => {
    expect(crawl('https://preview.test/app')).toBe('npx smokejumper crawl https://preview.test/app');
  });

  it('drops the user name and the password and keeps the origin and the path', () => {
    expect(crawl('https://ci:hunter2longpw@preview.test/app')).toBe('npx smokejumper crawl https://preview.test/app');
    expect(crawl('https://ci@preview.test/')).toBe('npx smokejumper crawl https://preview.test/');
  });

  it('names the placeholder for an address with a query, with or without user info', () => {
    expect(crawl('https://preview.test/?token=abc')).toBe('npx smokejumper crawl <url>');
    expect(crawl('https://ci:hunter2longpw@preview.test/?token=abc')).toBe('npx smokejumper crawl <url>');
  });

  it('names the placeholder for an address with a fragment', () => {
    expect(crawl('https://preview.test/#access_token=abc')).toBe('npx smokejumper crawl <url>');
  });

  it('never prints a password or a token in any form of the address', () => {
    for (const value of ['https://u:pw-1234567@h.test/a', 'https://h.test/a?k=pw-1234567', 'https://h.test/a#pw-1234567', 'https://u:pw-1234567@h.test/a?k=v#f']) {
      expect(crawl(value), value).not.toContain('pw-1234567');
    }
  });
});
