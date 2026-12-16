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
    ['a JWT in the path', [`https://t.example.test/v/${jwt}/x`], ['t.example.test jwt']],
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

const mixed = (over: Partial<MixedFacts>): MixedFacts => ({ pageUrl: 'https://app.example.test/a', subresources: [], formActions: [], requests: [], ...over });

describe('mixed-content', () => {
  it.each([
    ['an http script on an https page', mixed({ subresources: ['http://cdn.example.test/app.js?v=1'] }), ['cdn.example.test']],
    ['an http form action', mixed({ formActions: ['http://forms.example.test/submit'] }), ['form forms.example.test']],
    ['an http request the browser reported', mixed({ requests: ['http://api.example.test/v1/x'] }), ['api.example.test']],
    ['the same resource in the DOM and in the requests is one finding', mixed({ subresources: ['http://cdn.example.test/a.js'], requests: ['http://cdn.example.test/a.js'] }), ['cdn.example.test']],
    ['the page itself is http', mixed({ pageUrl: 'http://localhost:3000/a', subresources: ['http://cdn.example.test/app.js'] }), []],
    ['https resources', mixed({ subresources: ['https://cdn.example.test/app.js'], formActions: ['https://app.example.test/submit'] }), []],
    ['http loopback resources', mixed({ subresources: ['http://localhost:3000/a.js', 'http://127.0.0.1:3000/b.js', 'http://[::1]:3000/c.js'] }), []],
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
