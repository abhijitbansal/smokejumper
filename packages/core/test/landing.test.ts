import { describe, expect, it } from 'vitest';
import { DEFAULT_LOGIN_PATHS } from '@smokejumper/spec';
import { classifyLanding, isSameSiteMove, isSignInAddress, landingFinding, type LandingProblem } from '../src/landing';

const base = 'http://127.0.0.1:3000';
const defaults = { loginPaths: DEFAULT_LOGIN_PATHS };

describe('classifyLanding', () => {
  it.each([
    ['another host', `${base}/a`, 'http://127.0.0.2:3000/a'],
    ['another port', `${base}/a`, 'http://127.0.0.1:3001/a'],
    ['another scheme', `${base}/a`, 'https://127.0.0.1:3000/a'],
  ])('reports a redirect to %s as offsite', (_name, requested, landed) => {
    expect(classifyLanding(requested, landed, defaults)).toBe('redirected-offsite');
  });

  it.each([
    ['/login'],
    ['/signin'],
    ['/sign-in'],
    ['/auth'],
    ['/login/'],
    ['/login?next=%2Fmembers'],
    ['/log-in'],
    ['/sign_in'],
    ['/auth/login'],
    ['/auth/signin/google'],
  ])('reports a same-origin redirect to %s as a login redirect, whether or not the spec has auth (D141)', (path) => {
    expect(classifyLanding(`${base}/members`, `${base}${path}`, defaults)).toBe('redirected-to-login');
  });

  // The sign-in pages of common stacks (final review A4, A11, D175): a login redirect that is not at the root of
  // the site, or not written in lower case, used to pass with the checks running on the sign-in page.
  it.each([
    ['NextAuth', '/api/auth/signin?callbackUrl=%2Fmembers'],
    ['NextAuth custom page, one segment down', '/api/auth/signin/github'],
    ['Django', '/accounts/login/'],
    ['Devise', '/users/sign_in'],
    ['Drupal', '/user/login'],
    ['Laravel or Supabase', '/auth/login'],
    ['a locale prefix', '/en/login'],
    ['capital letters', '/Login'],
    ['capital letters in a nested path', '/Accounts/LOGIN/'],
    ['the /account/login of a site', '/account/login'],
  ])('reports a redirect to the %s sign-in page (%s) as a login redirect', (_stack, path) => {
    expect(classifyLanding(`${base}/members`, `${base}${path}`, defaults)).toBe('redirected-to-login');
  });

  it.each([['/dashboard'], ['/login-help'], ['/authors'], ['/logins'], ['/blog/login-tips'], ['/signing'], ['/author/login-history']])(
    'does not report a redirect to %s as a login redirect',
    (path) => {
      expect(classifyLanding(`${base}/members`, `${base}${path}`, defaults)).toBeNull();
    },
  );

  it('does not report a login page that was requested directly', () => {
    expect(classifyLanding(`${base}/login`, `${base}/login`, defaults)).toBeNull();
    expect(classifyLanding(`${base}/login?x=1`, `${base}/login`, defaults)).toBeNull();
  });

  it('uses the configured login paths instead of the defaults, as globs', () => {
    const sso = { loginPaths: ['/sso/**'] };
    expect(classifyLanding(`${base}/members`, `${base}/sso/start`, sso)).toBe('redirected-to-login');
    expect(classifyLanding(`${base}/members`, `${base}/login`, sso)).toBeNull();
  });

  it('reports no problem when the page stayed where it was sent', () => {
    expect(classifyLanding(`${base}/a?x=1#top`, `${base}/a?x=1`, defaults)).toBeNull();
    expect(classifyLanding(`${base}/old`, `${base}/new`, defaults)).toBeNull();
  });

  // Final review A11, D181: for a spec that signs in, any other path of the origin is a problem
  describe('for a page of a spec with auth (signedIn)', () => {
    const authed = { loginPaths: DEFAULT_LOGIN_PATHS, signedIn: true };

    it.each([['/session/new'], ['/sso/start'], ['/dashboard/overview']])('reports a landing on %s as redirected elsewhere', (path) => {
      expect(classifyLanding(`${base}/members`, `${base}${path}`, authed)).toBe('redirected-elsewhere');
    });

    it('keeps a login path a login redirect and another origin offsite', () => {
      expect(classifyLanding(`${base}/members`, `${base}/login`, authed)).toBe('redirected-to-login');
      expect(classifyLanding(`${base}/members`, 'http://127.0.0.2:3000/members', authed)).toBe('redirected-offsite');
    });

    it('reports nothing when the page stayed (query, fragment and trailing slash do not move it)', () => {
      expect(classifyLanding(`${base}/members?x=1#top`, `${base}/members/?y=2`, authed)).toBeNull();
    });
  });

  it('names the path asked for and the path reached in a redirected-elsewhere finding', () => {
    const f = landingFinding('redirected-elsewhere', `${base}/members?tab=2`, `${base}/sso/start?token=abc`);
    expect(f).toMatchObject({ checkId: 'page', target: 'redirected-elsewhere', severity: 'high', gating: true });
    expect(f.message).toContain('redirected to another path (/sso/start) instead of /members');
    expect(f.message).not.toContain('token');
  });
});

