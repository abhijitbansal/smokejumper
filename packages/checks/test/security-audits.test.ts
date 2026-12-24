import { describe, expect, it } from 'vitest';
import { fc, it as prop } from '@fast-check/vitest';
import { capText } from '@smokejumper/core';
import {
  auditCookies,
  auditCors,
  auditDisclosure,
  auditDocumentHeaders,
  corsFacts,
  disclosedHeaders,
  documentFacts,
  isSessionCookieName,
  MAX_SHOWN_HOST_CHARS,
  parseSetCookie,
  SAME_ORIGIN,
  type CookieFacts,
  type CorsFacts,
  type HeaderEntry,
  type SecurityIssue,
} from '../src/security-audits';

const h = (pairs: Record<string, string>): HeaderEntry[] => Object.entries(pairs).map(([name, value]) => ({ name, value }));
const FULL = {
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=63072000',
};
const PAGE = { isHttps: true, devServer: false, metaCsp: false, metaReferrer: false };
const targets = (issues: SecurityIssue[]): string[] => issues.map((i) => i.target);

describe('missing-headers', () => {
  it.each([
    ['every header present', FULL, PAGE, []],
    ['no header at all, https', {}, PAGE, ['content-security-policy', 'frame-protection', 'x-content-type-options', 'strict-transport-security', 'referrer-policy']],
    ['no header at all, http', {}, { ...PAGE, isHttps: false }, ['content-security-policy', 'frame-protection', 'x-content-type-options', 'referrer-policy']],
    ['a dev server skips CSP and HSTS', {}, { ...PAGE, devServer: true }, ['frame-protection', 'x-content-type-options', 'referrer-policy']],
    ['a meta CSP counts for the CSP, not for frame-ancestors', { ...FULL, 'Content-Security-Policy': undefined }, { ...PAGE, metaCsp: true }, ['frame-protection']],
    ['X-Frame-Options stands in for frame-ancestors', { ...FULL, 'Content-Security-Policy': "default-src 'self'", 'X-Frame-Options': 'DENY' }, PAGE, []],
    ['a CSP without frame-ancestors and no X-Frame-Options', { ...FULL, 'Content-Security-Policy': "default-src 'self'" }, PAGE, ['frame-protection']],
    ['frame-ancestors as the first directive, in another case', { ...FULL, 'Content-Security-Policy': "Frame-Ancestors 'self'" }, PAGE, []],
    ['frame-ancestors only inside another value', { ...FULL, 'Content-Security-Policy': 'report-uri /frame-ancestors' }, PAGE, ['frame-protection']],
    ['an empty CSP is no CSP', { ...FULL, 'Content-Security-Policy': '', 'X-Frame-Options': 'DENY' }, PAGE, ['content-security-policy']],
    ['a report-only CSP is not a CSP', { ...FULL, 'Content-Security-Policy': undefined, 'Content-Security-Policy-Report-Only': "default-src 'self'; frame-ancestors 'none'" }, PAGE, ['content-security-policy', 'frame-protection']],
    ['nosniff in another case with spaces', { ...FULL, 'X-Content-Type-Options': ' NoSniff ' }, PAGE, []],
    ['nosniff sent twice and joined, which a browser reads by its first item', { ...FULL, 'X-Content-Type-Options': 'nosniff, nosniff' }, PAGE, []],
    ['X-Content-Type-Options with another value', { ...FULL, 'X-Content-Type-Options': 'sniff' }, PAGE, ['x-content-type-options']],
    ['a meta referrer counts', { ...FULL, 'Referrer-Policy': undefined }, { ...PAGE, metaReferrer: true }, []],
    ['lower-case header names', Object.fromEntries(Object.entries(FULL).map(([k, v]) => [k.toLowerCase(), v])), PAGE, []],
  ])('%s', (_name, headers, page, expected) => {
    const present = Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== undefined)) as Record<string, string>;
    const issues = auditDocumentHeaders(documentFacts(h(present)), page);
    expect(targets(issues)).toEqual(expected);
    expect(issues.every((i) => i.ruleId === 'missing-headers' && i.severity === 'low' && i.subject === i.target)).toBe(true);
  });

  it('a frame-ancestors in the second of two CSP headers counts', () => {
    const headers: HeaderEntry[] = [
      { name: 'Content-Security-Policy', value: "default-src 'self'" },
      { name: 'content-security-policy', value: "frame-ancestors 'none'" },
    ];
    expect(targets(auditDocumentHeaders(documentFacts(headers), { ...PAGE, isHttps: false }))).toEqual(['x-content-type-options', 'referrer-policy']);
  });

  it('says which header is missing', () => {
    expect(auditDocumentHeaders(documentFacts([]), PAGE).map((i) => i.message)).toEqual([
      'missing-headers: the document response has no Content-Security-Policy',
      'missing-headers: the document response has no clickjacking protection (frame-ancestors in the Content-Security-Policy, or X-Frame-Options)',
      'missing-headers: the document response has no X-Content-Type-Options: nosniff',
      'missing-headers: the document response has no Strict-Transport-Security',
      'missing-headers: the document response has no Referrer-Policy',
    ]);
  });
});

