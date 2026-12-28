/** The response headers a `missing-headers` finding keeps as its evidence (D564): names, and the values that hold nothing of a visitor. */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { buildReport, type CheckContext, type Finding } from '@smokejumper/core';
import { security } from '../src/security';
import { documentFacts, MAX_EVIDENCE_HEADERS, MAX_HEADER_NAME_CHARS, MAX_HEADER_VALUE_CHARS } from '../src/security-audits';

type Headers = Array<{ name: string; value: string }>;

const h = (all: Record<string, string>): Headers => Object.entries(all).map(([name, value]) => ({ name, value }));

// built from parts, so that no committed file holds a secret
const SESSION = ['s3ss10n', 'c00k1e', 'v4lue'].join('');
const BEARER = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxIn0', 'c2lnbmF0dXJl'].join('.');

describe('the headers documentFacts keeps as evidence', () => {
  it('names every header in order, with the value of those that say how the page is shown and cached', () => {
    const facts = documentFacts(h({ 'X-Powered-By': 'Express 4.1', 'Cache-Control': 'no-store', 'Content-Type': 'text/html', Server: 'nginx/1.25.0' }));
    expect(facts.headers).toEqual([
      { name: 'cache-control', value: 'no-store' },
      { name: 'content-type', value: 'text/html' },
      { name: 'server' },
      { name: 'x-powered-by' },
    ]);
  });

  it.each(['Set-Cookie', 'Authorization', 'Proxy-Authenticate', 'WWW-Authenticate', 'X-Api-Key', 'X-Auth-Token', 'X-Session-Id', 'Location'])('never keeps the value of %s', (name) => {
    const facts = documentFacts(h({ [name]: `sid=${SESSION}; token=${BEARER}` }));
    expect(facts.headers).toEqual([{ name: name.toLowerCase() }]);
  });

  it('masks a secret in a value it keeps, and the nonce of a policy', () => {
    const [policy] = documentFacts(h({ 'Content-Security-Policy': `script-src 'nonce-R4nd0mV4lu3' 'self'; report-uri https://r.example.test/csp?token=${BEARER}` })).headers;
    expect(policy?.value).toContain("script-src 'nonce-…' 'self'; report-uri https://r.example.test/csp?token=");
    expect(policy?.value).not.toContain(BEARER);
    expect(policy?.value).not.toContain('R4nd0mV4lu3');
  });

  it('joins a header that is sent twice', () => {
    const facts = documentFacts([{ name: 'Vary', value: 'Accept' }, { name: 'vary', value: 'Origin' }]);
    expect(facts.headers).toEqual([{ name: 'vary', value: 'Accept, Origin' }]);
  });

  it('keeps at most 30 headers, a name of 100 characters and a value of 200 characters and their mark', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`x-h${String(i).padStart(2, '0')}`, 'v']));
    expect(documentFacts(h(many)).headers).toHaveLength(MAX_EVIDENCE_HEADERS);
    const [long] = documentFacts(h({ [`x-${'n'.repeat(300)}`]: 'v' })).headers;
    expect(long!.name.length).toBeLessThan(MAX_HEADER_NAME_CHARS + 30);
    const [value] = documentFacts(h({ 'Permissions-Policy': 'camera=(), '.repeat(100) })).headers;
    expect(value!.value!.length).toBeLessThan(MAX_HEADER_VALUE_CHARS + 30);
    expect([MAX_EVIDENCE_HEADERS, MAX_HEADER_NAME_CHARS, MAX_HEADER_VALUE_CHARS]).toEqual([30, 100, 200]);
  });
});

/** The findings of one page whose document answered with `headers`, as they stand in a report. */
async function findingsOf(headers: Headers): Promise<Finding[]> {
  const mainFrame = {};
  const handlers: Record<string, (event: unknown) => void> = {};
  const dom = { html: '', truncated: false, ignoredText: '', metaCsp: false, metaUpgrades: false, metaReferrer: false, subresources: [], formActions: [], protects: true };
  const page = { on: (event: string, handler: (event: unknown) => void) => void (handlers[event] = handler), url: () => 'https://app.test/a', mainFrame: () => mainFrame, evaluate: () => Promise.resolve(dom), context: () => ({ cookies: () => Promise.resolve([]) }) } as unknown as Page;
  const session = security.create({ origin: 'https://app.test', apiOrigins: [], devServer: false, suppressions: [] } as unknown as CheckContext);
  await session.setup!(page);
  handlers['response']!({ url: () => 'https://app.test/a', status: () => 200, request: () => ({ isNavigationRequest: () => true, frame: () => mainFrame }), headersArray: () => Promise.resolve(headers) });
  await session.collect!(page);
  const found = await session.evaluate();
  return buildReport(
    {
      pages: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-15T12:00:00.000Z', durationMs: 1, budgetExhausted: false,
      findings: found.map((f) => ({ ...f, route: '/a', url: 'https://app.test/a', viewport: 1440, evidence: {} })),
    },
    { toolVersion: '1.2.3', runId: 'r1', mode: 'crawl', baseURL: 'https://app.test', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 },
    { baseline: null, specs: [] },
  ).findings;
}

describe('a missing-headers finding', () => {
  it('carries the headers of the document response, and no cookie value reaches the report', async () => {
    const findings = await findingsOf(h({ 'Content-Type': 'text/html', 'Set-Cookie': `theme=${SESSION}; Secure; HttpOnly; SameSite=Lax` }));
    const referrer = findings.find((f) => f.details?.['subject'] === 'referrer-policy')!;
    expect(referrer.details?.['headers']).toEqual([{ name: 'content-type', value: 'text/html' }, { name: 'set-cookie' }]);
    expect(JSON.stringify(findings)).not.toContain(SESSION);
  });

  it('keeps its fingerprint and group key whatever the other headers say', async () => {
    const keys = async (headers: Headers) => (await findingsOf(headers)).map((f) => [f.fingerprint, f.groupKey]);
    expect(await keys(h({ 'Cache-Control': 'no-store' }))).toEqual(await keys(h({ 'Cache-Control': 'max-age=60', Server: 'x' })));
  });
});
