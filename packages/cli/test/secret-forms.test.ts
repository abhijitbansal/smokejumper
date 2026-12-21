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

describe('the user and the password of a Basic header', () => {
  it('are secrets of their own, in a branch name and a path', () => {
    const headers = { authorization: basic('deploy-user-01:s3cret-passw0rd') };

    expect(scrubbed(headers, 'feat/deploy-user-01 and /files/s3cret-passw0rd/x')).toBe('feat/REDACTED and /files/REDACTED/x');
  });

  it('keep the 8 character minimum: a short user stays', () => {
    expect(scrubbed({ authorization: basic('bob:s3cret-passw0rd') }, 'bob and s3cret-passw0rd')).toBe('bob and REDACTED');
  });

  it('add no user for base64 of a text that holds no colon', () => {
    expect(secretForms([basic('nocolonhere-just-a-word')])).not.toContain('nocolonhere-just-a-word');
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
