// The mask of file names and prompts leaves a segment that reads as words, and still hides what reads as a token.
import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { maskPath, maskPathKeepingWords } from '../src/destructive-paths';
import { pageKey } from '../src/page-key';

describe('a segment that reads as words', () => {
  it.each([
    'internationalization',
    '2026-12-01-release-notes',
    'getting-started-with-v2',
    'Getting_Started_With_Version_3x',
    'INTERNATIONALIZATION',
    'internationalisierung-f%C3%BCr-anf%C3%A4nger',
    'how.to~set-up-your-account-2026',
  ])('is shown: %s', (segment) => {
    expect(maskPathKeepingWords(`/docs/${segment}`)).toBe(`/docs/${segment}`);
  });

  it.each([
    ['a UUID', '3f2b8c1e-9a4d-4e7b-8c2f-1a5d9e0b7c34'],
    ['a UUID of letters and short numbers only', 'deadbeef-cafe-4123-abcd-abcdefabcdef'],
    ['a hex string of letters only', 'deadbeefcafebabe'],
    ['a number of more than four digits among words', 'order-1234567890123456'],
    ['mixed case that is no capitalised word', 'getStartedWithOurProduct'],
    ['letters and digits in one part', 'getting-started-a1b2c3d4'],
    ['a run of letters longer than a word', 'abcdefghijklmnopqrstuvwxy'],
    ['an email', 'first.last%40example-company.com'],
  ])('is not: %s', (_what, segment) => {
    expect(maskPathKeepingWords(`/docs/${segment}`)).toBe('/docs/REDACTED');
  });

  it('is still hidden from what the safety warnings and the skipped paths name', () => {
    expect(maskPath('/docs/internationalization')).toBe('/docs/REDACTED');
  });

  it('names the files of its page', () => {
    expect(pageKey('/docs/internationalization', 'http://app.test/docs/internationalization', 375)).toBe('docs-internationalization@375');
  });
});

const BASE62 = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const of = (chars: string) => fc.string({ unit: fc.constantFrom(...chars), minLength: 16, maxLength: 64 });
/** A lower-case, upper-case or capitalised run of letters: by the rule that is a word, so no token test can ask for it. */
const PLAIN_WORD = /^(?:[a-z]+|[A-Z]+|[A-Z][a-z]+)$/;
/** A block, not an expression: a property that returns anything but nothing or `true` counts as failed. */
const hidden = (token: string): void => {
  expect(maskPathKeepingWords(`/invite/${token}`)).toBe('/invite/REDACTED');
};

describe('a random token', () => {
  test.prop([of('0123456789abcdef'), fc.boolean()])('in hex is hidden', (hex, upper) => {
    hidden(upper ? hex.toUpperCase() : hex);
  });
  test.prop([of(BASE62).filter((token) => !PLAIN_WORD.test(token))])('in base62 is hidden', (token) => {
    hidden(token);
  });
  test.prop([fc.uuid({ version: 4 }), fc.boolean()])('that is a UUID is hidden', (uuid, upper) => {
    hidden(upper ? uuid.toUpperCase() : uuid);
  });
});
