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

const META_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const routes: Record<string, RouteHandler> = {
  '/trigger-missing-headers': served('trigger-missing-headers.html'),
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
};

beforeAll(async () => {
  other = await startServer({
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
  env = await createEnv({ routes });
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
        ['missing-headers', 'content-security-policy', 'low', false],
        ['missing-headers', 'frame-protection', 'low', false],
        ['missing-headers', 'referrer-policy', 'low', false],
        ['missing-headers', 'x-content-type-options', 'low', false],
      ],
    ],
    [
      '/trigger-cookie-flags',
      [
        ['cookie-flags', 'auth_token', 'medium', false],
        ['cookie-flags', 'sid', 'medium', false],
      ],
    ],
    ['/trigger-open-cors', [['open-cors', '/trigger-open-cors', 'medium', false]]],
    [
      '/trigger-server-disclosure',
      [
        ['server-disclosure', 'server', 'info', false],
        ['server-disclosure', 'x-powered-by', 'info', false],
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
    expect(rows(await env.run({ path: '/meta-csp-no-xfo', checks: [security] }))).toEqual([['missing-headers', 'frame-protection', 'low', false]]);
  });

  it('a dev server is not asked for a CSP', async () => {
    const result = await env.run({ path: '/trigger-missing-headers', checks: [security], devServer: true });
    expect(result.findings.map((f) => f.target)).toEqual(['frame-protection', 'referrer-policy', 'x-content-type-options']);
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
      ['content-security-policy', undefined],
      ['frame-protection', undefined],
      ['referrer-policy', 'missing-headers Referrer-*'],
      ['x-content-type-options', undefined],
    ]);
  });

  it('never reads the headers of another origin, unless it is an apiOrigins entry', async () => {
    const result = await env.run({ path: '/embeds-other-origin', checks: [security] });
    expect(result.findings).toEqual([]);
    expect(result.warnings).toEqual([]);
    // positive control: as an apiOrigins entry, its CORS headers are read and reported by host and path, its cookie and X-Powered-By are not
    const api = await env.run({ path: '/embeds-other-origin', checks: [security], apiOrigins: [other.url] });
    expect(api.findings.map((f) => [f.details?.ruleId, f.target])).toEqual([['open-cors', `127.0.0.1:${other.port}/pixel.png`]]);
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