describe('parseSetCookie', () => {
  it.each([
    ['sid=v; Path=/', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: false, tokenLike: false }],
    ['sid=v; Secure; HttpOnly; SameSite=Lax', { name: 'sid', secure: true, httpOnly: true, sameSite: true, deletes: false, tokenLike: false }],
    ['SID=v; secure; httponly; samesite=strict', { name: 'SID', secure: true, httpOnly: true, sameSite: true, deletes: false, tokenLike: false }],
    ['sid=; Max-Age=0', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: true, tokenLike: false }],
    ['sid=v; Max-Age=-1', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: true, tokenLike: false }],
    ['sid=v; Max-Age=60', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: false, tokenLike: false }],
    ['sid=', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: true, tokenLike: false }],
    ['note=a=b; Path=/', { name: 'note', secure: false, httpOnly: false, sameSite: false, deletes: false, tokenLike: false }],
    ['=v', null],
    ['', null],
    ['nameless-value; Path=/', null],
    // a date in the past deletes too, as frameworks do it; Max-Age wins over it
    ['sid=deleted; Expires=Thu, 01 Jan 1970 00:00:00 GMT', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: true, tokenLike: false }],
    ['sid=deleted; expires=Thu, 01-Jan-1970 00:00:01 GMT', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: true, tokenLike: false }],
    ['sid=v; Expires=Fri, 01 Jan 2100 00:00:00 GMT', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: false, tokenLike: false }],
    ['sid=v; Expires=not a date', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: false, tokenLike: false }],
    ['sid=v; Max-Age=60; Expires=Thu, 01 Jan 1970 00:00:00 GMT', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: false, tokenLike: false }],
    // a browser ignores a SameSite it does not know
    ['sid=v; SameSite=bogus', { name: 'sid', secure: false, httpOnly: false, sameSite: false, deletes: false, tokenLike: false }],
    ['sid=v; SameSite=None', { name: 'sid', secure: false, httpOnly: false, sameSite: true, deletes: false, tokenLike: false }],
  ])('parseSetCookie(%j)', (line, facts) => {
    expect(parseSetCookie(line)).toEqual(facts);
  });
});

