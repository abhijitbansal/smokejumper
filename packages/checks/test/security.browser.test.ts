import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PagePassResult } from '@smokejumper/core';
import { DEFAULT_SECURITY_RULES } from '@smokejumper/spec';
import { security } from '../src/index';
import { startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { createEnv, pagesDir, type Env } from './helpers';

/** A header or cookie value that must reach no output. */
const VALUE = 'sjheadervalue' + '0123456789';
// every secret-shaped string is built from parts, so no committed file holds one
const AWS = 'AK' + 'IA' + 'A1B2C3D4E5F6G7H8';
const JWT = ['eyJ' + 'a'.repeat(12), 'eyJ' + 'b'.repeat(12), 'c'.repeat(12)].join('.');
const PUBLIC_KEYS = ['pk' + '_live_' + 'a1B2'.repeat(6), 'sk' + '_test_' + 'a1B2'.repeat(6)].join(' ');
// its `<br>` is in the HTML and not in the block's text, so only removing the marked block keeps it out of the scan
const KEY_WITH_BR = [`-----BEGIN`, 'PRIVATE', 'KEY-----'].join(' ') + '<br>' + 'MIIB'.repeat(12);
const SAFE = { 'content-security-policy': "default-src 'self'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

const file = (name: string): Promise<string> => readFile(join(pagesDir, 'security', name), 'utf8');
/** A fixture page served with exactly these headers (a `set-cookie` array gives separate header lines). */
const served =
  (name: string, headers: Record<string, string | string[]> = {}): RouteHandler =>
  async (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
    res.end(await file(name));
  };

let env: Env;
let other: TestServer;

/** A fixture page with its `{{NAME}}` placeholders replaced: no fixture file holds a secret. */
const filled =
  (name: string, values: () => Record<string, string>, headers: Record<string, string> = SAFE): RouteHandler =>
  async (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers });
    res.end((await file(name)).replaceAll(/\{\{(\w+)\}\}/g, (_m, key: string) => values()[key] ?? ''));
  };
const html =
  (body: string): RouteHandler =>
  (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SAFE });
    res.end(`<!doctype html><html lang="en"><head><title>Page</title></head><body><h1>Page</h1>${body}</body></html>`);
  };
// the CSP of SAFE would block the images of another origin before they are requested
const OPEN = { ...SAFE, 'content-security-policy': "frame-ancestors 'none'" };
const HSTS = { ...SAFE, 'strict-transport-security': 'max-age=31536000' };
const urlValues = (): Record<string, string> => ({ OTHER: other.url, VALUE, JWT });
const overTwoMegabytes = `<!--${'x'.repeat(2_000_000)}-->`;

