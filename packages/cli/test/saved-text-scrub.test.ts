// What a run replaces in the request logs and the page text it saves (D416 8): the values of headers that are secrets, and the run's
// credentials. Never an ordinary header value (`origin`, `x-env`, `cache-control`), which the page's own text and addresses also hold.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { requestLogText, type PageResult, type RequestLogEntry } from '@smokejumper/core';
import { resolveConfig } from '@smokejumper/spec';
import { buildPageStats, parseRequestLog } from '../src/analyze/stats';
import { isSecretHeader } from '../src/log/secrets';
import { savedTextScrubberOf } from '../src/provenance/run-setup';

const config = (http: Record<string, unknown>) => resolveConfig({ baseURL: 'http://localhost:3100', http }, '/r', null);

const entry = (over: Partial<RequestLogEntry>): RequestLogEntry => ({
  method: 'GET',
  url: 'http://localhost:3100/products',
  status: 200,
  resourceType: 'document',
  phase: 'load',
  ms: 20,
  transferBytes: 1000,
  contentType: 'application/json; charset=utf-8',
  cacheControl: 'no-cache',
  ...over,
});

const PAGE: PageResult = {
  route: '/products',
  url: 'http://localhost:3100/products',
  viewport: 1440,
  kind: 'page',
  status: 200,
  durationMs: 100,
  metrics: { lcpMs: null, cls: null, inpMs: null, ttfbMs: null },
  screenshot: 'screenshots/products@1440.png',
  requestLog: 'requests/products@1440.json',
};

const ORDINARY = {
  origin: 'http://localhost:3100',
  'x-forwarded-host': 'localhost:3100',
  referer: 'http://localhost:3100/products',
  accept: 'application/json',
  'content-type': 'application/json',
  'cache-control': 'no-cache',
  'user-agent': 'Mozilla/5.0 (smokejumper)',
  'x-env': 'production',
};

