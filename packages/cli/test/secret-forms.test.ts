// F16 of the 0.4.0 review: the other forms in which a header secret shows up in a branch name, a path or a flag. Each cookie value of a
// Cookie header and the user and password of a Basic header are secrets of their own; the second word of a header value is one only
// after a scheme word (`Bearer x`), not in `preview staging-main`. The consumers drop what is shorter than MIN_SECRET_LENGTH (8).
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '@smokejumper/spec';
import { headerSecrets, knownSecrets, secretForms } from '../src/log/secrets';
import { scrubberFor } from '../src/provenance/known-secrets';

const config = (headers: Record<string, string>) => resolveConfig({ baseURL: 'http://x', http: { headers } }, '/r', null);
const basic = (userAndPassword: string): string => `Basic ${Buffer.from(userAndPassword, 'utf8').toString('base64')}`;

/** The text with every secret form of the headers replaced, as the report and the log do. */
const scrubbed = (headers: Record<string, string>, text: string, env: Record<string, string | undefined> = {}): string =>
  scrubberFor(knownSecrets(config(headers), env))(text);

// A Cookie header is refused by the config (the browser manages cookies), so it reaches the log and the report only as the text of
// a SMOKEJUMPER_HEADERS that was refused: still a secret, and the cookies in it are secrets of their own.
const cookieEnv = (value: string) => ({ SMOKEJUMPER_HEADERS: `Cookie: ${value}` });

describe('the value of each cookie of a Cookie header', () => {
  it('is a secret of its own, in a branch name', () => {
    expect(scrubbed({}, 'fix/abcdefgh12345678', cookieEnv('session=abcdefgh12345678; theme=dark'))).toBe('fix/REDACTED');
  });

  it('is taken from every cookie, with an equals sign inside the value, and with quotes around it', () => {
    const env = cookieEnv('a=first-secret-value; b="second-secret-value"; c=padded-secret-value==');

    expect(scrubbed({}, 'first-secret-value second-secret-value padded-secret-value==', env)).toBe('REDACTED REDACTED REDACTED');
  });

  it('is kept to the 8 character minimum: a short cookie value and its name stay', () => {
    expect(scrubbed({}, 'a dark theme and a session', cookieEnv('session=abcdefgh12345678; theme=dark'))).toBe('a dark theme and a session');
  });

  it('is taken from a Cookie header whatever its case, and not from another header (control)', () => {
    const forms = headerSecrets([
      ['COOKIE', 'a=first-secret-value'],
      ['x-info', 'a=other-secret-value'],
    ]);

    expect(forms).toContain('first-secret-value');
    expect(forms).not.toContain('other-secret-value');
  });
});

describe('the secret in a Basic header (R4: beside a real password the user name is not one)', () => {
  // many services take the key as the user name (`curl -u KEY:`): with no real password beside it, the user name is the secret
  it.each([
    ['no password', '9f8e7d6c5b4a39281706:'],
    ['a filler password', '9f8e7d6c5b4a39281706:X'],
    ['the filler that GitHub names', '9f8e7d6c5b4a39281706:x-oauth-basic'],
  ])('a key sent as the user name with %s is a secret in a branch name', (_name, pair) => {
    expect(scrubbed({ authorization: basic(pair) }, 'fix/9f8e7d6c5b4a39281706')).toBe('fix/REDACTED');
  });

  it('is a secret of its own, in a branch name and a path', () => {
    const headers = { authorization: basic('deploy-user-01:s3cret-passw0rd') };

    expect(scrubbed(headers, 'feat/s3cret-passw0rd and /files/s3cret-passw0rd/x')).toBe('feat/REDACTED and /files/REDACTED/x');
  });

  it('leaves the user name alone: it is an ordinary word that a branch, a file name or a host may hold', () => {
    const headers = { authorization: basic('frontend-user:s3cret-passw0rd') };

    expect(scrubbed(headers, 'apps/frontend-user/page.tsx')).toBe('apps/frontend-user/page.tsx');
    expect(secretForms([headers.authorization])).not.toContain('frontend-user');
  });

  it('keeps the 8 character minimum: a short password stays, and the user name beside it is taken for the key', () => {
    expect(scrubbed({ authorization: basic('deploy-user-01:pw-shrt') }, 'pw-shrt and deploy-user-01')).toBe('pw-shrt and REDACTED');
  });

  it('adds no text for base64 of a text that holds no colon', () => {
    expect(secretForms([basic('nocolonhere-just-a-word')])).not.toContain('nocolonhere-just-a-word');
  });

  it('is read from a value in the URL-safe alphabet as well', () => {
    // standard base64 of this text has a + and a /, which the URL-safe alphabet writes as - and _
    const text = 'user-name-01:s3cret>>>passw0rd???x';
    const standard = Buffer.from(text, 'utf8').toString('base64');
    const urlSafe = standard.replaceAll('+', '-').replaceAll('/', '_');
    expect(urlSafe).not.toBe(standard);

    expect(scrubbed({ authorization: `Basic ${urlSafe}` }, 'feat/s3cret>>>passw0rd???x')).toBe('feat/REDACTED');
    expect(scrubbed({ authorization: `Basic ${urlSafe}` }, `feat/${urlSafe}`)).toBe('feat/REDACTED');
  });

  it('add no text for a value that is not base64 of text', () => {
    // `/////w==` is the bytes FF FF FF, which are no UTF-8
    expect(secretForms(['Basic /////w==']).every((form) => !form.includes('\ufffd'))).toBe(true);
  });
});