const META_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const routes: Record<string, RouteHandler> = {
  '/trigger-missing-headers': served('trigger-missing-headers.html'),
  '/bare-with-values': served('trigger-missing-headers.html', { 'set-cookie': `theme=${VALUE}`, 'x-powered-by': VALUE, 'cache-control': 'no-store' }),
  '/clean-missing-headers': served('clean-missing-headers.html', SAFE),
  '/clean-meta-csp': served('clean-meta-csp.html', { ...META_HEADERS, 'x-frame-options': 'DENY' }),
  '/meta-csp-no-xfo': served('clean-meta-csp.html', META_HEADERS),
  '/trigger-cookie-flags': served('trigger-cookie-flags.html', {
    ...SAFE,
    'set-cookie': [`sid=${VALUE}; Path=/trigger-cookie-flags`, `auth_token=${VALUE}; Path=/trigger-cookie-flags; HttpOnly`],
  }),
  '/clean-cookie-flags': served('clean-cookie-flags.html', {
    ...SAFE,
    'set-cookie': [`sid=${VALUE}; Path=/clean-cookie-flags; HttpOnly; SameSite=Lax`, 'theme=dark; Path=/clean-cookie-flags', 'old=; Max-Age=0; Path=/clean-cookie-flags'],
  }),
  '/trigger-open-cors': served('trigger-open-cors.html', { ...SAFE, 'access-control-allow-origin': '*', 'access-control-allow-credentials': 'true' }),
  '/clean-open-cors': served('clean-open-cors.html', { ...SAFE, 'access-control-allow-origin': '*' }),
  '/trigger-server-disclosure': served('trigger-server-disclosure.html', { ...SAFE, 'x-powered-by': VALUE, server: `${VALUE}/1.2.3` }),
  '/clean-server-disclosure': served('clean-server-disclosure.html', { ...SAFE, server: 'cloudflare' }),
  '/embeds-other-origin': (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...SAFE, 'content-security-policy': "frame-ancestors 'none'" });
    res.end(`<!doctype html><html lang="en"><head><title>Embeds</title></head><body><h1>Embeds</h1><img alt="" src="${other.url}/pixel.png"></body></html>`);
  },
  '/moved': (_req, res) => {
    res.writeHead(302, { location: '/clean-missing-headers' });
    res.end();
  },
  '/moved-to-bare': (_req, res) => {
    res.writeHead(302, { location: '/trigger-missing-headers' });
    res.end();
  },
  // OPEN: the inline script of these pages has to run
  '/trigger-secret-in-page': filled('trigger-secret-in-page.html', () => ({ SECRET: AWS }), OPEN),
  '/clean-secret-in-page': filled('clean-secret-in-page.html', () => ({ SECRET: AWS, PUBLIC: PUBLIC_KEYS, KEY: KEY_WITH_BR }), OPEN),
  '/unmarked-pre': html(`<pre>${AWS}</pre>`),
  '/long-page': html(`<p>${AWS}</p>${overTwoMegabytes}<p>${'gh' + 'p_' + 'a1B2'.repeat(9)}</p>`),
  '/trigger-secret-in-url': filled('trigger-secret-in-url.html', urlValues, OPEN),
  '/clean-secret-in-url': filled('clean-secret-in-url.html', urlValues, OPEN),
  '/trigger-mixed-content': served('trigger-mixed-content.html', HSTS),
  '/clean-mixed-content': served('clean-mixed-content.html', HSTS),
  '/trigger-mixed-sources': served('trigger-mixed-sources.html', HSTS),
  // one `http:` image URL over the 8,192 characters that the DOM read returns for a URL, and one under it
  '/trigger-mixed-long-url': html(`<img alt="" src="http://long.example.test/${'a'.repeat(9000)}.png"><img alt="" src="http://short.example.test/b.png">`),
  '/clean-mixed-upgraded-meta': served('clean-mixed-upgraded.html', HSTS),
  '/clean-mixed-upgraded-header': served('trigger-mixed-content.html', { ...HSTS, 'content-security-policy': "frame-ancestors 'none'; upgrade-insecure-requests" }),
  '/https-plain-cookie': served('clean-cookie-flags.html', { ...SAFE, 'set-cookie': ['theme=dark; Path=/https-plain-cookie', 'remember_me=1; Path=/https-plain-cookie'] }),
  '/newsletter': html('<form method="post" action="/subscribe"><input type="email" name="email" aria-label="Email"><button>Subscribe</button></form>'),
  '/lone-text': html('<input aria-label="Note"><textarea aria-label="Scratch"></textarea>'),
  '/contact': html('<form><input name="who" aria-label="Who"><input type="email" aria-label="Email"><button type="button">Send</button></form>'),
  '/number-field': html('<input type="number" name="otp" aria-label="Code">'),
  '/date-field': html('<input type="date" name="dob" aria-label="Born">'),
  '/list-to-pick-from': html('<select name="country" aria-label="Country"><option>One</option></select>'),
  '/edited-in-place': html('<div contenteditable aria-label="Note"></div>'),
  '/list-that-posts': html('<form method="post" action="/settings"><select name="country" aria-label="Country"><option>One</option></select><button>Save</button></form>'),
  '/search-box': html('<input id="searchInput" aria-label="Find"><input role="searchbox" aria-label="Look up">'),
  // elements that take the place of methods of the document by their names
  '/shadowed-document': html(`<img alt="" name="querySelectorAll"><img alt="" name="querySelector"><p>${AWS}</p>`),
  '/opens-a-sandbox': html('<form method="post" action="https://sandbox.test/open"><input type="hidden" name="files" value="a"><button>Open in Sandbox</button></form>'),
  // the name of this machine is one site with its address, on any port
  '/posts-to-own-host': html('<form method="post" action="http://localhost:9/cart"><input type="hidden" name="id" value="1"><button>Add</button></form>'),
  '/email-first': html('<form method="post" action="/session"><input type="email" aria-label="Email"><input type="submit" value="Sign in"></form>'),
  '/newsletter-that-reads-on': html('<form method="post" action="/subscribe"><p>Continue reading by email. <a href="/account">Log in</a></p><input type="email" aria-label="Email"><button>Subscribe</button></form>'),
  '/posts-to-research': html('<form method="post" action="/research-grants/apply"><button>Apply</button></form>'),
  '/surname-named-s': html('<input name="s" id="surname" aria-label="Surname">'),
  '/search-and-message': html('<form method="post" action="/search"><input name="term" aria-label="Term"><textarea name="message" aria-label="Message"></textarea></form>'),
  '/no-field': html('<p>Text</p>'),
  '/search-only': html('<form action="/search"><input name="term" aria-label="Term"><input type="checkbox" name="all" aria-label="All"><button>Go</button></form>'),
  '/search-named-s': html('<form action="/"><input name="s" id="s"><button>Go</button></form>'),
  '/not-editable': html('<div contenteditable="false">Text</div>'),
  '/shadowed-methods': html(
    `<form method="post" action="/send">${['getAttribute', 'closest', 'querySelector', 'querySelectorAll', 'method', 'action', 'shadowRoot', 'textContent'].map((name) => `<input name="${name}" aria-label="${name}">`).join('')}</form><p>${AWS}</p>`,
  ),
};

