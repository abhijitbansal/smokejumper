// The forms a browser and a page make of a known secret are masked as the value is (D427): the address forms, the form encoding,
// percent escapes in any case, the HTML and JSON escapes, and base64. The expected texts are written out here, not computed.
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '@smokejumper/spec';
import { scrubberFor } from '../src/provenance/known-secrets';
import { savedTextScrubberOf } from '../src/provenance/run-setup';
import { knownSecrets, secretForms } from '../src/log/secrets';

/** 16 characters that each way of writing a text changes: `&`, space, `"`, a letter of no ASCII, `/`, `+`, `=`. */
const VALUE = 'p&ss "wörd"/1+2=';
const mask = scrubberFor([VALUE]);

const FORMS: Array<[string, string]> = [
  ['as it is', 'p&ss "wörd"/1+2='],
  ['in the path of an address', 'p&ss%20%22w%C3%B6rd%22/1+2='],
  ['as a URL component', 'p%26ss%20%22w%C3%B6rd%22%2F1%2B2%3D'],
  ['with escapes in lower case', 'p%26ss%20%22w%c3%b6rd%22%2f1%2b2%3d'],
  ['with escapes in both cases', 'p%26ss%20%22w%c3%B6rd%22%2F1%2b2%3D'],
  ['in the form encoding', 'p%26ss+%22w%C3%B6rd%22%2F1%2B2%3D'],
  ['in the text of HTML', 'p&amp;ss "wörd"/1+2='],
  ['in an attribute of HTML', 'p&amp;ss &quot;wörd&quot;/1+2='],
  ['in a JSON string', 'p&ss \\"wörd\\"/1+2='],
  ['in a JSON string that escapes the slash', 'p&ss \\"wörd\\"\\/1+2='],
  ['as base64', 'cCZzcyAid8O2cmQiLzErMj0='],
  ['as base64 with no padding', 'cCZzcyAid8O2cmQiLzErMj0'],
];

describe('a known secret in a form a browser or a page writes', () => {
  it.each(FORMS)('is masked %s', (_name, form) => {
    expect(mask(`see ${form} here`)).toBe('see REDACTED here');
  });

  it('is in no list the run log gets in a form of its own, but the mixed case', () => {
    const listed = secretForms([VALUE]);

    expect(FORMS.filter(([name]) => name !== 'with escapes in both cases').filter(([, form]) => !listed.includes(form))).toEqual([]);
  });

  it('control: a text that holds only parts of the value is left as it is', () => {
    const text = 'p&ss is one word, wörd another, 1+2= three';

    expect(mask(text)).toBe(text);
  });

  it('control: no form of a value under 8 characters is made, the base64 of 12 characters included', () => {
    const text = 'the file says YWJjZGVmZw== and abcdefg';

    expect(scrubberFor(['abcdefg'])(text)).toBe(text);
  });
});

describe('two known secrets that overlap in a text', () => {
  it('are masked as one, so no part of either stays', () => {
    expect(scrubberFor(['abcdefgh1', 'h1-and-the-rest'])('x abcdefgh1-and-the-rest y')).toBe('x REDACTED y');
  });

  it('that only touch are masked each', () => {
    expect(scrubberFor(['abcdefgh'])('abcdefghabcdefgh')).toBe('REDACTEDREDACTED');
  });
});

describe('the user name and password of http.credentials', () => {
  const config = (password: string) => resolveConfig({ baseURL: 'http://localhost:3100', http: { credentials: { username: 'qa', password } } }, '/r', null);

  it.each([
    ['a long password', 'hunter2-long-pass', 'cWE6aHVudGVyMi1sb25nLXBhc3M='],
    ['a password under 8 characters, which alone is too short to replace', 'secret', 'cWE6c2VjcmV0'],
  ])('are masked as the Basic header holds them, with %s', (_name, password, sent) => {
    const text = `authorization: Basic ${sent}`;

    expect(savedTextScrubberOf(config(password), {})(text)).toBe('authorization: Basic REDACTED');
    expect(knownSecrets(config(password), {})).toContain(sent);
  });

  it('control: the user name alone stays', () => {
    expect(savedTextScrubberOf(config('hunter2-long-pass'), {})('user qa signed in')).toBe('user qa signed in');
  });
});