describe('landingFinding', () => {
  // D311: the kind is data, so a reader never parses it out of the message; the landing origin only (D178)
  it.each([
    ['redirected-to-login', 'https://app.test/login?next=%2Fa', 'https://app.test'],
    ['redirected-offsite', 'https://idp.test/authorize?client_id=1', 'https://idp.test'],
    ['redirected-elsewhere', 'https://app.test/sso/start?token=abc', 'https://app.test'],
  ])('landingFinding for %s carries details.kind and the landing origin only', (problem, landedUrl, landed) => {
    const f = landingFinding(problem as LandingProblem, 'https://app.test/a', landedUrl, {});
    expect(f.details).toEqual({ kind: problem, landed });
  });

  // Final review A13: an identity provider's landing URL carries state, nonce, client_id and redirect_uri.
  it('names the landing origin and path only, never its query or user info, for an offsite redirect', () => {
    const f = landingFinding(
      'redirected-offsite',
      `${base}/members?tab=2`,
      'https://user:pw@idp.example.com/authorize?client_id=abc&state=s3cret&nonce=n0nce&redirect_uri=http%3A%2F%2F127.0.0.1%3A3000%2Fcb',
    );
    expect(f).toMatchObject({ checkId: 'page', target: 'redirected-offsite', severity: 'high', gating: true });
    expect(f.message).toBe(
      'Page was redirected to another origin (https://idp.example.com) and not checked there: http://127.0.0.1:3000/members landed on https://idp.example.com/authorize',
    );
  });

  // 2.3 #3: a canonical http to https redirect gates every page; the message must say the cure is the baseURL
  it.each([
    ['http to https with another port', 'http://127.0.0.1:3000/members', 'https://127.0.0.1:3443/members', 'https://127.0.0.1:3443'],
    ['adding www.', 'https://example.com/pricing', 'https://www.example.com/pricing', 'https://www.example.com'],
  ])('tells the reader to set baseURL when the same site answers under another origin (%s)', (_name, requested, landed, origin) => {
    const f = landingFinding('redirected-offsite', requested, landed);
    expect(f.message).toContain(`(the same site under another scheme or www.: set baseURL to ${origin})`);
    expect(f.message).toContain(`landed on ${landed}`);
  });

  // Mcore1 m4: advising `baseURL: http://x` after an https to http redirect would send http.headers in clear text (D198)
  it('advises no http baseURL after a downgrade, and warns that it would send the headers in clear text', () => {
    const f = landingFinding('redirected-offsite', 'https://example.com/pricing', 'http://example.com/pricing');
    expect(f.message).toBe(
      'Page was redirected to another origin (http://example.com) and not checked there: https://example.com/pricing landed on http://example.com/pricing (the same site redirected from https to http; do not point the run at the http origin, which would send http.headers and http.credentials in clear text)',
    );
    expect(f.message).not.toContain('set baseURL');
  });

  it('treats an https to http move that also adds www. as a downgrade', () => {
    const f = landingFinding('redirected-offsite', 'https://example.com/a', 'http://www.example.com/a');
    expect(f.message).not.toContain('set baseURL');
    expect(f.message).toContain('redirected from https to http');
  });

  it('keeps the baseURL advice for an http to https upgrade', () => {
    const f = landingFinding('redirected-offsite', 'http://example.com/pricing', 'https://example.com/pricing');
    expect(f.message).toContain('(the same site under another scheme or www.: set baseURL to https://example.com)');
  });

  it('keeps the baseURL advice when the scheme stays (www. added)', () => {
    const f = landingFinding('redirected-offsite', 'http://example.com/a', 'http://www.example.com/a');
    expect(f.message).toContain('(the same site under another scheme or www.: set baseURL to http://www.example.com)');
  });

  // in a crawl the origin comes from the start URL, so `baseURL` is not the cure
  it.each([
    ['an upgrade', 'http://example.com/a', 'https://example.com/a', 'https://example.com'],
    ['www. added', 'https://example.com/a', 'https://www.example.com/a', 'https://www.example.com'],
  ])('names the start URL, not baseURL, in a crawl (%s)', (_name, requested, landed, origin) => {
    const f = landingFinding('redirected-offsite', requested, landed, { crawl: true });
    expect(f.message).toContain(`(the same site under another scheme or www.: start the crawl at ${origin})`);
    expect(f.message).not.toContain('baseURL');
  });

  it('gives the downgrade wording, not an http start URL, in a crawl', () => {
    const f = landingFinding('redirected-offsite', 'https://example.com/a', 'http://example.com/a', { crawl: true });
    expect(f.message).toContain('(the same site redirected from https to http; do not point the run at the http origin, which would send http.headers and http.credentials in clear text)');
    expect(f.message).not.toContain('start the crawl at');
    expect(f.message).not.toContain('baseURL');
  });

  it('gives no baseURL hint when the page landed on an unrelated origin', () => {
    const f = landingFinding('redirected-offsite', `${base}/members`, 'https://idp.example.com/authorize');
    expect(f.message).not.toContain('set baseURL');
  });

  it('names the landing path only for a login redirect (the message already did)', () => {
    const f = landingFinding('redirected-to-login', `${base}/members`, `${base}/login?next=%2Fmembers&token=abc`);
    expect(f.message).toContain('redirected to the login page (/login)');
    expect(f.message).not.toContain('token');
  });

  const SENT_TO_LOGIN =
    'Page was redirected to the login page (/login) and not checked there: the page needs a sign-in the run does not have (give the spec an auth state, or refresh the saved one if it expired)';

  it('names the command that signs in again when the state has no setup script', () => {
    const f = landingFinding('redirected-to-login', `${base}/members`, `${base}/login`, { signInAgain: 'user' });
    expect(f.message).toBe(`${SENT_TO_LOGIN}. Run smokejumper auth from-chrome user to sign in again.`);
    expect(f).toMatchObject({ checkId: 'page', target: 'redirected-to-login', severity: 'high', gating: true });
  });

  it('keeps the message it had without signInAgain (control)', () => {
    expect(landingFinding('redirected-to-login', `${base}/members`, `${base}/login`).message).toBe(SENT_TO_LOGIN);
  });

  // a name is a config key, which may hold anything: it must stay one line in a terminal and a CI log
  it('keeps a name with a newline on the one line of the message', () => {
    const f = landingFinding('redirected-to-login', `${base}/members`, `${base}/login`, { signInAgain: 'a\n::error::b' });
    expect(f.message).toBe(`${SENT_TO_LOGIN}. Run smokejumper auth from-chrome a ::error::b to sign in again.`);
  });

  it.each([
    ['redirected-offsite', 'https://idp.example.com/authorize'],
    ['redirected-elsewhere', `${base}/sso/start`],
  ] as const)('adds no sentence to %s', (problem, landed) => {
    const f = landingFinding(problem, `${base}/members`, landed, { signInAgain: 'user' });
    expect(f.message).toContain('not checked there');
    expect(f.message).not.toContain('smokejumper auth');
  });
});