beforeAll(async () => {
  // every response header of these two servers is set by hand: a default would hide the pages that must lack one
  other = await startServer({
    documentHeaders: false,
    routes: {
      '/pixel.png': (_req, res) => {
        res.writeHead(200, {
          'content-type': 'image/svg+xml',
          'x-powered-by': 'elsewhere',
          'set-cookie': 'sid=other; Path=/',
          'access-control-allow-origin': '*',
          'access-control-allow-credentials': 'true',
        });
        res.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>');
      },
    },
  });
  env = await createEnv({ routes, documentHeaders: false });
});
afterAll(async () => {
  await env.close();
  await other.close();
});

const rows = (r: PagePassResult) => r.findings.map((f) => [f.details?.ruleId, f.target, f.severity, f.gating]);

describe('security: header-backed rules', () => {
  it.each([
    [
      '/trigger-missing-headers',
      [
        ['missing-headers', 'missing-headers content-security-policy', 'low', false],
        ['missing-headers', 'missing-headers frame-protection', 'low', false],
        ['missing-headers', 'missing-headers referrer-policy', 'low', false],
        ['missing-headers', 'missing-headers x-content-type-options', 'low', false],
      ],
    ],
    [
      '/trigger-cookie-flags',
      [
        ['cookie-flags', 'cookie-flags auth_token', 'medium', false],
        ['cookie-flags', 'cookie-flags sid', 'medium', false],
      ],
    ],
    ['/trigger-open-cors', [['open-cors', 'open-cors same-origin', 'medium', false]]],
    [
      '/trigger-server-disclosure',
      [
        ['server-disclosure', 'server-disclosure server', 'info', false],
        ['server-disclosure', 'server-disclosure x-powered-by', 'info', false],
      ],
    ],
  ])('%s gives exactly its findings', async (path, expected) => {
    const result = await env.run({ path, checks: [security] });
    expect(rows(result)).toEqual(expected);
    expect(result.findings.every((f) => f.checkId === 'security')).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.page.incomplete).toBeUndefined();
  });

  // each clean page has its trigger above as the positive control
  it.each(['/clean-missing-headers', '/clean-cookie-flags', '/clean-open-cors', '/clean-server-disclosure'])('%s gives no finding', async (path) => {
    const result = await env.run({ path, checks: [security] });
    expect(result.findings).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.page.incomplete).toBeUndefined();
  });

  it('a meta CSP counts for the CSP and not for frame-ancestors', async () => {
    expect(rows(await env.run({ path: '/clean-meta-csp', checks: [security] }))).toEqual([]);
    expect(rows(await env.run({ path: '/meta-csp-no-xfo', checks: [security] }))).toEqual([['missing-headers', 'missing-headers frame-protection', 'low', false]]);
  });

  it('a dev server is not asked for a CSP', async () => {
    const result = await env.run({ path: '/trigger-missing-headers', checks: [security], devServer: true });
    expect(result.findings.map((f) => f.target)).toEqual(['missing-headers frame-protection', 'missing-headers referrer-policy', 'missing-headers x-content-type-options']);
  });

  it('puts the headers of a real response on a missing-headers finding, a cookie by its name alone (D564)', async () => {
    const result = await env.run({ path: '/bare-with-values', checks: [security] });
    const referrer = result.findings.find((f) => f.target === 'missing-headers referrer-policy')!;
    const sent = referrer.details?.['headers'] as Array<{ name: string; value?: string }>;
    expect(sent.filter((h) => ['cache-control', 'set-cookie', 'x-powered-by'].includes(h.name))).toEqual([{ name: 'cache-control', value: 'no-store' }, { name: 'set-cookie' }, { name: 'x-powered-by' }]);
    expect(JSON.stringify([result.findings, result.warnings])).not.toContain(VALUE);
  });

  it('puts no header value and no cookie value in a finding, a warning or the request log', async () => {
    const cookies = await env.run({ path: '/trigger-cookie-flags', checks: [security] });
    const headers = await env.run({ path: '/trigger-server-disclosure', checks: [security] });
    for (const result of [cookies, headers]) {
      expect(result.findings.length).toBeGreaterThan(0); // positive control: the values were read
      expect(JSON.stringify([result.findings, result.warnings])).not.toContain(VALUE);
      expect(await readFile(join(result.runDir, 'requests', 'test@1440.json'), 'utf8')).not.toContain(VALUE);
    }
    expect(cookies.findings.map((f) => f.message)).toEqual([
      'cookie-flags: the cookie "auth_token" is set without SameSite',
      'cookie-flags: the cookie "sid" is set without HttpOnly and SameSite',
    ]);
  });

  it('reports nothing for a rule switched off and still reports the others', async () => {
    const rules = { ...DEFAULT_SECURITY_RULES, 'server-disclosure': false };
    expect(rows(await env.run({ path: '/trigger-server-disclosure', checks: [security], security: { rules } }))).toEqual([]);
    expect(rows(await env.run({ path: '/trigger-open-cors', checks: [security], security: { rules } }))).toHaveLength(1);
  });

  it('suppresses by rule and subject glob, case ignored, and leaves the rest', async () => {
    const checksConfig = { security: { ignore: ['missing-headers Referrer-*', 'cookie-flags theme'].map((pattern) => ({ pattern, reason: 'known' })) } };
    const result = await env.run({ path: '/trigger-missing-headers', checks: [security], checksConfig });
    expect(result.findings.map((f) => [f.target, f.suppressedBy?.pattern])).toEqual([
      ['missing-headers content-security-policy', undefined],
      ['missing-headers frame-protection', undefined],
      ['missing-headers referrer-policy', 'missing-headers Referrer-*'],
      ['missing-headers x-content-type-options', undefined],
    ]);
  });

  it('never reads the headers of another origin, unless it is an apiOrigins entry', async () => {
    const result = await env.run({ path: '/embeds-other-origin', checks: [security] });
    expect(result.findings).toEqual([]);
    expect(result.warnings).toEqual([]);
    // positive control: as an apiOrigins entry, its CORS headers are read and reported by host and path, its cookie and X-Powered-By are not
    const api = await env.run({ path: '/embeds-other-origin', checks: [security], apiOrigins: [other.url] });
    expect(api.findings.map((f) => [f.details?.ruleId, f.target])).toEqual([['open-cors', `open-cors 127.0.0.1:${other.port}`]]);
  });

  it('reads the document the browser ends on, not the redirect that led there', async () => {
    expect((await env.run({ path: '/moved', checks: [security] })).findings).toEqual([]);
    // positive control: a redirect to the bare page reports that page's four headers
    expect((await env.run({ path: '/moved-to-bare', checks: [security] })).findings).toHaveLength(4);
  });

  it('gives the same targets on a second pass', async () => {
    const first = await env.run({ path: '/trigger-missing-headers', checks: [security] });
    const second = await env.run({ path: '/trigger-missing-headers', checks: [security] });
    expect(second.findings.map((f) => f.target)).toEqual(first.findings.map((f) => f.target));
  });
});

