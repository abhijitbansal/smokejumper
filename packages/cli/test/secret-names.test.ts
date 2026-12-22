// Which values of a run are secrets (D427): the header names that say so by a whole word, and the password and the sensitive query
// values of `baseURL`, which a page or a message may hold without the address around them.
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '@smokejumper/spec';
import { credentialSecrets, isSecretHeader, knownSecrets } from '../src/log/secrets';
import { savedTextScrubberOf } from '../src/provenance/run-setup';

const config = (over: Record<string, unknown> = {}) => resolveConfig({ baseURL: 'http://localhost:3100', ...over }, '/r', null);

describe('a header name that says its value is a secret', () => {
  it.each([
    'x-csrf',
    'x-xsrf',
    'x-otp',
    'x-pin',
    'x-pass',
    'x-pwd',
    'x-sig',
    'x-hmac',
    'x-nonce',
    'x-bearer',
    'x-creds',
    'x-sid',
    'x-ticket',
    'x-access-code',
    'x_access_code',
    'x-accesscode',
    'x-sso',
    'x-vault',
    'x-license',
    'x-forwarded-access-token',
    'x-forwarded-authorization',
  ])('is %s', (name) => {
    expect(isSecretHeader(name)).toBe(true);
  });

  it.each(['x-pinned', 'x-passenger', 'x-licensed-by', 'x-signal', 'x-design', 'x-compass', 'x-country-code', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'])('is not %s', (name) => {
    expect(isSecretHeader(name)).toBe(false);
  });
});

describe('the secrets in the address of the app', () => {
  const withBase = (baseURL: string) => config({ baseURL });

  it.each([
    ['the password of the user info', 'https://ci:userinfo-passw0rd@h.test/', 'userinfo-passw0rd'],
    ['a password with an escape, as written', 'https://ci:p%40ss-word-9@h.test/', 'p%40ss-word-9'],
    ['a password with an escape, as it reads', 'https://ci:p%40ss-word-9@h.test/', 'p@ss-word-9'],
    ['a user name with no password, which is the key', 'https://key-as-user-123@h.test/', 'key-as-user-123'],
    ['a query token', 'https://h.test/?token=tok-in-base-url-123', 'tok-in-base-url-123'],
    ['a query value with a plus, as it reads', 'https://h.test/?a=1&session=abc+def+ghi', 'abc def ghi'],
  ])('holds %s', (_name, baseURL, secret) => {
    const text = `the page shows ${secret} here`;

    expect(savedTextScrubberOf(withBase(baseURL), {})(text)).toBe('the page shows REDACTED here');
    expect(knownSecrets(withBase(baseURL), {})).toContain(secret);
  });

  it('holds the base64 of the user info, which the browser sends for it', () => {
    expect(savedTextScrubberOf(withBase('https://ci:userinfo-passw0rd@h.test/'), {})('Basic Y2k6dXNlcmluZm8tcGFzc3cwcmQ=')).toBe('Basic REDACTED');
  });

  it.each([
    ['the user name beside a password', 'https://ci-runner-name:userinfo-passw0rd@h.test/', 'ci-runner-name'],
    ['a query value of an ordinary name', 'https://h.test/?theme=midnight-blue', 'midnight-blue'],
    ['the host', 'https://ci:userinfo-passw0rd@app.example.test/', 'app.example.test'],
    ['the path', 'https://h.test/staging-area?token=tok-in-base-url-123', 'staging-area'],
  ])('leaves %s', (_name, baseURL, text) => {
    expect(savedTextScrubberOf(withBase(baseURL), {})(text)).toBe(text);
  });

  it('adds nothing for an address that holds no secret', () => {
    expect([knownSecrets(config(), {}), credentialSecrets(config(), {})]).toEqual([[], []]);
  });
});
