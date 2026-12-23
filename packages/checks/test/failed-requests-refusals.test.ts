/**
 * What another site refuses an automated browser (D454), and a 401 to an anonymous visitor (D455), are advisory and say why.
 * Everything next to those two rules still gates.
 */
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { buildReport, type CheckContext, type RawFinding, type ReportMeta, type RunOutcome } from '@smokejumper/core';
import { failedRequests } from '../src/failed-requests';

const APP = 'http://app.test';
const REFUSED = '(not gating: the other site may refuse automated browsers; open the page yourself to check)';
const ANONYMOUS = '(not gating: the run has no sign-in, and a server may rightly answer 401 to an anonymous visitor)';

interface Sent {
  url: string;
  type: string;
  method?: string;
  status?: number;
  failure?: string;
}

/** The findings of one session that saw each request answered with its status, or fail with its error. */
async function evaluate(sent: Sent[], ctx: Partial<CheckContext> = {}): Promise<RawFinding[]> {
  const listeners = new Map<string, (event: unknown) => void>();
  const page = { on: (event: string, listener: (event: unknown) => void) => listeners.set(event, listener) } as unknown as Page;
  const check = failedRequests.create({ origin: APP, suppressions: [], phase: () => 'load', ...ctx } as unknown as CheckContext);
  await check.setup(page);
  for (const { url, type, method = 'GET', status, failure } of sent) {
    const request = { url: () => url, method: () => method, resourceType: () => type, headers: () => ({}), failure: () => (failure === undefined ? null : { errorText: failure }) };
    if (status === undefined) listeners.get('requestfailed')?.(request);
    else listeners.get('response')?.({ status: () => status, request: () => request });
  }
  return check.evaluate();
}

const gatesOf = (findings: RawFinding[]) => findings.map((f) => [f.target, f.gating]);

describe('a script or stylesheet of another origin that the other site refuses', () => {
  it.each([
    ['403', { status: 403 }],
    ['429', { status: 429 }],
    ['net::ERR_HTTP2_PROTOCOL_ERROR', { failure: 'net::ERR_HTTP2_PROTOCOL_ERROR' }],
    ['net::ERR_CONNECTION_RESET', { failure: 'net::ERR_CONNECTION_RESET' }],
    ['net::ERR_EMPTY_RESPONSE', { failure: 'net::ERR_EMPTY_RESPONSE' }],
  ])('is advisory and says why when it ends in %s', async (outcome, ended) => {
    const [finding] = await evaluate([{ url: 'https://stats.test/a.js', type: 'script', ...ended }]);
    expect(finding).toMatchObject({ severity: 'medium', gating: false, target: `GET stats.test/a.js ${outcome}` });
    expect(finding?.message).toBe(`Cross-origin script https://stats.test/a.js failed: ${outcome} ${REFUSED}`);
  });

  it('is advisory for a stylesheet too', async () => {
    const findings = await evaluate([{ url: 'https://fonts.test/a.css', type: 'stylesheet', status: 403 }]);
    expect(gatesOf(findings)).toEqual([['GET fonts.test/a.css 403', false]]);
  });

  it.each([
    ['401', { status: 401 }],
    ['404', { status: 404 }],
    ['410', { status: 410 }],
    ['500', { status: 500 }],
    ['503', { status: 503 }],
    ['net::ERR_NAME_NOT_RESOLVED', { failure: 'net::ERR_NAME_NOT_RESOLVED' }],
    ['net::ERR_CONNECTION_REFUSED', { failure: 'net::ERR_CONNECTION_REFUSED' }],
    ['net::ERR_CONNECTION_CLOSED', { failure: 'net::ERR_CONNECTION_CLOSED' }],
  ])('still gates, with the message of before, when it ends in %s', async (outcome, ended) => {
    const [finding] = await evaluate([{ url: 'https://stats.test/a.js', type: 'script', ...ended }]);
    expect(finding).toMatchObject({ gating: true, message: `Cross-origin script https://stats.test/a.js failed: ${outcome}` });
  });

  it.each([
    ['403', { status: 403 }],
    ['net::ERR_HTTP2_PROTOCOL_ERROR', { failure: 'net::ERR_HTTP2_PROTOCOL_ERROR' }],
  ])('still gates on an origin of apiOrigins, which is the app\'s own, when it ends in %s', async (outcome, ended) => {
    const findings = await evaluate([{ url: 'https://cdn.app.test/a.js', type: 'script', ...ended }], { apiOrigins: ['https://cdn.app.test'] });
    expect(gatesOf(findings)).toEqual([[`GET cdn.app.test/a.js ${outcome}`, true]]);
  });

  it.each([
    ['a script', 'script'],
    ['a fetch', 'fetch'],
  ])('still gates %s of the page\'s own origin that answers 403', async (_name, type) => {
    const findings = await evaluate([{ url: `${APP}/a`, type, status: 403 }], { anonymous: true });
    expect(gatesOf(findings)).toEqual([['GET /a 403', true]]);
  });
});