describe('security: content rules', () => {
  it('secret-in-page reports each kind once, from the HTML and from the console, and never prints it', async () => {
    const result = await env.run({ path: '/trigger-secret-in-page', checks: [security] });
    expect(result.findings.map((f) => [f.target, f.severity, f.gating, f.message])).toEqual([
      ['secret-in-page aws-access-key-id', 'high', false, 'secret-in-page: the page HTML holds an AWS access key id AKIA…REDACTED'],
      ['secret-in-page github-token', 'high', false, 'secret-in-page: a console message holds a GitHub token ghp_…REDACTED'],
    ]);
    expect(JSON.stringify(result.findings)).not.toContain(AWS.slice(0, 5));
    expect(result.warnings).toEqual([]);
  });

  it('a documented block marked data-smokejumper-ignore, its copy in an inline script and public keys are not secrets', async () => {
    const result = await env.run({ path: '/clean-secret-in-page', checks: [security] });
    expect(result.findings).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.page.incomplete).toBeUndefined();
  });

  it('reports the same shape in an unmarked pre: the mark, not the tag, exempts it', async () => {
    expect((await env.run({ path: '/unmarked-pre', checks: [security] })).findings.map((f) => f.target)).toEqual(['secret-in-page aws-access-key-id']);
  });

  it('scans the first 2 MB of a longer page and says so', async () => {
    const result = await env.run({ path: '/long-page', checks: [security] });
    expect(result.findings.map((f) => f.target)).toEqual(['secret-in-page aws-access-key-id']); // the GitHub token stands after the cap
    expect(result.warnings).toEqual(['security: the page HTML is over 2 MB; only the first 2 MB were scanned']);
  });

  it('secret-in-url reports a credential parameter and a JWT sent to another origin, by host and parameter name', async () => {
    const result = await env.run({ path: '/trigger-secret-in-url', checks: [security] });
    const host = `127.0.0.1:${other.port}`;
    expect(result.findings.map((f) => [f.target, f.severity, f.gating])).toEqual([
      [`secret-in-url ${host} api_key`, 'high', false],
      [`secret-in-url ${host} data`, 'high', false],
    ]);
    const text = JSON.stringify(result.findings);
    expect(text).not.toContain(VALUE);
    expect(text).not.toContain(JWT.slice(0, 5));
  });

  it('does not report the parameter to the page origin, a short value, or code and state', async () => {
    const result = await env.run({ path: '/clean-secret-in-url', checks: [security] });
    expect(result.findings).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.page.incomplete).toBeUndefined();
  });

  it('lets an apiOrigins host be sent the parameter, and still reports the JWT', async () => {
    const result = await env.run({ path: '/trigger-secret-in-url', checks: [security], apiOrigins: [other.url] });
    expect(result.findings.map((f) => f.target)).toEqual([`secret-in-url 127.0.0.1:${other.port} data`]);
  });

  it('reports no mixed content on the same page over http', async () => {
    const result = await env.run({ path: '/trigger-mixed-content', checks: [security] });
    expect(result.findings.filter((f) => f.details?.ruleId === 'mixed-content')).toEqual([]);
  });
});