describe('isSameSiteMove', () => {
  it.each([
    ['http to https', 'http://example.com/', 'https://example.com/'],
    ['https to http', 'https://example.com/', 'http://example.com/'],
    ['adding www.', 'https://example.com/', 'https://www.example.com/'],
    ['dropping www.', 'https://www.example.com/', 'https://example.com/'],
    ['http to https together with www.', 'http://example.com/', 'https://www.example.com/'],
    ['http to https with an explicit dev port', 'http://localhost:3000/', 'https://localhost:3443/'],
    ['www. under a different case', 'https://Example.com/', 'https://WWW.example.com/'],
  ])('accepts %s', (_name, from, to) => {
    expect(isSameSiteMove(from, to)).toBe(true);
  });

  it.each([
    ['another host', 'https://example.com/', 'https://example.org/'],
    ['a subdomain other than www', 'https://example.com/', 'https://app.example.com/'],
    ['a host that only ends in www', 'https://example.com/', 'https://awww.example.com/'],
    ['a host that contains the name with a prefix', 'https://example.com/', 'https://www.example.com.evil.test/'],
    ['another port on the same scheme', 'http://localhost:3000/', 'http://localhost:3001/'],
    ['a different host and a different scheme', 'http://example.com/', 'https://example.org/'],
    ['a non-web scheme', 'http://example.com/', 'ftp://example.com/'],
    ['the very same origin', 'https://example.com/a', 'https://example.com/b'],
  ])('refuses %s', (_name, from, to) => {
    expect(isSameSiteMove(from, to)).toBe(false);
  });
});

