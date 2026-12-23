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

/** A fake page: what a listener was added for can be emitted on it. */
function fakePage() {
  const listeners = new Map<string, (event: unknown) => void>();
  return {
    on: (event: string, listener: (event: unknown) => void) => listeners.set(event, listener),
    emit: (event: string, value: unknown) => listeners.get(event)?.(value),
  };
}

interface Session {
  page: ReturnType<typeof fakePage>;
  /** The request leaves `from`; the returned function answers it with its status, or fails it with its error. */
  send(sent: Sent, from?: ReturnType<typeof fakePage>): () => void;
  findings(): Promise<RawFinding[]>;
}

async function session(ctx: Partial<CheckContext> = {}): Promise<Session> {
  const page = fakePage();
  const check = failedRequests.create({ origin: APP, suppressions: [], phase: () => 'load', ...ctx } as unknown as CheckContext);
  await check.setup(page as unknown as Page);
  return {
    page,
    send({ url, type, method = 'GET', status, failure }, from = page) {
      const request = { url: () => url, method: () => method, resourceType: () => type, headers: () => ({}), failure: () => (failure === undefined ? null : { errorText: failure }) };
      from.emit('request', request);
      return () => {
        if (status !== undefined) from.emit('response', { status: () => status, request: () => request });
        else if (failure !== undefined) from.emit('requestfailed', request);
      };
    },
    findings: () => check.evaluate(),
  };
}

/** The findings of one session that saw each request answered with its status, or fail with its error. */
async function evaluate(sent: Sent[], ctx: Partial<CheckContext> = {}): Promise<RawFinding[]> {
  const s = await session(ctx);
  for (const one of sent) s.send(one)();
  return s.findings();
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

  // the phase of a flow's first page load is already `flow:<id>:0`, and until a form was sent nobody can be signed in
  describe('after the page load of an anonymous pass', () => {
    const me: Sent = { url: `${APP}/api/me`, type: 'fetch', status: 401 };
    const login: Sent = { url: `${APP}/api/login`, type: 'fetch', method: 'POST', status: 200 };
    const later = (phase: string, ctx: Partial<CheckContext> = {}) => ({ anonymous: true, phase: () => phase, ...ctx });
    const gatesOfMe = async (s: Session) => (await s.findings()).filter((f) => f.target === 'GET /api/me 401').map((f) => f.gating);

    it.each(['flow:buy:0', 'flow:buy:3', 'judge'])('is advisory in %s when nothing was sent that could sign the visitor in', async (phase) => {
      const [finding] = await evaluate([me], later(phase));
      expect(finding).toMatchObject({ severity: 'medium', gating: false, message: `GET /api/me returned 401 (fetch) ${ANONYMOUS}` });
    });

    it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('gates after a %s to the page\'s own origin', async (method) => {
      const s = await session(later('flow:buy:1'));
      s.send({ ...login, method })();
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    it('gates after a POST to an origin of apiOrigins', async () => {
      const s = await session(later('flow:buy:1', { apiOrigins: ['http://api.test'] }));
      s.send({ ...login, url: 'http://api.test/login' })();
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    it.each([
      ['a POST to another site', { ...login, url: 'http://stats.test/collect' }],
      ['a HEAD', { ...login, method: 'HEAD' }],
      ['an OPTIONS', { ...login, method: 'OPTIONS' }],
    ])('stays advisory after %s', async (_name, sent) => {
      const s = await session(later('flow:buy:1'));
      s.send(sent)();
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([false]);
    });

    it('is judged by what was sent before the request left, not by when its answer came', async () => {
      const s = await session(later('flow:buy:0'));
      const answer = s.send(me);
      s.send(login)();
      answer();
      expect(await gatesOfMe(s)).toEqual([false]);
    });

    it('gates a request that left after the POST, even while the POST has no answer', async () => {
      const s = await session(later('flow:buy:1'));
      s.send(login);
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    it('gates after a sign-in form that was sent from a tab the page opened', async () => {
      const s = await session(later('flow:buy:1'));
      const tab = fakePage();
      s.page.emit('popup', tab);
      s.send(login, tab);
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    it('gates a request that was not seen leaving', async () => {
      const s = await session(later('flow:buy:0'));
      const request = { url: () => me.url, method: () => 'GET', resourceType: () => 'fetch', headers: () => ({}) };
      s.page.emit('response', { status: () => 401, request: () => request });
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    it('is still advisory while a page loads, whatever was sent before', async () => {
      const s = await session({ anonymous: true });
      s.send(login)();
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([false]);
    });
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