describe('security: what a page shows of something to protect', () => {
  const clear = ['nothing-to-protect'];

  it.each<[string, string[] | undefined]>([
    ['/number-field', undefined],
    ['/newsletter', clear],
    ['/opens-a-sandbox', clear],
    ['/posts-to-own-host', undefined],
    ['/email-first', undefined],
    ['/newsletter-that-reads-on', clear],
    ['/lone-text', clear],
    ['/contact', undefined],
    ['/date-field', undefined],
    ['/list-to-pick-from', clear],
    ['/edited-in-place', clear],
    ['/list-that-posts', undefined],
    ['/search-box', clear],
    ['/posts-to-research', undefined],
    ['/surname-named-s', undefined],
    ['/search-and-message', undefined],
    ['/no-field', clear],
    ['/search-only', clear],
    ['/search-named-s', clear],
    ['/not-editable', clear],
  ])('%s says %o to the run', async (path, facts) => {
    expect((await env.run({ path, checks: [security] })).runFacts).toEqual(facts);
  });

  it('hands the check the sign-in paths of the config, so a page there with no field is not clear', async () => {
    expect((await env.run({ path: '/no-field', checks: [security], loginPaths: ['/no-field'] })).runFacts).toBeUndefined();
  });

  it('reads a page whose elements are named as the methods of the document', async () => {
    const r = await env.run({ path: '/shadowed-document', checks: [security] });
    expect(r.warnings.filter((w) => w.startsWith('security:'))).toEqual([]);
    expect(r.findings.map((f) => f.details?.['ruleId'])).toEqual(['secret-in-page']);
    expect(r.runFacts).toEqual(clear);
  });

  // a control takes the place of a property of its form by its name, `getAttribute` among them
  it('reads a page whose form controls are named as the methods of the form, and loses no finding', async () => {
    const r = await env.run({ path: '/shadowed-methods', checks: [security] });
    // the page breaks Playwright's own snapshot of it, which is not this check's read
    expect(r.warnings.filter((w) => w.startsWith('security:'))).toEqual([]);
    expect(r.findings.map((f) => f.details?.['ruleId'])).toEqual(['secret-in-page']);
    expect(r.runFacts).toBeUndefined();
  });
});