describe('isSignInAddress', () => {
  it.each([
    '/login',
    '/log-in/',
    '/users/sign_in',
    '/Sign-In/',
    '/signup',
    '/sign-up',
    '/account/sign_up',
    '/register',
    '/register/company',
    '/sso/start',
    '/oauth/github',
    '/oauth2/authorize',
    '/docs/auth',
    '/login.html',
    '/register.php?next=%2Fhome',
    '/#/auth/login',
    '/app#!/register',
  ])('takes %s for a page where a visitor signs in or up', (path) => {
    expect(isSignInAddress(`${base}${path}`, DEFAULT_LOGIN_PATHS)).toBe(true);
  });

  it.each([
    '/',
    '/docs/authentication-guide',
    '/authors',
    '/blog/how-to-sign-in',
    '/registered-users',
    '/design/login-form',
    '/about?next=/login',
    '/guide#login',
  ])('does not take %s for one', (path) => {
    expect(isSignInAddress(`${base}${path}`, DEFAULT_LOGIN_PATHS)).toBe(false);
  });

  it('takes a path the config lists, and only then', () => {
    expect(isSignInAddress(`${base}/members/enter`, ['/members/*'])).toBe(true);
    expect(isSignInAddress(`${base}/members/enter`, DEFAULT_LOGIN_PATHS)).toBe(false);
  });
});

describe('the login redirect of a crawl that uses no sign-in of the config', () => {
  const found = (crawlSignIns?: string[]) => landingFinding('redirected-to-login', `${base}/`, `${base}/login`, { crawl: true, ...(crawlSignIns ? { crawlSignIns } : {}) });

  it.each([
    ['one sign-in', ['user'], '(set crawl.auth: user in the config)'],
    ['two sign-ins', ['admin', 'user'], '(set crawl.auth in the config to one of: admin, user)'],
    ['none', undefined, '(give the spec an auth state, or refresh the saved one if it expired)'],
  ])('names the setting when the config has %s', (_what, names, says) => {
    expect(found(names).message).toBe(`Page was redirected to the login page (/login) and not checked there: the page needs a sign-in the run does not have ${says}`);
  });

  it('is the same finding, whatever it advises', () => {
    const { message: _a, ...withName } = found(['user']);
    const { message: _b, ...without } = found();
    expect(withName).toEqual(without);
  });
});
