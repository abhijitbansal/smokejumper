import { describe, expect, it } from 'vitest';
import { cutState, emptyStateSentence, hasSignIn, keptOrigins, ORIGIN_RULE, savedLine } from '../src/auth/state';
import { keptSentence, lostSentence, refusalSentence, unloadableSentence, warningSentence } from '../src/auth/verify';

const cookie = (domain: string, value: string) => ({
  name: 'sid',
  value,
  domain,
  path: '/',
  expires: -1,
  httpOnly: true,
  secure: false,
  sameSite: 'Lax' as const,
});
const storage = (origin: string, ...names: string[]) => ({ origin, localStorage: names.map((name) => ({ name, value: 'v' })) });

describe('keptOrigins', () => {
  it.each([
    ['http://localhost:3000', [], ['http://localhost:3000']],
    [
      'https://app.example.com/dashboard?x=1',
      ['https://auth.example.com'],
      ['https://app.example.com', 'https://auth.example.com'],
    ],
    [
      'https://app.example.com',
      ['https://app.example.com', 'https://auth.example.com', 'https://auth.example.com'],
      ['https://app.example.com', 'https://auth.example.com'],
    ],
    ['https://app.example.com', ['http://localhost:8080'], ['https://app.example.com', 'http://localhost:8080']],
    // reduced to URL.origin, as apiOrigins is
    [
      'https://app.example.com',
      ['https://AUTH.example.com/', 'https://auth.example.com:443'],
      ['https://app.example.com', 'https://auth.example.com'],
    ],
  ])('keptOrigins(%j, %j) is %j', (baseURL, extra, origins) => {
    expect(keptOrigins(baseURL, extra)).toEqual({ origins });
  });

  it.each([
    ['https://auth.example.com/sso', 'https://auth.example.com/sso'],
    ['https://auth.example.com/#top', 'https://auth.example.com/#top'],
    ['https://auth.example.com?x=1', 'https://auth.example.com?x=1'],
    ['auth.example.com', 'auth.example.com'],
    ['ftp://auth.example.com', 'ftp://auth.example.com'],
    ['', ''],
    ['https://ci:secret@auth.example.com', 'https://REDACTED@auth.example.com'],
    ['https://auth.example.com/?token=abc', 'https://auth.example.com/?token=REDACTED'],
    ['a\n::error::b', 'a ::error::b'],
  ])('keptOrigins refuses the origin %j and echoes it as %j', (typed, echoed) => {
    expect(keptOrigins('https://app.example.com', [typed])).toEqual({ error: `--origin "${echoed}" ${ORIGIN_RULE}` });
  });

  it('the origin rule reads as the spec gives it', () => {
    expect(ORIGIN_RULE).toBe('must be an http(s) origin with no path, such as https://app.example.com');
  });
});

describe('cutState', () => {
  it('cutState keeps the cookies cookiesOf keeps and only the storage of kept origins, and does not change its input', () => {
    const state = Object.freeze({
      cookies: Object.freeze([cookie('.example.test', 'mine'), cookie('other.test', 'theirs')]) as ReturnType<typeof cookie>[],
      origins: Object.freeze([
        storage('https://app.example.test', 'theme'),
        storage('https://other.test', 'x'),
      ]) as ReturnType<typeof storage>[],
    });

    const cut = cutState(state, ['https://app.example.test']);

    expect(cut.cookies.map((c) => c.value)).toEqual(['mine']);
    expect(cut.origins.map((o) => o.origin)).toEqual(['https://app.example.test']);
    expect(state.cookies).toHaveLength(2);
    expect(state.origins).toHaveLength(2);
  });

  it('cutState keeps the IndexedDB of a kept origin', () => {
    const database = { name: 'auth', version: 1, stores: [] };
    const entry = { origin: 'https://app.example.test', localStorage: [], indexedDB: [database] };

    const cut = cutState({ cookies: [], origins: [entry] }, ['https://app.example.test']);

    expect(cut.origins).toEqual([entry]);
  });
});

describe('hasSignIn', () => {
  it.each([
    ['an empty state', { cookies: [], origins: [] }, false],
    ['one cookie', { cookies: [cookie('a.test', 'v')], origins: [] }, true],
    ['one localStorage entry', { cookies: [], origins: [storage('https://a.test', 'k')] }, true],
    [
      'one IndexedDB database',
      { cookies: [], origins: [{ origin: 'https://a.test', localStorage: [], indexedDB: [{ name: 'd' }] }] },
      true,
    ],
    ['an origin entry with empty lists', { cookies: [], origins: [{ origin: 'https://a.test', localStorage: [], indexedDB: [] }] }, false],
  ])('hasSignIn reads %s', (_what, state, expected) => {
    expect(hasSignIn(state)).toBe(expected);
  });
});

