import { describe, expect, it } from 'vitest';
import type { SecurityIssue } from '../src/security-audits';
import { auditMixedContent, auditPageText, auditRequestUrls, MAX_CONSOLE_MESSAGES, MAX_SCANNED_HTML_CHARS, type MixedFacts } from '../src/security-content';

// every secret-shaped string is built from parts, so no committed file holds one
const jwt = ['eyJ' + 'a'.repeat(12), 'eyJ' + 'b'.repeat(12), 'c'.repeat(12)].join('.');
const value = 'fixturevalue' + '0123456789'; // 22 token characters, not a secret shape
const aws = 'AK' + 'IA' + 'A1B2C3D4E5F6G7H8';
const pem = (word: string): string => [`-----BEGIN`, word, 'KEY-----'].join(' ');
const PAGE_TRIGGERS = [
  `${pem('RSA PRIVATE')}\n${'MIIB'.repeat(12)}\n${pem('RSA PRIVATE').replace('BEGIN', 'END')}`,
  aws,
  'gh' + 'p_' + 'a1B2'.repeat(9),
  'sk' + '_live_' + 'a1B2'.repeat(6),
  'xo' + 'xb-' + '1234567890-abcdefghij',
  'AI' + 'za' + 'a1B2_'.repeat(7),
];

const scope = { pageOrigin: 'https://app.example.test', apiOrigins: ['https://api.example.test'] };
const targets = (issues: SecurityIssue[]): string[] => issues.map((i) => i.target);
const texts = (i: SecurityIssue): string[] => [i.message, i.target, i.subject];