describe('the second word of a header value', () => {
  it.each([
    ['Bearer', 'Bearer tokenvalue-abc123'],
    ['bearer in lower case', 'bearer tokenvalue-abc123'],
    ['Token', 'Token tokenvalue-abc123'],
    ['Digest', 'Digest tokenvalue-abc123'],
    ['ApiKey', 'ApiKey tokenvalue-abc123'],
  ])('is a secret after the scheme word %s', (_name, value) => {
    expect(scrubbed({ authorization: value }, 'fix/tokenvalue-abc123')).toBe('fix/REDACTED');
  });

  it('is not one when the first word is no scheme: preview staging-main leaves staging-main alone', () => {
    const headers = { 'x-preview': 'preview staging-main' };

    expect(scrubbed(headers, 'branch staging-main and preview staging-main')).toBe('branch staging-main and REDACTED');
  });
});

// R10: for a header named Authorization or Proxy-Authorization the first of two words is always a scheme, whatever it is.
describe('the value of an Authorization or Proxy-Authorization header', () => {
  it.each([
    ['Authorization', 'authorization'],
    ['Proxy-Authorization, in capitals', 'PROXY-AUTHORIZATION'],
  ])('is the part after any scheme word, in %s', (_name, header) => {
    expect(scrubbed({ [header]: 'SSWS tokenvalue-abc123' }, 'fix/tokenvalue-abc123')).toBe('fix/REDACTED');
    expect(scrubbed({ [header]: 'GenieKey keyvalue-xyz98765' }, 'fix/keyvalue-xyz98765')).toBe('fix/REDACTED');
  });

  it('gives the secret of `Token token=<secret>` alone', () => {
    expect(scrubbed({ authorization: 'Token token=tokenvalue-abc123' }, 'fix/tokenvalue-abc123')).toBe('fix/REDACTED');
  });

  it('gives the value of each comma-separated parameter alone, with and without quotes', () => {
    const headers = { authorization: 'Digest username="mufasa-user", nonce="dcd98b7102dd2f0e", response=6629fae49393a056' };

    expect(scrubbed(headers, 'a/mufasa-user b/dcd98b7102dd2f0e c/6629fae49393a056')).toBe('a/REDACTED b/REDACTED c/REDACTED');
  });

  it('does not take a word that is no scheme from another header (control: the list of scheme words stays)', () => {
    expect(scrubbed({ 'x-api': 'SSWS tokenvalue-abc123' }, 'fix/tokenvalue-abc123')).toBe('fix/tokenvalue-abc123');
    expect(scrubbed({ 'x-api': 'Bearer tokenvalue-abc123' }, 'fix/tokenvalue-abc123')).toBe('fix/REDACTED');
  });

  it('is the whole value when it is one word', () => {
    expect(scrubbed({ authorization: 'rawtokenvalue-abc123' }, 'fix/rawtokenvalue-abc123')).toBe('fix/REDACTED');
  });
});