describe('the lines', () => {
  const origins = ['https://a.test', 'https://b.test'];

  it.each([
    [0, 0, '0 cookies, 0 origins with localStorage'],
    [1, 1, '1 cookie, 1 origin with localStorage'],
    [2, 1, '2 cookies, 1 origin with localStorage'],
    [12, 2, '12 cookies, 2 origins with localStorage'],
  ])('savedLine counts %d cookies and %d origins', (cookies, stored, counts) => {
    const state = {
      cookies: Array.from({ length: cookies }, () => cookie('a.test', 'v')),
      origins: [...Array.from({ length: stored }, () => storage('https://a.test', 'k')), storage('https://b.test')],
    };

    expect(savedLine('user', '.auth/user.json', state, origins)).toBe(
      `saved auth state "user" to .auth/user.json: ${counts} (kept origins: https://a.test, https://b.test)`,
    );
  });

  it('savedLine makes a control character in the name and the file plain', () => {
    expect(savedLine('a\nb', 'x\u001by', { cookies: [], origins: [] }, ['https://a.test'])).toBe(
      'saved auth state "a b" to x y: 0 cookies, 0 origins with localStorage (kept origins: https://a.test)',
    );
  });

  it('emptyStateSentence names the origins for each source', () => {
    expect(emptyStateSentence(origins, 'chrome')).toBe(
      'no cookies or localStorage for https://a.test, https://b.test in Chrome: sign in there, then run this again',
    );
    expect(emptyStateSentence(origins, 'window')).toBe(
      'no cookies or localStorage for https://a.test, https://b.test when the window closed: sign in before you close it',
    );
  });

  it.each([
    [
      'chrome',
      'login',
      'not signed in to https://a.test: with the sign-in copied from Chrome it still goes to its login page. Sign in to it in Chrome, then run this again',
    ],
    [
      'chrome',
      'offsite',
      'not signed in to https://a.test: with the sign-in copied from Chrome it goes to another origin, likely a sign-in there. Sign in to it in Chrome, then run this again',
    ],
    [
      'window',
      'login',
      'not signed in to https://a.test: after the window closed it still goes to its login page. Sign in before you close the window, then run this again',
    ],
    [
      'window',
      'offsite',
      'not signed in to https://a.test: after the window closed it goes to another origin, likely a sign-in there. Sign in before you close the window, then run this again',
    ],
  ] as const)('refusalSentence(%s, %s)', (source, why, sentence) => {
    expect(refusalSentence(source, why, 'https://a.test')).toBe(sentence);
  });

  it('unloadableSentence names the origin', () => {
    expect(unloadableSentence('https://a.test')).toBe(
      'could not check the sign-in for https://a.test: the browser for the check did not accept the saved state',
    );
  });

  it.each([
    ['did-not-load', 'saved, but the sign-in was NOT confirmed: https://a.test did not load'],
    ['error-status', 'saved, but the sign-in was NOT confirmed: https://a.test answered with an HTTP error'],
    [
      'no-browser',
      'saved, but the sign-in at https://a.test was NOT confirmed: the browser for the check did not start (npx playwright install chromium)',
    ],
    ['unreadable', 'saved, but the sign-in at https://a.test was NOT confirmed: it could not be read back after the check'],
    [
      'unsafe-redirect',
      'saved, but the sign-in at https://a.test was NOT confirmed: baseURL redirects to a logout or delete path, which a check with a saved sign-in never requests',
    ],
    [
      'acting-redirect',
      'saved, but the sign-in at https://a.test was NOT confirmed: baseURL redirects to an address that crawl.excludeQuery names, which a check with a saved sign-in never requests',
    ],
  ] as const)('warningSentence(%s)', (why, sentence) => {
    expect(warningSentence({ kind: 'unconfirmed', why }, 'https://a.test')).toBe(sentence);
  });

  it.each([
    ['unsafe-redirect', 'a logout or delete path'],
    ['acting-redirect', 'an address that crawl.excludeQuery names'],
  ] as const)('keptSentence of %s names the file kept and the cure', (why, to) => {
    expect(keptSentence({ kind: 'unconfirmed', why }, 'https://a.test', 'user.json')).toBe(
      `could not confirm the sign-in for https://a.test (baseURL redirects to ${to}, which is never requested), so user.json was left as it was: give --base-url a page behind the sign-in that does not, or delete the file`,
    );
  });

  it('lostSentence names the origin and says the check did not finish', () => {
    expect(lostSentence('https://a.test')).toBe(
      'could not check the sign-in for https://a.test: the browser for the check was closed before it finished',
    );
  });
});