describe('secret-in-url', () => {
  it.each([
    ['a credential parameter to a third party', [`https://maps.example.test/pixel?api_key=${value}`], ['maps.example.test api_key']],
    ['the same parameter to the page origin', [`https://app.example.test/a?api_key=${value}`], []],
    ['the same parameter to an apiOrigins host', [`https://api.example.test/a?api_key=${value}`], []],
    ['a value of 15 characters', [`https://maps.example.test/p?api_key=${value.slice(0, 15)}`], []],
    ['a value of exactly 16 characters', [`https://maps.example.test/p?api_key=${value.slice(0, 16)}`], ['maps.example.test api_key']],
    ['an empty value', ['https://maps.example.test/p?api_key='], []],
    ['a search phrase under a name with "key" in it', ['https://search.example.test/?keyword=red+running+shoes+size+ten'], []],
    ['code and state to a third party', [`https://idp.example.test/cb?code=${value}&state=${value}`], []],
    ['a harmless name', [`https://maps.example.test/p?page=${value}`], []],
    ['a JWT under a harmless name, third party', [`https://t.example.test/t?data=${jwt}`], ['t.example.test data']],
    ['a JWT to the page origin', [`https://app.example.test/t?data=${jwt}`], ['app.example.test data']],
    // a path secret has no parameter name, so its target must be one that no parameter name can give
    ['a JWT in the path', [`https://t.example.test/v/${jwt}/x`], ['t.example.test/jwt']],
    ['a JWT as code on the redirect back to the app', [`https://app.example.test/cb?code=${jwt}&state=${jwt}`], []],
    ['a JWT as code to a third party', [`https://idp.example.test/cb?code=${jwt}`], ['idp.example.test code']],
    ['a port is part of the host', [`http://127.0.0.1:4173/p?api_key=${value}`], ['127.0.0.1:4173 api_key']],
    ['the same URL twice is one finding', [`https://maps.example.test/p?api_key=${value}`, `https://maps.example.test/q?api_key=${value}`], ['maps.example.test api_key']],
    ['a URL that does not parse', ['http://[bad', 'not a url'], []],
    ['a URL that is not sent anywhere', [`data:text/plain,${jwt}`], []],
  ])('%s', (_name, urls, expected) => {
    const issues = auditRequestUrls(urls, scope);
    expect(targets(issues)).toEqual(expected);
    expect(issues.every((i) => i.ruleId === 'secret-in-url' && i.severity === 'high')).toBe(true);
    for (const i of issues) for (const text of texts(i)) {
      expect(text).not.toContain(value.slice(0, 16));
      expect(text).not.toContain(jwt.slice(0, 5));
    }
  });

  // public by design, or a name that only holds a credential word as a part: each goes to another origin
  const stripePublic = 'pk' + '_live_' + 'a1B2'.repeat(6);
  const google = PAGE_TRIGGERS[5] as string;
  const signed = `X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${aws}%2F20261216%2Fus-east-1%2Fs3&X-Amz-Date=20261216T000000Z&X-Amz-Signature=${value}${value}`;
  it.each([
    ['a Google Maps browser key', `https://maps.googleapis.com/maps/api/js?key=${google}`],
    ['a Google browser key to the YouTube player', `https://www.youtube.com/youtubei/v1/player?key=${google}`],
    ['a Google browser key to reCAPTCHA', `https://www.recaptcha.net/recaptcha/api2/reload?k=x&key=${google}`],
    ['a Firebase web key to the sign-in frame', `https://shop.firebaseapp.com/__/auth/iframe?apiKey=${google}`],
    ['a Sentry public key',`https://o1.ingest.example.test/api/1/envelope/?sentry_key=${value}&sentry_version=7`],
    ['a PKCE challenge and a nonce', `https://idp.example.test/authorize?code_challenge=${value}&nonce=${value}&state=${value}`],
    ['an ID token hint sent back to the app', `https://app.example.test/logout?id_token_hint=${value}`],
    // an analytics or chat service names its own visit this way: `session` alone says nothing of who is signed in (D456)
    ['a parameter named session alone', `https://stats.example.test/collect?session=${value}`],
    ['the same with another case and a separator before it', `https://stats.example.test/collect?_Session=${value}`],
    ['a Mapbox public token sent to Mapbox', `https://api.mapbox.com/v4/x.json?access_token=pk.eyJ${value}.${value}`],
    ['a Mapbox public token sent to a tile host', `https://a.tiles.mapbox.com/v4/x.png?access_token=pk.eyJ${value}.${value}`],
    ['a PostHog project key', `https://eu.i.posthog.test/decide?api_key=phc_${value}`],
    ['a Stripe publishable live key',`https://api.stripe.test/v1/x?key=${stripePublic}`],
    ['a Stripe publishable test key', `https://api.stripe.test/v1/x?key=${stripePublic.replace('live', 'test')}`],
    ['a presigned S3 image', `https://bucket.s3.example.test/a.png?${signed}`],
    ['a presigned S3 image with a session token', `https://bucket.s3.example.test/a.png?${signed}&X-Amz-Security-Token=${value}${value}`],
    ['a presigned Google Storage image', `https://storage.example.test/a.png?X-Goog-Signature=${value}&X-Goog-Credential=x`],
    ['a signed CloudFront URL', `https://cdn.example.test/a.png?Expires=1&Signature=${value}&Key-Pair-Id=${value}`],
    ['an Azure shared access signature', `https://blob.example.test/a.png?sv=2024-01-01&sig=${value}`],
    ['a page token and an idempotency key', `https://api.third.test/list?pageToken=${value}&next_page_token=${value}&idempotency_key=${value}`],
    ['author, design, keyword and monkey', `https://cms.example.test/p?author=christopher-williams&design=minimal-dark-theme-2026&keyword=internationalization&monkey=${value}&assignment=${value}`],
  ])('does not report %s', (_name, url) => {
    expect(auditRequestUrls([url], scope)).toEqual([]);
  });

  it('reports a secret of a known shape under a parameter named session', () => {
    expect(targets(auditRequestUrls([`https://third.example.test/p?session=${jwt}`], scope))).toEqual(['third.example.test session']);
  });

  it.each(['token', 'access_token', 'accessToken', 'client_secret', 'apikey', 'apiKey', 'x-api-key', 'sessionid', 'session_id', 'sessionToken', 'user[password]', 'sig', 'key'])(
    'reports a long value under %s',
    (name) => {
      expect(targets(auditRequestUrls([`https://third.example.test/p?${name}=${value}`], scope))).toEqual([`third.example.test ${name}`]);
    },
  );

  // an allow list exempts a value for what it is, never a parameter for its name: a known secret shape is reported
  const github = PAGE_TRIGGERS[2] as string;
  const stripe = PAGE_TRIGGERS[3] as string;
  it.each([
    ['as the signature of an Azure-looking URL', `https://t.example.test/p?sv=1&sig=${github}`, ['t.example.test sig']],
    ['beside a signature that is too short to be one', `https://t.example.test/p?x-amz-signature=1&x-amz-note=${stripe}`, ['t.example.test x-amz-note']],
    ['as a signing parameter of a presigned URL', `https://bucket.s3.example.test/a.png?${signed}&policy=${jwt}`, ['bucket.s3.example.test policy']],
    ['as the signature itself', `https://bucket.s3.example.test/a.png?X-Goog-Signature=${github}`, ['bucket.s3.example.test X-Goog-Signature']],
    ['as an ID token hint', `https://t.example.test/p?id-token-hint=${stripe}`, ['t.example.test id-token-hint']],
    ['as a JWT in an ID token hint to another origin', `https://tracker.example.test/p?id_token_hint=${jwt}`, ['tracker.example.test id_token_hint']],
    ['as code on the redirect back to the app', `https://app.example.test/cb?code=${github}`, ['app.example.test code']],
    ['after a publishable prefix', `https://t.example.test/p?token=pk_live_x.${github}`, ['t.example.test token']],
  ])('reports a known secret shape %s', (_name, url, expected) => {
    const issues = auditRequestUrls([url], scope);
    expect(targets(issues)).toEqual(expected);
    for (const i of issues) for (const text of texts(i)) {
      expect(text).not.toContain(github.slice(4, 12));
      expect(text).not.toContain(stripe.slice(8, 16));
      expect(text).not.toContain('b'.repeat(12));
    }
  });

  it.each([
    ['an ID token hint with an opaque value', `https://idp.example.test/logout?id_token_hint=${value}`, ['idp.example.test id_token_hint']],
    ['a Mapbox public token sent elsewhere', `https://t.example.test/p?access_token=pk.eyJ${value}`, ['t.example.test access_token']],
    ['a Mapbox secret token', `https://api.mapbox.com/p?access_token=sk.eyJ${value}.${value}`, ['api.mapbox.com access_token']],
    ['a value that only starts like a publishable key', `https://t.example.test/p?token=pk_live_${value}.${value}`, ['t.example.test token']],
  ])('reports %s sent to another origin', (_name, url, expected) => {
    expect(targets(auditRequestUrls([url], scope))).toEqual(expected);
  });

  // the signature is what makes the URL, not what else is in it
  it('still reports a credential that a presigned URL carries beside its signature', () => {
    const urls = [`https://bucket.s3.example.test/a.png?${signed}&api_key=${value}`];
    expect(targets(auditRequestUrls(urls, scope))).toEqual(['bucket.s3.example.test api_key']);
  });

  it.each(PAGE_TRIGGERS.slice(1, 5).map((secret) => [secret.slice(0, 4), secret]))(
    'reports a %s… secret in a parameter or a path under a harmless name',
    (_start, secret) => {
      const issues = auditRequestUrls([`https://third.example.test/p?data=${secret}`, `https://other.example.test/v/${secret}/x`], scope);
      expect(issues.map((i) => i.subject)).toEqual(['third.example.test', 'other.example.test']);
      for (const i of issues) for (const text of texts(i)) expect(text).not.toContain(secret.slice(0, 10));
    },
  );

  // a host is cut at 260 characters, after it is masked: cut first, a token across the cut has no shape and prints
  it('masks a secret in a host before it cuts the host', () => {
    const token = 'gh' + 'p_' + 'a1b2'.repeat(9);
    const [issue] = auditRequestUrls([`https://${'a'.repeat(250)}.${token}.test/p?x=${aws}`], scope);
    expect(issue?.subject).toMatch(/^a{250}\.…\[\+18 characters #[0-9a-f]{8}\]$/);
    for (const text of texts(issue as SecurityIssue)) expect(text).not.toContain('ghp_a1b2');
  });

  it('shows a host of 260 characters whole and cuts one of 261', () => {
    const at = (length: number): SecurityIssue | undefined => auditRequestUrls([`https://${'a'.repeat(length - 5)}.test/p?x=${aws}`], scope)[0];
    expect(at(260)?.subject).toBe(`${'a'.repeat(255)}.test`);
    expect(at(261)?.subject).toMatch(/^a{256}\.tes…\[\+1 characters #[0-9a-f]{8}\]$/);
  });

  it('reports a Google key sent to a host that is not Google', () => {
    expect(targets(auditRequestUrls([`https://third.example.test/p?data=${google}`], scope))).toEqual(['third.example.test data']);
  });

  // a webhook or bot path holds its secret with no known shape and no name
  it.each([
    ['a webhook path', `https://hooks.example.test/services/T0001/B0001/${'a1B2'.repeat(6)}`, '/services/T0001/B0001/REDACTED'],
    ['a bot token segment', `https://bot.example.test/bot123456:${'AAHd-qTcv'.repeat(4)}/send`, '/REDACTED/send'],
  ])('shortens %s in the URL it shows', (_name, url, path) => {
    const [issue] = auditRequestUrls([`${url}?api_key=${value}`], scope);
    expect(issue?.message).toContain(`${path}?api_key=REDACTED)`);
  });

  // a base64url token is split by its `-` and `_` into runs too short to know
  it.each([
    ['a base64url token', '/api/webhooks/123456789012345678/aB3-dE6_gH9jK2-mN5pQ8_sT1vW4-yZ7bC0dF', '/api/webhooks/123456789012345678/REDACTED'],
    ['one of exactly 24 characters', '/t/aB3-dE6_gH9-jK2_mN5-pQ8x', '/t/REDACTED'],
  ])('drops a segment that is %s', (_name, path, shown) => {
    const [issue] = auditRequestUrls([`https://third.example.test${path}?api_key=${value}`], scope);
    expect(issue?.message).toContain(`(https://third.example.test${shown}?api_key=REDACTED)`);
  });

  it.each(['service_role_key', 'serviceKey', 'stripe_key', 'user_key', 'masterKey', 'tokens'])('reports a long value under %s', (name) => {
    expect(targets(auditRequestUrls([`https://third.example.test/p?${name}=${value}`], scope))).toEqual([`third.example.test ${name}`]);
  });

  it.each([
    ['password', 'hunter2'],
    ['passwd', 'p%40ss!word'],
    ['user[password]', 'x'],
    ['userPwd', 'correct+horse+battery'],
  ])('reports a short or punctuated value under %s', (name, secret) => {
    const [issue] = auditRequestUrls([`https://third.example.test/p?${name}=${secret}`], scope);
    expect(issue?.message).toContain(`${name}=REDACTED`);
  });

  it.each(['sort_key=created_at_descending', 'primary_key=customer-number-0042', 'reset_password=true', 'password=', 'forgot_password=1', 'max_tokens=4096'])(
    'does not report %s',
    (query) => {
      expect(auditRequestUrls([`https://third.example.test/p?${query}`], scope)).toEqual([]);
    },
  );

  it('finds a JWT with encoded dots in a path that also holds a byte that is no UTF-8', () => {
    const [issue] = auditRequestUrls([`https://t.example.test/%FF/${jwt.replaceAll('.', '%2E')}`], scope);
    expect(issue?.target).toBe('t.example.test/jwt');
    expect(issue?.message).not.toContain('b'.repeat(12));
  });

  it('keeps ids, slugs and words of a path', () => {
    const path = '/users/123e4567-e89b-12d3-a456-426614174000/internationalization/minimal-dark-theme-2026/a.png';
    expect(auditRequestUrls([`https://third.example.test${path}?api_key=${value}`], scope)[0]?.message).toContain(path);
  });

  it('says which parameter and shows the URL redacted', () => {
    expect(auditRequestUrls([`https://maps.example.test/pixel?api_key=${value}`], scope)[0]).toMatchObject({
      message: 'secret-in-url: a request to maps.example.test carries the credential parameter "api_key" (https://maps.example.test/pixel?api_key=REDACTED)',
      subject: 'maps.example.test',
    });
  });

  it('says where a JWT is, in a parameter or in the path', () => {
    const [param, path] = auditRequestUrls([`https://api.example.test/t?data=${jwt}`, `https://t.example.test/v/${jwt}/x`], scope);
    expect(param).toMatchObject({
      message: 'secret-in-url: a request to api.example.test carries a JWT eyJa…REDACTED in the parameter "data" (https://api.example.test/t?data=eyJa…REDACTED)',
      extra: { kind: 'jwt' },
    });
    expect(path).toMatchObject({
      message: 'secret-in-url: a request to t.example.test carries a JWT eyJa…REDACTED in its path (https://t.example.test/v/eyJa…REDACTED/x)',
      extra: { kind: 'jwt' },
    });
  });

  it.each([
    ['percent-encoded dots', `https://t.example.test/t?data=${jwt.replaceAll('.', '%2E')}`],
    ['percent-encoded dots in the path', `https://t.example.test/v/${jwt.replaceAll('.', '%2E')}`],
    ['the JWT as a parameter name', `https://t.example.test/t?${jwt}`],
    ['the JWT in another parameter than the credential one', `https://t.example.test/t?api_key=${value}&next=${jwt.replaceAll('.', '%2E')}`],
  ])('never prints a JWT written with %s', (_name, url) => {
    const issues = auditRequestUrls([url], scope);
    expect(issues.length).toBeGreaterThan(0); // positive control
    for (const i of issues) for (const text of texts(i)) {
      expect(text).not.toContain('a'.repeat(12));
      expect(text).not.toContain('b'.repeat(12));
      expect(text).not.toContain(value);
    }
  });
});

describe('secret-in-page', () => {
  // a Google browser key is usually meant to be in the page; a restriction on it is what protects it
  it('ranks a Google API key below the secrets that must never be in a page', () => {
    const issues = auditPageText({ html: `<p>${PAGE_TRIGGERS[5]} ${aws}</p>`, consoleTexts: [] });
    expect(issues.map((i) => [i.target, i.severity])).toEqual([
      ['aws-access-key-id', 'high'],
      ['google-api-key', 'medium'],
    ]);
  });

  it.each([
    ['an AWS key id in the HTML', { html: `<p>${aws}</p>`, consoleTexts: [] }, [['aws-access-key-id', 'secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED']]],
    ['the same in a console message', { html: '<p>ok</p>', consoleTexts: [`key ${aws}`] }, [['aws-access-key-id', 'secret-in-page: a console message holds an AWS access key id AKIA…REDACTED']]],
    ['in both: one finding, the HTML wording', { html: aws, consoleTexts: [aws] }, [['aws-access-key-id', 'secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED']]],
    ['twice in the HTML: one finding', { html: `${aws} ${aws}`, consoleTexts: [] }, [['aws-access-key-id', 'secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED']]],
    ['a publishable key and a test-mode key', { html: 'pk' + '_live_' + 'a1B2'.repeat(6) + ' ' + 'sk' + '_test_' + 'a1B2'.repeat(6), consoleTexts: [] }, []],
    ['a JWT is not a page shape', { html: jwt, consoleTexts: [jwt] }, []],
    ['a page that quotes a private key header line alone', { html: `<p>A key file starts with <code>${pem('RSA PRIVATE')}</code>.</p>`, consoleTexts: [] }, []],
    ['a documented example that a framework repeats in an inline script', { html: `<script>push("${aws}")</script>`, consoleTexts: [], ignoredText: `example: ${aws}` }, []],
    ['a documented example logged to the console', { html: '', consoleTexts: [aws], ignoredText: aws }, []],
    ['another secret beside a documented one is still reported', { html: `${aws} ${'AK' + 'IA' + 'Z9Y8X7W6V5U4T3S2'}`, consoleTexts: [], ignoredText: aws }, [['aws-access-key-id', 'secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED']]],
    ['two halves of a secret in two console messages', { html: '', consoleTexts: [aws.slice(0, 10), aws.slice(10)] }, []],
  ])('%s', (_name, sources, expected) => {
    const issues = auditPageText(sources);
    expect(issues.map((i) => [i.target, i.message])).toEqual(expected);
    expect(issues.every((i) => i.ruleId === 'secret-in-page' && i.severity === 'high' && i.subject === i.target && i.extra?.kind === i.target)).toBe(true);
  });

  it('finds each of the six page kinds, one finding per kind, in the order of SECRET_SHAPES', () => {
    expect(targets(auditPageText({ html: [...PAGE_TRIGGERS].reverse().join(' '), consoleTexts: [] }))).toEqual([
      'pem-private-key', 'aws-access-key-id', 'github-token', 'stripe-live-secret-key', 'slack-token', 'google-api-key',
    ]);
  });

  it.each([
    ['in the first 50 characters', (filler: string) => `${aws} ${filler}`, ['aws-access-key-id']],
    ['in the last 50 characters', (filler: string) => `${filler} ${aws}`, []],
  ])('reads the first 2 MB of the HTML only: a secret %s', (_name, html, expected) => {
    const long = html('x'.repeat(MAX_SCANNED_HTML_CHARS + 70));
    expect(targets(auditPageText({ html: long, consoleTexts: [] }))).toEqual(expected);
  });

  it.each([
    ['the last message that is read', MAX_CONSOLE_MESSAGES - 1, ['aws-access-key-id']],
    ['the first that is not', MAX_CONSOLE_MESSAGES, []],
  ])('reads at most 500 console messages: a secret in %s', (_name, index, expected) => {
    const consoleTexts = Array.from({ length: MAX_CONSOLE_MESSAGES + 1 }, (_, i) => (i === index ? aws : 'ok'));
    expect(targets(auditPageText({ html: '', consoleTexts }))).toEqual(expected);
  });
});

const mixed = (over: Partial<MixedFacts>): MixedFacts => ({ pageUrl: 'https://app.example.test/a', upgradesInsecure: false, subresources: [], formActions: [], requests: [], ...over });

describe('mixed-content', () => {
  it.each([
    ['an http script on an https page', mixed({ subresources: ['http://cdn.example.test/app.js?v=1'] }), ['cdn.example.test']],
    ['an http form action', mixed({ formActions: ['http://forms.example.test/submit'] }), ['form forms.example.test']],
    ['an http request the browser reported', mixed({ requests: ['http://api.example.test/v1/x'] }), ['api.example.test']],
    ['the same resource in the DOM and in the requests is one finding', mixed({ subresources: ['http://cdn.example.test/a.js'], requests: ['http://cdn.example.test/a.js'] }), ['cdn.example.test']],
    ['the page itself is http', mixed({ pageUrl: 'http://localhost:3000/a', subresources: ['http://cdn.example.test/app.js'] }), []],
    ['https resources', mixed({ subresources: ['https://cdn.example.test/app.js'], formActions: ['https://app.example.test/submit'] }), []],
    ['http loopback resources', mixed({ subresources: ['http://localhost:3000/a.js', 'http://127.0.0.1:3000/b.js', 'http://[::1]:3000/c.js'] }), []],
    ['the other loopback names a browser trusts', mixed({ subresources: ['http://app.localhost:3000/a.js', 'http://127.0.0.2/b.js'] }), []],
    ['a page whose policy upgrades insecure requests', mixed({ upgradesInsecure: true, subresources: ['http://cdn.example.test/a.js'], formActions: ['http://forms.example.test/submit'] }), []],
    ['a host that only looks like loopback', mixed({ subresources: ['http://localhost.example.test/a.js'] }), ['localhost.example.test']],
    ['data and blob URLs', mixed({ subresources: ['data:image/png;base64,AAAA', 'blob:https://app.example.test/1'] }), []],
    ['a URL that does not parse', mixed({ subresources: ['http://[bad'] }), []],
  ])('%s', (_name, facts, expected) => {
    const issues = auditMixedContent(facts);
    expect(targets(issues)).toEqual(expected);
    expect(issues.every((i) => i.ruleId === 'mixed-content' && i.severity === 'high')).toBe(true);
  });

  it('says what the page loads and where a form posts, without the query', () => {
    const issues = auditMixedContent(mixed({ subresources: [`http://cdn.example.test/app.js?api_key=${value}`], formActions: ['http://forms.example.test/submit'] }));
    expect(issues.map((i) => [i.message, i.subject])).toEqual([
      ['mixed-content: this https page loads http://cdn.example.test/app.js', 'cdn.example.test'],
      ['mixed-content: a form on this https page posts to http://forms.example.test/submit', 'forms.example.test'],
    ]);
  });

  // one host is one fix (serve it over https), however many files it serves and in whatever order they are asked for
  it('is one finding per host, with a count and the first path', () => {
    const urls = ['http://img.example.test/c.png', 'http://img.example.test/a.png', 'http://img.example.test/b.png', 'http://img.example.test/a.png?w=2'];
    const forms = ['http://img.example.test/save', 'http://img.example.test/search'];
    for (const subresources of [urls, [...urls].reverse()]) {
      expect(auditMixedContent(mixed({ subresources, formActions: forms })).map((i) => [i.target, i.message])).toEqual([
        ['img.example.test', 'mixed-content: this https page loads 3 URLs of img.example.test over http, for example http://img.example.test/a.png'],
        ['form img.example.test', 'mixed-content: forms on this https page post to 2 URLs of img.example.test over http, for example http://img.example.test/save'],
      ]);
    }
  });

  it('masks a secret in the path of the resource, in the message, the target and the subject', () => {
    const [issue] = auditMixedContent(mixed({ subresources: [`http://cdn.example.test/u/${jwt}/a.png`] }));
    expect([issue?.target, issue?.subject, issue?.message]).toEqual([
      'cdn.example.test',
      'cdn.example.test',
      'mixed-content: this https page loads http://cdn.example.test/u/eyJa…REDACTED/a.png',
    ]);
  });
});