describe('security: on an https page', () => {
  const mixedRows = (r: PagePassResult) => r.findings.filter((f) => f.details?.ruleId === 'mixed-content').map((f) => [f.target, f.severity, f.gating]);

  it('mixed-content reports the http script, image and form action', async () => {
    expect(mixedRows(await env.run({ path: '/trigger-mixed-content', checks: [security], https: true }))).toEqual([
      ['mixed-content cdn.example.test', 'high', false],
      ['mixed-content form forms.example.test', 'high', false],
      ['mixed-content img.example.test', 'high', false],
    ]);
  });

  it('mixed-content reads srcset, poster, track, an image input and a button formaction', async () => {
    expect(mixedRows(await env.run({ path: '/trigger-mixed-sources', checks: [security], https: true })).map(([target]) => target)).toEqual([
      'mixed-content form action.example.test',
      'mixed-content input.example.test',
      'mixed-content poster.example.test',
      'mixed-content set.example.test',
      'mixed-content track.example.test',
    ]);
  });

  // the browser asks over https for these, forms included; the header page is the trigger page above
  it('leaves out a URL over 8,192 characters from the page, and still reads the rest, without a warning', async () => {
    const result = await env.run({ path: '/trigger-mixed-long-url', checks: [security], https: true });
    expect(mixedRows(result).map(([target]) => target)).toEqual(['mixed-content short.example.test']);
    expect(result.warnings.filter((w) => w.startsWith('security:'))).toEqual([]);
  });

  it.each(['/clean-mixed-upgraded-header', '/clean-mixed-upgraded-meta'])('%s: upgrade-insecure-requests leaves no mixed content', async (path) => {
    const result = await env.run({ path, checks: [security], https: true });
    expect(mixedRows(result)).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('finds no mixed content in a page whose only http URLs are anchors', async () => {
    const result = await env.run({ path: '/clean-mixed-content', checks: [security], https: true });
    expect(mixedRows(result)).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.page.incomplete).toBeUndefined();
  });

  it('asks for HSTS only here', async () => {
    const onHttps = await env.run({ path: '/https-plain-cookie', checks: [security], https: true });
    expect(onHttps.findings.filter((f) => f.details?.ruleId === 'missing-headers').map((f) => f.target)).toEqual(['missing-headers strict-transport-security']);
    expect((await env.run({ path: '/https-plain-cookie', checks: [security] })).findings).toEqual([]);
  });

  // Quarantined 2026-12-16, owner: the lead. `route.fulfill` puts the cookie in the browser's jar, but `headersArray()`
  // of the fulfilled response holds no `Set-Cookie`; a real TLS response does. security-session.test.ts covers the wiring.
  it.skip('asks for Secure on a cookie only here', async () => {
    const onHttps = await env.run({ path: '/https-plain-cookie', checks: [security], https: true });
    expect(onHttps.findings.map((f) => [f.details?.ruleId, f.target])).toEqual([
      ['cookie-flags', 'cookie-flags remember_me'],
      ['missing-headers', 'missing-headers strict-transport-security'],
    ]);
  });
});
