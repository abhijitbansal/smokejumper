import { describe, expect, it } from 'vitest';
import { fc, it as prop } from '@fast-check/vitest';
import { redactDeep, redactText } from '../src/index';

describe('redactText', () => {
  it.each([
    ['token', 'http://h/a?token=abc123', 'http://h/a?token=REDACTED'],
    ['access_token', 'http://h/a?access_token=abc123', 'http://h/a?access_token=REDACTED'],
    ['key', 'http://h/a?key=abc123', 'http://h/a?key=REDACTED'],
    ['apiKey in any case', 'http://h/a?ApiKey=abc123', 'http://h/a?ApiKey=REDACTED'],
    ['secret', 'http://h/a?client_secret=abc123', 'http://h/a?client_secret=REDACTED'],
    ['password', 'http://h/a?password=abc123', 'http://h/a?password=REDACTED'],
    ['auth', 'http://h/a?auth=abc123', 'http://h/a?auth=REDACTED'],
    ['sig', 'http://h/a?sig=abc123', 'http://h/a?sig=REDACTED'],
    ['signature (an S3 URL)', 'https://b.s3.amazonaws.com/o?X-Amz-Signature=abc123&X-Amz-Expires=60', 'https://b.s3.amazonaws.com/o?X-Amz-Signature=REDACTED&X-Amz-Expires=60'],
    ['code', 'http://h/cb?code=abc123&state=xyz', 'http://h/cb?code=REDACTED&state=xyz'],
    ['a percent-encoded name', 'http://h/a?access%5Ftoken=abc123', 'http://h/a?access%5Ftoken=REDACTED'],
    ['a bare path', 'GET /api/export?access_token=abc123 returned 500', 'GET /api/export?access_token=REDACTED returned 500'],
    ['a value with = padding', 'http://h/a?token=YWJj==&x=1', 'http://h/a?token=REDACTED&x=1'],
    ['the second parameter', 'http://h/a?tab=2&token=abc123#top', 'http://h/a?tab=2&token=REDACTED#top'],
    ['an HTML attribute with &amp;', '<a href="/a?x=1&amp;token=abc123&amp;y=2">', '<a href="/a?x=1&amp;token=REDACTED&amp;y=2">'],
    ['an empty value', 'http://h/a?token=&x=1', 'http://h/a?token=REDACTED&x=1'],
  ])('redacts the value of a sensitive parameter: %s', (_name, input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it.each([
    ['user and password', 'https://ci:s3cret@preview.example.com/a', 'https://REDACTED@preview.example.com/a'],
    ['a user only', 'http://token123@host.test:3000/', 'http://REDACTED@host.test:3000/'],
    ['inside a sentence', 'Run against https://ci:s3cret@preview.example.com. Done', 'Run against https://REDACTED@preview.example.com. Done'],
  ])('redacts user info: %s', (_name, input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it.each([
    ['an ordinary URL', 'http://localhost:3100/a?tab=2&page=3#top'],
    ['an e-mail address', 'write to me@example.com'],
    ['a path with an at sign', 'http://h/@scope/pkg'],
    ['a query-looking sentence', 'did you mean a?b=c'],
    ['text with nothing in it', 'Page did not load'],
    ['an empty string', ''],
  ])('leaves %s as it is', (_name, input) => {
    expect(redactText(input)).toBe(input);
  });

  prop.prop([fc.stringMatching(/^[A-Za-z0-9._~-]{1,40}$/), fc.constantFrom('token', 'access_token', 'key', 'secret', 'password', 'sig', 'code', 'auth')])(
    'a secret value never survives in a sensitive parameter, and a second pass changes nothing',
    (secret, name) => {
      const text = `GET /api/x?a=1&${name}=${secret}&b=2 failed`;
      const once = redactText(text);
      expect(once).toBe(`GET /api/x?a=1&${name}=REDACTED&b=2 failed`);
      expect(redactText(once)).toBe(once);
    },
  );
});

describe('redactDeep', () => {
  it('redacts every string of an object, array and nested object, keeps keys, numbers and booleans, and does not mutate the input', () => {
    const input = { url: 'http://h/a?token=x', list: ['http://u:p@h/', 3, true, null], nested: { message: 'GET /b?key=y', n: 1 } };
    const copy = structuredClone(input);
    expect(redactDeep(input)).toEqual({
      url: 'http://h/a?token=REDACTED',
      list: ['http://REDACTED@h/', 3, true, null],
      nested: { message: 'GET /b?key=REDACTED', n: 1 },
    });
    expect(input).toEqual(copy);
  });
});