describe('the scrubber of the saved request logs and page text', () => {
  it('leaves a log whose headers are ordinary as it was, and the Network tab counts the same', () => {
    const scrub = savedTextScrubberOf(config({ headers: ORDINARY }), {});
    const log = [
      entry({}),
      entry({ url: 'http://localhost:3100/api/items?env=production', resourceType: 'fetch', status: 200 }),
      entry({ url: 'http://localhost:3100/app.js', resourceType: 'script' }),
    ];

    const text = requestLogText(log, scrub);

    expect(text).toBe(requestLogText(log));
    const read = parseRequestLog(JSON.parse(text))!;
    expect(read.entries).toEqual(log);
    expect(buildPageStats(PAGE, read.entries, [])).toMatchObject({ requests: 3, transferBytes: 3000 });
  });

  it.each([
    ['origin', 'http://localhost:3100', 'http://localhost:3100/docs'],
    ['x-env', 'production', 'Our production line'],
    ['cache-control', 'no-cache', 'no-cache'],
    ['accept', 'application/json', 'application/json'],
    ['referer', 'http://localhost:3100/products', 'http://localhost:3100/products'],
  ])('does not replace the value of %s in a text', (name, value, text) => {
    expect(savedTextScrubberOf(config({ headers: { [name]: value } }), {})(text)).toBe(text);
  });

  it('replaces the values of the headers whose name says they are secrets', () => {
    const scrub = savedTextScrubberOf(
      config({ headers: { authorization: 'Bearer abcdefgh-12345678', 'x-api-key': 'key-VALUE-98765432', 'x-auth-token': 'cookie-VALUE-1111','x-session-id': 'session-VALUE-2222' } }),
      {},
    );
    const log = [entry({ url: 'http://localhost:3100/a?k=key-VALUE-98765432&s=session-VALUE-2222', failure: 'cookie-VALUE-1111 and abcdefgh-12345678' })];

    const text = requestLogText(log, scrub);

    for (const secret of ['abcdefgh-12345678', 'key-VALUE-98765432', 'cookie-VALUE-1111', 'session-VALUE-2222']) expect(text).not.toContain(secret);
    expect(JSON.parse(text)[0].url).toBe('http://localhost:3100/a?k=REDACTED&s=REDACTED');
  });

  // the parts of D416 (8), and `bypass`, as whole words between `-` and `_`
  it.each([
    'x-api-key',
    'x_api_key',
    'x-goog-api-key',
    'apikey',
    'x-apikey',
    'x-authtoken',
    'sessionid',
    'x-authorization',
    'x-shopify-access-token',
    'x-hub-signature-256',
    'x-vercel-protection-bypass',
    'CF-Access-Client-Id',
    'cf-access-client-secret',
  ])('replaces the value of %s', (name) => {
    expect(savedTextScrubberOf(config({ headers: { [name]: 'abcdefgh-12345678' } }), {})('see abcdefgh-12345678')).toBe('see REDACTED');
  });

  // more spellings (D424): a split at every character that is no letter, a final `s`, camel case as written, more words
  it.each([
    'x-api-keys',
    'x-tokens',
    'x-key2',
    'x2token',
    'x-user-credentials',
    'x-credential',
    'x-authentication',
    'www-authenticate',
    'x-oauth2',
    'x-jwt',
    'cf-access-jwt-assertion',
    'x-db-passwd',
    'x-csrftoken',
    'tokenid',
    'x-clientsecret',
    'secretvalue',
    'xapikey2',
    'x-accesskey',
    'x-authkey',
    'x-userpassword',
    'x-sessionids',
    'xApiKey',
    'APIkey',
    'myAuthValue',
    'clientJWTValue',
  ])('replaces the value of the header %s', (name) => {
    expect(savedTextScrubberOf(config({ headers: { [name]: 'abcdefgh-12345678' } }), {})('see abcdefgh-12345678')).toBe('see REDACTED');
  });

  it.each([
    ['x-author', 'Ada Lovelace'],
    ['x-authority', 'example-authority'],
    ['x-monkey', 'capuchin-monkey'],
    ['x-keyboard', 'qwerty-layout'],
    ['x-tokenizer-version', 'cl100k_base'],
  ])('does not replace the value of %s, which only looks like a secret name (%s)', (name, value) => {
    expect(savedTextScrubberOf(config({ headers: { [name]: value } }), {})(value)).toBe(value);
  });

  // only a name about an API and nothing more secret may hold a version (D424): a date can be a session value or a password
  it.each([
    ['x-api-key', '2024-01-01'],
    ['x-auth-token', '2024-01-01'],
    ['x-password', 'v2.14.0-preview'],
    ['authorization', 'v2.14.0-preview'],
  ])('replaces a value of %s that looks like a version (%s)', (name, value) => {
    expect(savedTextScrubberOf(config({ headers: { [name]: value } }), {})(`at ${value} now`)).toBe('at REDACTED now');
  });

  it('replaces a cookie that looks like a version: a cookie header the config refuses is still read for its secrets', () => {
    const scrub = savedTextScrubberOf(config({}), { SMOKEJUMPER_HEADERS: 'Cookie: sid=2024-01-01' });

    expect(scrub('at 2024-01-01 now')).toBe('at REDACTED now');
  });

  it.each(['x-api-version', 'xApiVersion', 'x-apis'])('leaves a version in %s', (name) => {
    expect(savedTextScrubberOf(config({ headers: { [name]: '2024-01-01' } }), {})('at 2024-01-01 now')).toBe('at 2024-01-01 now');
  });

  // a listed part inside a longer word says nothing, and a value that is the app's own address or a version is no secret
  it.each([
    ['x-author', 'Ada Lovelace'],
    ['x-monkey-mode', 'gorilla-mode'],
    ['x-api-host', 'localhost:3100'],
    ['x-api-host', 'http://localhost:3100'],
    ['x-api-base', 'http://localhost:3100/'],
    ['x-api-version', '2024-01-01'],
    ['x-api-version', 'v2.14.0-preview'],
  ])('does not replace the value of %s when it is %s', (name, value) => {
    const text = `at ${value} now`;

    expect(savedTextScrubberOf(config({ headers: { [name]: value } }), {})(text)).toBe(text);
  });

  it.each([
    ['x-api-host', 'api.internal.example'],
    ['x-api-key', '1234567890123456'],
    ['x-api-key', 'localhost:3100-abcdef'],
  ])('keeps %s secret when its value %s is neither the address of the app nor a version', (name, value) => {
    expect(savedTextScrubberOf(config({ headers: { [name]: value } }), {})(value)).toBe('REDACTED');
  });

  it('does not replace a parameter of an Authorization value that is the address of the app', () => {
    const value = 'Digest username="ana", realm="localhost:3100", uri="http://localhost:3100", response="0123456789abcdef"';

    const scrub = savedTextScrubberOf(config({ headers: { authorization: value } }), {});

    expect(scrub('http://localhost:3100/a on localhost:3100 with 0123456789abcdef')).toBe('http://localhost:3100/a on localhost:3100 with REDACTED');
  });

  // the header names our own documents show a user: each must be masked, whatever the rule becomes
  it.each([
    ['docs/config.md', /headers:(?: \{ |\n\s+)'?([A-Za-z0-9_-]+)'?:/g],
    ['docs/action.md', /headers: \|\n\s+([A-Za-z0-9_-]+):/g],
    ['action/action.yml', /`([A-Za-z0-9_-]+):` followed by/g],
  ])('treats every header name that %s shows as a secret', (file, shown) => {
    const text = readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8');
    const names = [...text.matchAll(shown)].map((match) => match[1] as string);

    expect(names).toContain('x-vercel-protection-bypass');
    expect(names.filter((name) => !isSecretHeader(name))).toEqual([]);
  });

  it('replaces the password of the credentials, and the secret headers of SMOKEJUMPER_HEADERS but not its origin', () => {
    const scrub = savedTextScrubberOf(config({ credentials: { username: 'ana', password: 'hunter2-long-pass' } }), {
      SMOKEJUMPER_HEADERS: 'Authorization: Bearer envsecret-123456\nOrigin: http://localhost:3100',
    });

    expect(scrub('p=hunter2-long-pass t=envsecret-123456 o=http://localhost:3100')).toBe('p=REDACTED t=REDACTED o=http://localhost:3100');
  });

  it('never replaces a value shorter than 8 characters', () => {
    expect(savedTextScrubberOf(config({ headers: { 'x-api-key': 'short' } }), {})('a short key')).toBe('a short key');
  });

  it('replaces a value that holds regular expression and replacement characters as plain text', () => {
    const value = '$&$1$`(a+)+.*[x]\\';
    const scrub = savedTextScrubberOf(config({ headers: { 'x-api-key': value } }), {});

    expect(scrub(`before ${value} after`)).toBe('before REDACTED after');
  });

  it('does not write the home folder as ~ in a text: a path of the app under /app, /root or a user folder stays', () => {
    const scrub = savedTextScrubberOf(config({}), { HOME: '/app', USERPROFILE: '/Users/alice' });

    expect(scrub('- /url: /app/settings\n- link "/app"\n/Users/alice/project/a.ts\nfile:///app/x')).toBe(
      '- /url: /app/settings\n- link "/app"\n/Users/alice/project/a.ts\nfile:///app/x',
    );
  });

  it('takes a long page text with many known-looking paths in well under a second', () => {
    const scrub = savedTextScrubberOf(config({ headers: { 'x-api-key': 'key-VALUE-98765432' } }), { HOME: '/home/runner' });
    const text = '../../../home/runner '.repeat(40_000);
    const started = performance.now();

    const out = scrub(text);

    expect(out === text).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