// built from parts, so no committed file holds a secret-shaped string
describe('parseSetCookie: whether the value looks like a sign-in token', () => {
  it.each([
    ['a JWT', ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiIxIn0', 'c2lnbmF0dXJl'].join('.'), true],
    ['a signed value of Express', `s%3A${'Ab3'.repeat(8)}.${'xY9'.repeat(14)}`, true],
    ['32 hex characters', '0f'.repeat(16), true],
    ['31 hex characters', '0f'.repeat(15) + '0', false],
    ['32 characters of base64 with both cases and digits', 'aB3x'.repeat(8), true],
    ['the same in quotes', `"${'aB3x'.repeat(8)}"`, true],
    ['32 letters of one case that are no hex digits', 'ghij'.repeat(8), false],
    ['a UUID', '123e4567-e89b-12d3-a456-426614174000', false],
    ['an analytics id', 'GA1.1.1234567890.1700000000', false],
    ['a theme', 'dark', false],
    ['consent kept as JSON', '%7B%22necessary%22%3Atrue%2C%22analytics%22%3Afalse%7D', false],
    ['a value that cannot be decoded', '%E0%A4%A', false],
  ])('%s', (_name, value, tokenLike) => {
    expect(parseSetCookie(`c=${value}; Path=/`)?.tokenLike).toBe(tokenLike);
  });
});

describe('isSessionCookieName', () => {
  it.each([
    ['session', true], ['JSESSIONID', true], ['next-auth.session-token', true], ['auth', true], ['id_token', true], ['jwt', true],
    ['sid', true], ['connect.sid', true], ['PHPSESSID', true], ['SID', true],
    ['sidebar_state', false], ['theme', false], ['inside', false], ['locale', false],
    ['csrftoken', false], ['XSRF-TOKEN', false], ['_csrf', false],
    ['authToken', true], ['__Secure-authjs.session-token', true], ['refreshtoken', true], ['oauth_state', true], ['userSid', true], ['sso', true],
    ['author_name', false], ['authorName', false], ['tokenizer_pref', false], ['obsidian_theme', false],
  ])('isSessionCookieName(%j) is %j', (name, expected) => {
    expect(isSessionCookieName(name)).toBe(expected);
  });
});

const cookie = (name: string, flags: Partial<CookieFacts> = {}): CookieFacts => ({ name, secure: false, httpOnly: false, sameSite: false, deletes: false, tokenLike: false, ...flags });
/** A cookie that is read for its value, whatever its name. */
const holdingToken = (name: string): CookieFacts => cookie(name, { tokenLike: true });

describe('cookie-flags', () => {
  it.each([
    ['a session cookie with no flag, https', [cookie('sid')], true, [['sid', ['Secure', 'HttpOnly', 'SameSite']]]],
    ['the same on http: Secure is not asked', [cookie('sid')], false, [['sid', ['HttpOnly', 'SameSite']]]],
    ['a session cookie with every flag', [cookie('sid', { secure: true, httpOnly: true, sameSite: true })], true, []],
    ['a cookie that is no sign-in is asked for nothing', [cookie('theme')], true, []],
    ['a cookie whose value is a token lacks only Secure', [holdingToken('visitor')], true, [['visitor', ['Secure']]]],
    ['the same on http', [holdingToken('visitor')], false, []],
    ['a CSRF cookie is no sign-in, whatever it holds', [holdingToken('XSRF-TOKEN')], true, []],
    ...['remember_me', 'rememberMe', 'login', 'wordpress_logged_in_1a2b', '.ASPXAUTH', 'signed_in', 'user_credentials', 'identity'].map(
      (name): [string, CookieFacts[], boolean, unknown[]] => [`the sign-in name ${name} lacks only Secure`, [cookie(name)], true, [[name, ['Secure']]]],
    ),
    ...['blog_info', 'design_insights', 'catalog_in_view'].map((name): [string, CookieFacts[], boolean, unknown[]] => [`${name} names no sign-in`, [cookie(name)], true, []]),
    ['a cookie being deleted', [cookie('sid', { deletes: true })], true, []],
    ['the same cookie set twice is one finding, with the flags missing on either', [cookie('sid', { httpOnly: true }), cookie('sid', { sameSite: true })], false, [['sid', ['HttpOnly', 'SameSite']]]],
  ])('%s', (_name, cookies, isHttps, expected) => {
    const issues = auditCookies(cookies, isHttps);
    expect(issues.map((i) => [i.target, i.extra?.missing])).toEqual(expected);
    expect(issues.every((i) => i.ruleId === 'cookie-flags' && i.severity === 'medium' && i.subject === i.target)).toBe(true);
  });

  // a load balancer or a CDN sets these: the app cannot change their flags
  it.each(['AWSALB', 'AWSALBCORS', 'AWSALBTG', 'AWSELB', 'AWSALBAPP-0', 'ARRAffinity', 'ARRAffinitySameSite', 'ApplicationGatewayAffinityCORS', 'GCLB', '__cf_bm', '_cfuvid', 'cf_clearance'])(
    'reports nothing for %s',
    (name) => {
      expect(auditCookies([cookie(name)], true)).toEqual([]);
    },
  );

  it('names the cookie and the flags, in order', () => {
    expect(auditCookies([cookie('sid')], true)[0]?.message).toBe('cookie-flags: the cookie "sid" is set without Secure, HttpOnly and SameSite');
  });

  it('shows a name of 80 characters whole and cuts one of 81, saying how many it left out', () => {
    expect(auditCookies([holdingToken('a'.repeat(80))], true).map((i) => i.target)).toEqual(['a'.repeat(80)]);
    const [cut] = auditCookies([holdingToken('a'.repeat(100))], true);
    expect(cut?.target).toMatch(/^a{80}…\[\+20 characters #[0-9a-f]{8}\]$/);
    // a suppression that spells the whole name no longer matches the target
    expect(cut?.target).not.toBe('a'.repeat(100));
    expect(cut?.subject).toBe(cut?.target);
  });

  // a secret used as a name is cut after it is masked: cut first, its shape is gone and what is left prints
  it('masks a fine-grained GitHub token that is the name of the cookie, whose cut would fall inside it', () => {
    const name = 'github' + '_pat_' + 'A1b2C3d4'.repeat(10) + 'Xy'; // 11 + 82 characters
    const [issue] = auditCookies([holdingToken(name)], true);
    expect(issue?.message).toBe('cookie-flags: the cookie "gith…REDACTED" is set without Secure');
    expect(issue?.target).toBe('gith…REDACTED');
  });

  it('masks a GitHub token that is the name of the cookie, though it is shorter than the cut', () => {
    const [issue] = auditCookies([holdingToken('gh' + 'p_' + 'a1B2'.repeat(9))], true);
    expect(issue?.message).toBe('cookie-flags: the cookie "ghp_…REDACTED" is set without Secure');
  });

  it('masks a JWT that is the name of the cookie, whose cut would fall in its payload', () => {
    const jwt = ['eyJ' + 'hbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJ' + 'zdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('.');
    expect(jwt.length).toBeGreaterThan(110);
    const [issue] = auditCookies([holdingToken(jwt)], true);
    expect(issue?.message).toBe('cookie-flags: the cookie "eyJh…REDACTED" is set without Secure');
  });
});

describe('open-cors', () => {
  it.each([
    ['* with credentials', { allowOrigin: '*', allowCredentials: 'true' }, ['same-origin']],
    ['* with credentials, other case', { allowOrigin: ' * ', allowCredentials: 'TRUE' }, ['same-origin']],
    ['* without credentials (a static asset)', { allowOrigin: '*', allowCredentials: null }, []],
    ['* with credentials: false', { allowOrigin: '*', allowCredentials: 'false' }, []],
    ['a named origin with credentials (an allow-list)', { allowOrigin: 'https://app.example.test', allowCredentials: 'true' }, []],
  ])('%s', (_name, facts, expected) => {
    const issues = auditCors([{ subject: 'same-origin', path: '/api/me', ...facts }]);
    expect(targets(issues)).toEqual(expected);
    expect(issues.every((i) => i.ruleId === 'open-cors' && i.severity === 'medium' && i.subject === i.target)).toBe(true);
  });

  // one origin is one server setting, however many of its paths answer so
  it('is one finding per origin, with a count and the first path', () => {
    const open = (subject: string, path: string) => ({ subject, path, allowOrigin: '*', allowCredentials: 'true' });
    const responses = [open('same-origin', '/api/users/2'), open('same-origin', '/api/users/1'), open('same-origin', '/api/users/2'), open('api.test', '/v1/x')];
    for (const order of [responses, [...responses].reverse()]) {
      expect(auditCors(order).map((i) => [i.target, i.message]).sort()).toEqual([
        ['api.test', 'open-cors: api.test/v1/x answers Access-Control-Allow-Origin: * together with Access-Control-Allow-Credentials: true'],
        [
          'same-origin',
          'open-cors: 2 paths of this origin, for example /api/users/1, answer Access-Control-Allow-Origin: * together with Access-Control-Allow-Credentials: true',
        ],
      ]);
    }
  });

  it.each([
    ['the two CORS values', { 'Access-Control-Allow-Origin': '*', 'ACCESS-CONTROL-ALLOW-CREDENTIALS': 'true' }, { subject: 'api.test', path: '/a', allowOrigin: '*', allowCredentials: 'true' }],
    ['no credentials header', { 'access-control-allow-origin': '*' }, { subject: 'api.test', path: '/a', allowOrigin: '*', allowCredentials: null }],
    ['no Access-Control-Allow-Origin', { 'Access-Control-Allow-Credentials': 'true' }, null],
  ])('corsFacts keeps %s', (_name, headers, expected) => {
    expect(corsFacts(h(headers as Record<string, string>), 'api.test', '/a')).toEqual(expected);
  });

  // a host is the page's choice: it is cut by capText, like every other host an issue shows (D291)
  it.each([
    ['at the limit', 'h'.repeat(MAX_SHOWN_HOST_CHARS), 'h'.repeat(MAX_SHOWN_HOST_CHARS)],
    ['over the limit', 'h'.repeat(MAX_SHOWN_HOST_CHARS + 1), capText('h'.repeat(MAX_SHOWN_HOST_CHARS + 1), MAX_SHOWN_HOST_CHARS)],
  ])('corsFacts shows a host %s as capText does', (_name, host, expected) => {
    const facts = corsFacts(h({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Credentials': 'true' }), host, '/a');
    expect(facts?.subject).toBe(expected);
    expect(auditCors([facts as CorsFacts])[0]?.target).toBe(expected);
  });

  it('corsFacts keeps the same-origin subject whole', () => {
    expect(corsFacts(h({ 'Access-Control-Allow-Origin': '*' }), SAME_ORIGIN, '/a')?.subject).toBe(SAME_ORIGIN);
  });
});

describe('server-disclosure', () => {
  it.each([
    [{ 'X-Powered-By': 'Express' }, ['x-powered-by']],
    [{ Server: 'nginx/1.25.3' }, ['server']],
    [{ Server: 'cloudflare' }, []],
    [{ Server: 'HTTP/2' }, []],
    [{ Server: 'Microsoft-IIS/10.0', 'X-AspNet-Version': '4.0.30319', 'X-Powered-By': 'ASP.NET' }, ['server', 'x-aspnet-version', 'x-powered-by']],
    [{ 'Content-Type': 'text/html; charset=utf-8', Date: 'Tue, 15 Dec 2026 10:00:00 GMT' }, []],
  ])('disclosedHeaders(%j)', (headers, expected) => {
    expect(disclosedHeaders(h(headers as unknown as Record<string, string>)).sort()).toEqual(expected);
  });

  // the site chooses the header: a run of digits with no dot must be read once (a quadratic read takes minutes)
  it('reads a Server header of 400,000 digits in linear time', () => {
    expect(disclosedHeaders(h({ Server: '1'.repeat(400_000) }))).toEqual([]);
  });

  it('is one info finding per header name and never quotes a value', () => {
    const issues = auditDisclosure(new Set(['server', 'x-powered-by']));
    expect(issues.map((i) => [i.target, i.severity, i.message])).toEqual([
      ['server', 'info', 'server-disclosure: responses carry a Server header with a version number'],
      ['x-powered-by', 'info', 'server-disclosure: responses carry an X-Powered-By header'],
    ]);
  });
});

describe('a header or cookie value', () => {
  prop.prop([fc.stringMatching(/^[a-z0-9]{8,24}$/).map((s) => `q9${s}`)])('never reaches a message, a target or a subject', (value) => {
    const line = parseSetCookie(`sid=${value}; Path=/`)!;
    const issues = [
      ...auditCookies([line], true),
      ...auditDisclosure(new Set(disclosedHeaders(h({ 'X-Powered-By': value, Server: `${value}/1.2` })))),
      ...auditCors([corsFacts(h({ 'Access-Control-Allow-Origin': value }), 'same-origin', '/a')!]),
      ...auditDocumentHeaders(documentFacts(h({ 'Content-Security-Policy': value, 'X-Content-Type-Options': value })), PAGE),
    ];
    expect(issues.length).toBeGreaterThanOrEqual(3); // positive control: the values were read
    for (const issue of issues) for (const text of [issue.message, issue.target, issue.subject]) expect(text).not.toContain(value);
  });
});