describe('a 401', () => {
  it.each(['fetch', 'xhr'])('to a GET by %s of the page\'s own origin is advisory and says why, when the pass is anonymous', async (type) => {
    const [finding] = await evaluate([{ url: `${APP}/api/auth/status`, type, status: 401 }], { anonymous: true });
    expect(finding).toMatchObject({ severity: 'medium', gating: false, target: 'GET /api/auth/status 401' });
    expect(finding?.message).toBe(`GET /api/auth/status returned 401 (${type}) ${ANONYMOUS}`);
  });

  it.each([
    ['the pass has a sign-in or http access', {}, { url: `${APP}/api/me`, type: 'fetch' }],
    ['the pass is said not to be anonymous', { anonymous: false }, { url: `${APP}/api/me`, type: 'fetch' }],
    // a step of a flow may have signed the visitor in through the page's own form
    ['it comes during a step of a flow', { anonymous: true, phase: () => 'flow:buy:0' }, { url: `${APP}/api/me`, type: 'fetch' }],
    ['it comes during the reload for the judge, after the flows', { anonymous: true, phase: () => 'judge' }, { url: `${APP}/api/me`, type: 'fetch' }],
    ['the request is a POST', { anonymous: true }, { url: `${APP}/api/me`, type: 'fetch', method: 'POST' }],
    ['the request is a document', { anonymous: true }, { url: `${APP}/me`, type: 'document' }],
    ['the request is a script', { anonymous: true }, { url: `${APP}/me.js`, type: 'script' }],
    ['the request is an image', { anonymous: true }, { url: `${APP}/me.png`, type: 'image' }],
    ['it comes from an origin of apiOrigins', { anonymous: true, apiOrigins: ['http://api.test'] }, { url: 'http://api.test/me', type: 'fetch' }],
    ['it is a script of another origin', { anonymous: true }, { url: 'http://cdn.test/a.js', type: 'script' }],
  ])('still gates when %s', async (_name, ctx: Partial<CheckContext>, sent) => {
    const findings = await evaluate([{ ...sent, status: 401 }], ctx);
    expect(findings.map((f) => f.gating)).toEqual([true]);
    expect(findings[0]?.message).not.toContain('not gating');
  });

  const META: ReportMeta = { toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: APP, devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };
  const reportOf = (raws: RawFinding[]) => {
    const findings = raws.map((raw): RunOutcome['findings'][number] => ({ ...raw, route: '/a', url: `${APP}/a`, viewport: 375, evidence: {} }));
    const outcome: RunOutcome = { pages: [], findings, flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-23T12:00:00.000Z', durationMs: 1, budgetExhausted: false };
    return buildReport(outcome, META, { baseline: null, specs: [] });
  };

  // one path asked twice, as a fetch and as an image: the image is a broken image whoever asks
  it.each([
    ['the fetch first', ['fetch', 'image']],
    ['the image first', ['image', 'fetch']],
  ])('gates and shows the gating request when the same address also fails as one that does, with %s', async (_name, types) => {
    const report = reportOf(await evaluate(types.map((type) => ({ url: `${APP}/a.png`, type, status: 401 })), { anonymous: true }));
    expect(report.findings.map((f) => [f.gating, f.message])).toEqual([[true, 'GET /a.png returned 401 (image)']]);
  });
});
