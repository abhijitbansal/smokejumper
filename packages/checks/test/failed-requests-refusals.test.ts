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
  headers?: Record<string, string>;
}

/** What a listener was added for can be emitted on it. */
function emitter() {
  const listeners = new Map<string, (event: unknown) => void>();
  return {
    on: (event: string, listener: (event: unknown) => void) => listeners.set(event, listener),
    emit: (event: string, value: unknown) => listeners.get(event)?.(value),
  };
}

function fakePage() {
  const context = emitter();
  const frame = {};
  return { ...emitter(), context: () => context, mainFrame: () => frame };
}

interface Session {
  page: ReturnType<typeof fakePage>;
  /**
   * The request leaves; the returned function answers it with its status, or fails it with its error. A browser tells the
   * context of every request, and the page of its own: the first request of a new tab reaches no page listener.
   */
  send(sent: Sent, from?: { newTab: boolean }): () => void;
  findings(): Promise<RawFinding[]>;
  /** The browser was put back to how a journey starts. */
  reset(): void;
  /** The tab leaves for a new document; the returned function ends its load. */
  open(): () => void;
}

async function session(ctx: Partial<CheckContext> = {}): Promise<Session> {
  const page = fakePage();
  const check = failedRequests.create({ origin: APP, suppressions: [], phase: () => 'load', ...ctx } as unknown as CheckContext);
  await check.setup(page as unknown as Page);
  return {
    page,
    send({ url, type, method = 'GET', status, failure, headers = {} }, from = { newTab: false }) {
      const request = { url: () => url, method: () => method, resourceType: () => type, headers: () => headers, failure: () => (failure === undefined ? null : { errorText: failure }), isNavigationRequest: () => false };
      page.context().emit('request', request);
      if (!from.newTab) page.emit('request', request);
      return () => {
        if (status !== undefined) page.emit('response', { status: () => status, request: () => request });
        else if (failure !== undefined) page.emit('requestfailed', request);
      };
    },
    findings: () => check.evaluate(),
    reset: () => check.reset?.(),
    open() {
      const request = { url: () => `${APP}/shop`, method: () => 'GET', resourceType: () => 'document', headers: () => ({}), isNavigationRequest: () => true, frame: () => page.mainFrame() };
      page.context().emit('request', request);
      return () => page.emit('load', page);
    },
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

  // a server that refuses a credential is at fault, whatever signed the visitor in
  it.each(['load', 'flow:buy:0', 'flow:buy:2', 'judge'])('gates in %s when the request carries an authorization header', async (phase) => {
    const [finding] = await evaluate([{ url: `${APP}/api/orders`, type: 'fetch', status: 401, headers: { authorization: 'Bearer abc' } }], {
      anonymous: true,
      phase: () => phase,
    });
    expect(finding).toMatchObject({ severity: 'high', gating: true, message: 'GET /api/orders returned 401 (fetch)' });
  });

  // what a script sends when it has nothing to send is no credential: many apps do before a sign-in
  describe.each(['', '  ', 'Bearer', 'Bearer ', 'Bearer null', 'bearer undefined', 'BEARER NULL', 'Basic', 'Token undefined', 'null', 'undefined'])(
    'of an anonymous pass, with the authorization header "%s"',
    (authorization) => {
      const empty: Sent = { url: `${APP}/api/me`, type: 'fetch', status: 401, headers: { authorization } };

      it.each(['load', 'flow:buy:0', 'judge'])('is advisory in %s', async (phase) => {
        const findings = await evaluate([empty], { anonymous: true, phase: () => phase });
        expect(gatesOf(findings)).toEqual([['GET /api/me 401', false]]);
      });

      it('leaves a later 401 advisory, as no visitor was shown by it', async () => {
        const s = await session({ anonymous: true, phase: () => 'flow:buy:1' });
        s.send({ url: `${APP}/api/cart`, type: 'fetch', status: 200, headers: { authorization } })();
        s.send({ url: `${APP}/api/me`, type: 'fetch', status: 401 })();
        expect(gatesOf(await s.findings())).toEqual([['GET /api/me 401', false]]);
      });
    },
  );

  // the other side: a value that may be a credential, with a scheme or without
  it.each(['Bearer abc', 'Bearer nullable', 'Bearer abc null', 'abc123', 'nullable'])('gates while the page loads when the authorization header is "%s"', async (authorization) => {
    const findings = await evaluate([{ url: `${APP}/api/me`, type: 'fetch', status: 401, headers: { authorization } }], { anonymous: true });
    expect(gatesOf(findings)).toEqual([['GET /api/me 401', true]]);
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

    it('gates after a sign-in form that was sent into a new tab, whose first request no page is told of', async () => {
      const s = await session(later('flow:buy:1'));
      s.send(login, { newTab: true });
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    // a script that sends a token was signed in somewhere, also at an identity provider of another origin
    it.each(['authorization', 'x-auth-token', 'x-access-token', 'x-session-token'])('gates after a request to the app that carried %s', async (header) => {
      const s = await session(later('flow:buy:1'));
      s.send({ url: `${APP}/api/cart`, type: 'fetch', status: 200, headers: { [header]: 'abc' } })();
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    it.each(['x-auth-token', 'x-access-token', 'x-session-token'])('gates a request that itself carries %s', async (header) => {
      const s = await session(later('flow:buy:1'));
      s.send({ ...me, headers: { [header]: 'abc' } })();
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    it('gates after a request to an origin of apiOrigins that carried a token', async () => {
      const s = await session(later('flow:buy:1', { apiOrigins: ['http://api.test'] }));
      s.send({ url: 'http://api.test/cart', type: 'fetch', headers: { authorization: 'Bearer abc' } });
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    it.each([
      ['a CSRF token, which an anonymous page sends too', { url: `${APP}/api/cart`, type: 'fetch', headers: { 'x-csrf-token': 'abc' } }],
      ['a token sent to another site', { url: 'http://stats.test/collect', type: 'fetch', headers: { 'x-auth-token': 'abc', authorization: 'Bearer abc' } }],
    ])('stays advisory after %s', async (_name, sent) => {
      const s = await session(later('flow:buy:1'));
      s.send(sent);
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([false]);
    });

    it('is still advisory while a page loads, after a request that carried a token', async () => {
      const s = await session({ anonymous: true });
      s.send({ url: `${APP}/api/cart`, type: 'fetch', headers: { 'x-auth-token': 'abc' } });
      s.send({ ...me, headers: { 'x-auth-token': 'abc' } })();
      expect(await gatesOfMe(s)).toEqual([false]);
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

    // the order of a journey that signs in by a form and of the judge's load after it, which is made with no sign-in (D648)
    it('is advisory again once the browser was put back to how a journey starts', async () => {
      let phase = 'flow:buy:0';
      const s = await session({ anonymous: true, phase: () => phase });
      s.send(login)();
      s.reset();
      phase = 'judge';
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([false]);
    });

    // telemetry, a guest session or a GraphQL query: the page posts by itself, and nobody has acted on it
    const track: Sent = { url: `${APP}/api/track`, type: 'fetch', method: 'POST', status: 204 };

    it('is advisory in a journey after what the page posted by itself while the pass loaded it', async () => {
      let phase = 'load';
      const s = await session({ anonymous: true, phase: () => phase });
      s.send(track)();
      phase = 'flow:buy:0';
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([false]);
    });

    it.each(['flow:buy:0', 'judge'])('is advisory in %s after what the page posted by itself while it loaded', async (phase) => {
      const s = await session(later(phase));
      const loaded = s.open();
      s.send(track)();
      loaded();
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([false]);
    });

    it('gates after a POST of the first step, once the first page of the journey is loaded', async () => {
      const s = await session(later('flow:buy:0'));
      s.open()();
      s.send(login)();
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    // a later step may act on a page that still loads its pictures
    it('gates after a POST of a later step while a page is still loading', async () => {
      const s = await session(later('flow:buy:2'));
      s.open();
      s.send(login)();
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([true]);
    });

    it('gates after a sign-in that is made again, after the reset', async () => {
      const s = await session(later('flow:buy:0'));
      s.reset();
      s.send(login)();
      s.send(me)();
      expect(await gatesOfMe(s)).toEqual([true]);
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

describe('a 401 to the question who is signed in', () => {
  const mainFrame = {};

  /** The findings of an anonymous pass whose page answered `document` and, when it was read, showed `shows` characters. */
  async function judged(sent: Sent, { shows = 400, leads = true, threw = false, errors = [] as Error[], before = [] as Error[], document = 200, ctx = { anonymous: true } as Partial<CheckContext> } = {}): Promise<RawFinding[]> {
    const context = emitter();
    const page = { ...emitter(), context: () => context, mainFrame: () => mainFrame, evaluate: async () => ({ chars: shows, leads }) };
    const check = failedRequests.create({ origin: APP, suppressions: [], phase: () => 'load', ...ctx } as unknown as CheckContext);
    await check.setup(page as unknown as Page);
    const navigation = { url: () => `${APP}/`, method: () => 'GET', resourceType: () => 'document', headers: () => ({}), isNavigationRequest: () => true, frame: () => mainFrame };
    page.emit('response', { status: () => document, request: () => navigation });
    const request = { url: () => sent.url, method: () => sent.method ?? 'GET', resourceType: () => sent.type, headers: () => sent.headers ?? {}, isNavigationRequest: () => false, frame: () => mainFrame };
    context.emit('request', request);
    for (const error of before) page.emit('pageerror', error);
    page.emit('response', { status: () => sent.status, request: () => request });
    if (threw) page.emit('pageerror', new TypeError('user is undefined'));
    for (const error of errors) page.emit('pageerror', error);
    await check.collect(page as unknown as Page);
    return check.evaluate();
  }
  const asks = (path: string): Sent => ({ url: `${APP}${path}`, type: 'fetch', status: 401 });

  it.each(['/api/me', '/api/session', '/api/whoami', '/api/user', '/api/auth/status', '/auth/session', '/api/current-user', '/api/currentUser', '/api/v2/users/me/', '/session.json', '/api/me?fields=name'])(
    'is no finding for %s on a page that shows its content',
    async (path) => {
      expect(await judged(asks(path))).toEqual([]);
    },
  );

  it.each([
    ['another question', '/api/orders'],
    ['a path that only holds such a word', '/api/me/orders'],
    ['a list of sessions', '/api/sessions'],
    ['a status that is not of the sign-in', '/api/status'],
    ['a word that only ends so', '/api/theme'],
  ])('stays a finding for %s', async (_name, path) => {
    expect(gatesOf(await judged(asks(path)))).toEqual([[`GET ${path} 401`, false]]);
  });

  // the report puts a script of another domain further down the list, unless the page is blank without it
  it.each<[string, number, object]>([
    ['shows nothing', 0, { phase: 'load', blankPage: true }],
    ['shows its content', 400, { phase: 'load' }],
  ])('says of a failed script of another host whether the page %s', async (_name, shows, details) => {
    const [finding] = await judged({ url: 'http://cdn.test/app.js', type: 'script', status: 404 }, { shows });
    expect(finding!.details).toEqual(details);
  });

  it.each<[string, Parameters<typeof judged>[1]]>([
    ['the page shows nothing', { shows: 0 }],
    ['the page shows no more than a word, as a loader that stays does', { shows: 12 }],
    ['the page has no control or link to go on with', { leads: false }],
    ['the page threw an uncaught error in the same pass', { threw: true }],
    ['the page itself answered with an error', { document: 500 }],
  ])('stays a finding when %s', async (_name, page) => {
    expect(gatesOf(await judged(asks('/api/me'), page))).toContainEqual(['GET /api/me 401', false]);
  });

  /** An error as a browser gives it, thrown where each of `frames` says. */
  const errorAt = (...frames: string[]): Error => Object.assign(new Error('user is undefined'), { stack: ['Error: user is undefined', ...frames.map((at) => `    at read (${at}:1:200)`)].join('\n') });

  it.each<[string, Error[], number]>([
    ['comes from a script of another site', [errorAt('http://ads.example.net/tag.js')], 0],
    ['comes from a script of the app', [errorAt(`${APP}/app.js`)], 1],
    ['passes through a script of the app and one of another site', [errorAt('http://ads.example.net/tag.js', `${APP}/app.js`)], 1],
    ['says no place, so it may be the app’s', [errorAt()], 1],
    ['only names another site in its text', [Object.assign(new Error('x'), { stack: 'Error: no answer from http://ads.example.net/a:1:2' })], 1],
  ])('counts an error that %s', async (_name, errors, findings) => {
    expect(await judged(asks('/api/me'), { errors })).toHaveLength(findings);
  });

  it('does not count an error that was thrown before the answer was heard', async () => {
    expect(await judged(asks('/api/me'), { before: [errorAt(`${APP}/app.js`)] })).toEqual([]);
  });

  it('stays a gating finding in a run that signs in', async () => {
    expect(gatesOf(await judged(asks('/api/me'), { ctx: {} }))).toEqual([['GET /api/me 401', true]]);
  });

  it.each([403, 500])('stays a gating finding for a %i', async (status) => {
    expect(gatesOf(await judged({ ...asks('/api/me'), status }))).toEqual([[`GET /api/me ${status}`, true]]);
  });

  it('stays in the report, suppressed, when the spec allows it', async () => {
    const [finding] = await judged(asks('/api/me'), { ctx: { anonymous: true, suppressions: [{ pattern: 'GET /api/me 401', reason: 'guests' }] } });
    expect(finding).toMatchObject({ target: 'GET /api/me 401', suppressedBy: { reason: 'guests' } });
  });
});
