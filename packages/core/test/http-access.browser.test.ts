import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { request as pwRequest, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseSpec, resolveConfig, type HttpOptions, type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import {
  createAuthStates,
  executeRun,
  silentLogger,
  type CheckPlugin,
  type FlowExecutor,
  type RunOutcome,
  type RunPlan,
} from '../src/index';

const BYPASS = 'tok-9f3a71';
const USER = 'ci-user';
const PASSWORD = 'pw-5c2e88';
const BASIC = `Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString('base64')}`;

const page = (title: string, body = '') =>
  respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`);
const needsHeader =
  (inner: RouteHandler): RouteHandler =>
  (req, res) =>
    req.headers['x-bypass'] === BYPASS ? inner(req, res) : respond.status(401, 'protected')(req, res);
const needsBasic =
  (inner: RouteHandler): RouteHandler =>
  (req, res) => {
    if (req.headers.authorization === BASIC) return inner(req, res);
    res.writeHead(401, { 'www-authenticate': 'Basic realm="preview"', 'content-type': 'text/plain' });
    res.end('protected');
  };
const PIXEL = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

/** Reports what the link probe saw for /linked, the way broken-links asks for a link's status. */
const linkProbe: CheckPlugin = {
  id: 'broken-links',
  listener: false,
  create: (ctx) => {
    let status: number | null = null;
    return {
      async setup() {},
      async collect() {
        status = (await ctx.links.check(`${new URL(ctx.url).origin}/linked`)).status;
      },
      async evaluate() {
        return [{ checkId: 'broken-links', severity: 'info', gating: false, message: 'probe', target: `probe:${status}` }];
      },
    };
  },
};

describe('protected previews: http headers and credentials (D154)', () => {
  let browser: Browser;
  let app: TestServer;
  let other: TestServer;
  let third: TestServer;
  let root: string;

  beforeAll(async () => {
    browser = await connectBrowser();
    third = await startServer({ routes: { '/end.svg': respond.text(200, PIXEL, 'image/svg+xml') } });
    other = await startServer({
      routes: {
        '/hop': respond.redirect(`${third.url}/end.svg`),
        '/pixel.svg': respond.text(200, PIXEL, 'image/svg+xml'),
        '/data': respond.json(200, { ok: true }, { 'access-control-allow-origin': '*' }),
        '/linked': page('Linked on the other origin'),
        // HTML, not the pixel: a document with no `body` makes the pass wait out the 10 s of its text snapshot
        '/spec-page': page('A spec page on the other origin'),
        '/challenge.svg': (_req, res) => {
          res.writeHead(401, { 'www-authenticate': 'Basic realm="other"', 'content-type': 'text/plain' });
          res.end('other realm');
        },
      },
    });
    app = await startServer({
      routes: {
        '/protected': needsHeader(
          page(
            'Protected',
            `<img src="/pixel.svg" alt=""><img src="${other.url}/pixel.svg" alt=""><script>fetch('${other.url}/data').catch(function () {});</script>`,
          ),
        ),
        '/pixel.svg': needsHeader(respond.text(200, PIXEL, 'image/svg+xml')),
        '/redirect': needsHeader(respond.redirect('/protected')),
        '/to-other': needsHeader((req, res) => respond.redirect(`${other.url}/pixel.svg`)(req, res)),
        '/to-chain': needsHeader((req, res) => respond.redirect(`${other.url}/hop`)(req, res)),
        '/sub-to-other': needsHeader(
          page('Subresources redirected', `<img src="/img-to-other" alt=""><script>fetch('/fetch-to-other').catch(function () {});</script>`),
        ),
        '/img-to-other': needsHeader((req, res) => respond.redirect(`${other.url}/pixel.svg`)(req, res)),
        '/fetch-to-other': needsHeader((req, res) => respond.redirect(`${other.url}/data`)(req, res)),
        '/linked': needsHeader(page('Linked')),
        '/basic': needsBasic(page('Basic', `<img src="${other.url}/challenge.svg" alt="">`)),
        '/basic-to-other': needsBasic((req, res) => respond.redirect(`${other.url}/pixel.svg`)(req, res)),
        '/open': page('Open'),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await app.close();
    await other.close();
    await third.close();
  });

  const fresh = async () => {
    root = await makeTempDir('sj-http-');
    await mkdir(join(root, 'specs'), { recursive: true });
    app.requests.length = 0;
    other.requests.length = 0;
    third.requests.length = 0;
  };
  const mkSpec = (route: string, extra = ''): Spec =>
    parseSpec(`---\nroute: ${route}\npurpose: p\n${extra}status: approved\n---\n`, join(root, 'specs', 'one.md'), root).spec;
  const plan = (spec: Spec, over: Partial<RunPlan> = {}): RunPlan => ({
    mode: 'run',
    baseURL: app.url,
    targets: [{ spec, url: spec.frontmatter.route, viewports: [1440], flowViewport: null }],
    specs: [spec],
    excludes: [],
    concurrency: 1,
    devServer: false,
    runDir: root,
    deadline: Date.now() + 60_000,
    ...over,
  });
  const run = (spec: Spec, http: HttpOptions | undefined, checks: CheckPlugin[] = [], extra: Partial<RunPlan> = {}): Promise<RunOutcome> =>
    executeRun(plan(spec, { ...(http ? { http } : {}), ...extra }), { checks, log: silentLogger, browser });
  const statusOf = (outcome: RunOutcome, kind: 'page' | 'flows' = 'page') => outcome.pages.find((p) => p.kind === kind)?.status;
  const sent = (server: TestServer) => server.requests.map((r) => ({ url: r.url, bypass: r.headers['x-bypass'], authorization: r.headers.authorization }));

  it('a page behind a required header loads when http.headers is set, and answers 401 without it', async () => {
    await fresh();
    const spec = mkSpec('/protected');
    expect(statusOf(await run(spec, undefined))).toBe(401);
    expect(statusOf(await run(spec, { headers: { 'X-Bypass': BYPASS } }))).toBe(200);
  });

  it('sends the headers on the first request, a same-origin redirect hop and a same-origin subresource', async () => {
    await fresh();
    const outcome = await run(mkSpec('/redirect'), { headers: { 'X-Bypass': BYPASS } });
    expect(statusOf(outcome)).toBe(200);
    const byUrl = new Map(sent(app).map((r) => [r.url, r.bypass]));
    expect(byUrl.get('/redirect')).toBe(BYPASS);
    expect(byUrl.get('/protected')).toBe(BYPASS);
    expect(byUrl.get('/pixel.svg')).toBe(BYPASS);
  });

  it('never sends the headers or the credentials to another origin (positive control: that origin was requested)', async () => {
    await fresh();
    await run(mkSpec('/protected'), { headers: { 'X-Bypass': BYPASS }, credentials: { username: USER, password: PASSWORD } });
    expect(sent(other).map((r) => r.url).sort()).toEqual(['/data', '/pixel.svg']);
    expect(sent(other).filter((r) => r.bypass !== undefined || r.authorization !== undefined)).toEqual([]);
    expect(other.requests.filter((r) => r.method === 'OPTIONS')).toEqual([]);
  });

  it('gives nothing to a spec page whose own URL is on another origin than baseURL', async () => {
    await fresh();
    const spec = mkSpec('/elsewhere');
    const outcome = await executeRun(
      plan(spec, {
        targets: [{ spec, url: `${other.url}/spec-page`, viewports: [1440], flowViewport: null }],
        http: { headers: { 'X-Bypass': BYPASS }, credentials: { username: USER, password: PASSWORD } },
      }),
      { checks: [linkProbe], log: silentLogger, browser },
    );
    expect(statusOf(outcome)).toBe(200);
    expect(outcome.findings.map((f) => f.target)).toEqual(['probe:200']); // the link probe asked that origin too
    expect(sent(other).map((r) => r.url).sort()).toEqual(['/favicon.ico', '/linked', '/spec-page']); // the icon of the site is asked of the page's own origin (D543)
    expect(sent(other).filter((r) => r.bypass !== undefined || r.authorization !== undefined)).toEqual([]);
  });

  // A page whose own redirect chain leaves the app origin is no longer loaded (F4, D352): the pass asks it by hand first, and
  // stops at the first hop that leaves the origin without requesting it. Playwright routes only the first request of a chain
  // and re-applies the headers onto each hop (D154, D156), so the browser would have delivered them to the target and to every
  // origin after it; now nothing reaches either. An image or a fetch the page itself redirects off the origin is still the
  // known limit below.
  it('an app redirect to another origin is refused before the page loads: the redirect target gets nothing, with the headers or the password', async () => {
    await fresh();
    const outcome = await run(mkSpec('/to-other'), { headers: { 'X-Bypass': BYPASS }, credentials: { username: USER, password: PASSWORD } });
    // positive control: the app was asked (by the probe, with the headers) and answered the redirect
    expect(sent(app).filter((r) => r.url === '/to-other').map((r) => r.bypass)).toEqual([BYPASS]);
    expect(other.requests).toEqual([]);
    expect(outcome.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-offsite', true]]);
  });

  it('a chain the app sends to another origin is refused at its first hop: no origin of it is requested', async () => {
    await fresh();
    const outcome = await run(mkSpec('/to-chain'), { headers: { 'X-Bypass': BYPASS } });
    expect(sent(app).map((r) => [r.url, r.bypass])).toEqual([['/to-chain', BYPASS]]);
    expect(other.requests).toEqual([]);
    expect(third.requests).toEqual([]);
    expect(outcome.findings.map((f) => f.target)).toEqual(['redirected-offsite']);
  });

  it('KNOWN LIMIT: an image or a fetch the app redirects to another origin carries the headers there too', async () => {
    await fresh();
    await run(mkSpec('/sub-to-other'), { headers: { 'X-Bypass': BYPASS } });
    // the page itself is asked first by hand (a HEAD, F4); what the browser asked is the GETs
    expect(app.requests.filter((r) => r.method === 'HEAD').map((r) => r.url)).toEqual(['/sub-to-other']);
    expect(app.requests.filter((r) => r.method !== 'HEAD').map((r) => [r.url, r.headers['x-bypass']]).sort()).toEqual([
      ['/favicon.ico', BYPASS],
      ['/fetch-to-other', BYPASS],
      ['/img-to-other', BYPASS],
      ['/sub-to-other', BYPASS],
    ]);
    expect(other.requests.map((r) => [r.method, r.url, r.headers['x-bypass']]).sort()).toEqual([
      ['GET', '/data', BYPASS],
      ['GET', '/pixel.svg', BYPASS],
    ]);
  });

  it('an app redirect to another origin never carries the Basic password: the page is refused before the redirect target is asked', async () => {
    await fresh();
    const outcome = await run(mkSpec('/basic-to-other'), { credentials: { username: USER, password: PASSWORD } });
    // positive control: the probe offered the password to the app origin (which answered with the redirect), and to nobody else
    expect(sent(app).filter((r) => r.url === '/basic-to-other').map((r) => r.authorization)).toEqual([BASIC]);
    expect(other.requests).toEqual([]);
    expect(outcome.findings.map((f) => f.target)).toEqual(['redirected-offsite']);
  });

  it('a Basic password also stays off the redirect target when headers are configured too', async () => {
    await fresh();
    await run(mkSpec('/basic-to-other'), { headers: { 'X-Bypass': BYPASS }, credentials: { username: USER, password: PASSWORD } });
    expect(sent(app).filter((r) => r.url === '/basic-to-other').map((r) => [r.bypass, r.authorization])).toEqual([[BYPASS, BASIC]]);
    expect(other.requests).toEqual([]);
  });

  // 5.1 M-16: the header route replaces the headers of a request with `{ ...request.headers(), ...configured }`; a version
  // that passed only the configured ones would drop the cookies of the saved sign-in without any other test noticing.
  it('the header route keeps the cookies of the saved sign-in on the same request that carries the header', async () => {
    await fresh();
    const stateFile = join(root, '.auth', 'user.json');
    await mkdir(join(root, '.auth'), { recursive: true });
    await writeFile(
      stateFile,
      JSON.stringify({ cookies: [{ name: 'session', value: 'test-user', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }),
    );
    const config = resolveConfig({ baseURL: app.url, auth: { user: { storageState: '.auth/user.json' } } }, root, null);
    const outcome = await executeRun(plan(mkSpec('/protected', 'auth: user\n'), { http: { headers: { 'X-Bypass': BYPASS } } }), {
      checks: [],
      log: silentLogger,
      browser,
      auth: createAuthStates(config, { browser, baseURL: app.url }),
    });
    expect(statusOf(outcome)).toBe(200); // the header got the page through
    const first = app.requests.find((r) => r.url === '/protected');
    expect(first?.headers['x-bypass']).toBe(BYPASS);
    expect(first?.headers.cookie).toContain('session=test-user');
  });

  it('basic auth credentials reach the page pass and the flows pass, and not an unrelated origin that challenges', async () => {
    await fresh();
    const flows: FlowExecutor = {
      async run(_page, input) {
        return { specId: input.spec.id, route: '/basic', flowId: input.flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1 };
      },
    };
    const spec = mkSpec('/basic', 'flows:\n  - id: f\n    steps: [Click x]\n');
    const http: HttpOptions = { credentials: { username: USER, password: PASSWORD } };
    const without = await executeRun(plan(spec), { checks: [], log: silentLogger, browser, flows });
    expect([statusOf(without), statusOf(without, 'flows')]).toEqual([401, 401]);
    await fresh();
    const outcome = await executeRun(plan(spec, { http }), { checks: [], log: silentLogger, browser, flows });
    expect([statusOf(outcome), statusOf(outcome, 'flows')]).toEqual([200, 200]);
    expect(sent(other).filter((r) => r.authorization !== undefined)).toEqual([]);
    expect(sent(other).map((r) => r.url)).toContain('/challenge.svg');
  });

  it('the link probe sends the headers too, so a protected page that is linked is not a broken link', async () => {
    await fresh();
    const spec = mkSpec('/open');
    const bare = await run(spec, undefined, [linkProbe]);
    expect(bare.findings.map((f) => f.target)).toEqual(['probe:401']);
    const outcome = await run(spec, { headers: { 'X-Bypass': BYPASS } }, [linkProbe]);
    expect(outcome.findings.map((f) => f.target)).toEqual(['probe:200']);
  });

  it('the link probe sends basic auth credentials', async () => {
    await fresh();
    const probeBasic: CheckPlugin = {
      ...linkProbe,
      create: (ctx) => {
        let status: number | null = null;
        return {
          async setup() {},
          async collect() {
            status = (await ctx.links.check(`${new URL(ctx.url).origin}/basic`)).status;
          },
          async evaluate() {
            return [{ checkId: 'broken-links', severity: 'info', gating: false, message: 'probe', target: `probe:${status}` }];
          },
        };
      },
    };
    const outcome = await run(mkSpec('/open'), { credentials: { username: USER, password: PASSWORD } }, [probeBasic]);
    expect(outcome.findings.map((f) => f.target)).toEqual(['probe:200']);
  });

  it('a crawl sends the headers to the start URL probe and every page', async () => {
    await fresh();
    const outcome = await executeRun(
      plan(mkSpec('/open'), {
        mode: 'crawl',
        targets: [],
        specs: [],
        http: { headers: { 'X-Bypass': BYPASS } },
        crawl: { startURL: `${app.url}/protected`, maxPages: 3, excludes: [], viewports: [1440] },
      }),
      { checks: [], log: silentLogger, browser },
    );
    expect(outcome.pages.map((p) => [p.route, p.status])).toEqual([['/protected', 200]]);
    expect(sent(app).filter((r) => r.url === '/protected').map((r) => r.bypass)).toEqual([BYPASS, BYPASS]);
  });

  it.each([
    // with no header or credential one probe context serves every origin (D205); with one, the plain context and the app's
    ['ignoreHTTPSErrors alone', { ignoreHTTPSErrors: true }, 1],
    // plus one before-load probe context for each of the two passes, which carry the header (F4)
    ['ignoreHTTPSErrors and a header', { ignoreHTTPSErrors: true, headers: { 'X-Bypass': BYPASS } }, 4],
  ] as const)('ignoreHTTPSErrors reaches every browser context and every link-probe context (%s)', async (_name, http, probeContexts) => {
    await fresh();
    const contexts: Array<{ ignoreHTTPSErrors?: boolean }> = [];
    const realNew = browser.newContext.bind(browser);
    const spyBrowser = vi.spyOn(browser, 'newContext').mockImplementation(async (options) => {
      contexts.push({ ...(options?.ignoreHTTPSErrors !== undefined ? { ignoreHTTPSErrors: options.ignoreHTTPSErrors } : {}) });
      return realNew(options);
    });
    const apis: Array<{ ignoreHTTPSErrors?: boolean }> = [];
    const realApi = pwRequest.newContext.bind(pwRequest);
    const spyApi = vi.spyOn(pwRequest, 'newContext').mockImplementation(async (options) => {
      apis.push({ ...(options?.ignoreHTTPSErrors !== undefined ? { ignoreHTTPSErrors: options.ignoreHTTPSErrors } : {}) });
      return realApi(options);
    });
    try {
      const flows: FlowExecutor = {
        async run(_page, input) {
          return { specId: input.spec.id, route: '/open', flowId: input.flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1 };
        },
      };
      await executeRun(plan(mkSpec('/open', 'flows:\n  - id: f\n    steps: [Click x]\n'), { http }), { checks: [], log: silentLogger, browser, flows });
    } finally {
      spyBrowser.mockRestore();
      spyApi.mockRestore();
    }
    expect(contexts).toEqual(Array.from({ length: 3 }, () => ({ ignoreHTTPSErrors: true }))); // the page pass, the drawing of the icon and the flows pass
    // one more than the link probes: the request for the icon
    expect(apis).toEqual(Array.from({ length: probeContexts + 1 }, () => ({ ignoreHTTPSErrors: true })));
  });

  it('a trace records no header value or password in its context options (the requests it sent are in its network log, which docs/config.md says)', async () => {
    await fresh();
    const withFinding: CheckPlugin = {
      id: 'overflow',
      listener: false,
      create: () => ({
        async setup() {},
        async collect() {},
        async evaluate() {
          return [{ checkId: 'overflow', severity: 'high', gating: true, message: 'stub', target: 'clip:h1' }];
        },
      }),
    };
    const outcome = await run(mkSpec('/basic'), { headers: { 'X-Bypass': BYPASS }, credentials: { username: USER, password: PASSWORD } }, [withFinding]);
    expect(statusOf(outcome)).toBe(200);
    const zip = join(root, outcome.pages[0]?.trace ?? 'no-trace.zip');
    const read = (name: string) => execFileSync('unzip', ['-p', zip, name], { maxBuffer: 1 << 26 }).toString();
    const options = read('trace.trace')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { type: string; options?: Record<string, unknown> })
      .find((entry) => entry.type === 'context-options')?.options;
    expect(options, 'the trace has a context-options entry').toMatchObject({ viewport: { width: 1440, height: 900 } });
    expect(Object.keys(options ?? {})).not.toContain('httpCredentials');
    expect(Object.keys(options ?? {})).not.toContain('extraHTTPHeaders');
    expect(JSON.stringify(options)).not.toContain(PASSWORD);
    expect(JSON.stringify(options)).not.toContain(BYPASS);
    expect(read('trace.network')).toContain(BYPASS); // the known limit: the network log shows the request as sent
  });

  describe('the sign-in setup script', () => {
    const setupConfig = async (http: HttpOptions | undefined) => {
      const dir = await makeTempDir('sj-http-auth-');
      await mkdir(join(dir, 'smokejumper'), { recursive: true });
      await writeFile(
        join(dir, 'smokejumper', 'auth.setup.ts'),
        `export default async ({ page, baseURL }: { page: { goto(u: string): Promise<{ status(): number } | null> }; baseURL: string }) => {\n` +
          `  const r = await page.goto(baseURL + '/protected');\n  if (r?.status() !== 200) throw new Error('setup page answered ' + r?.status());\n};\n`,
      );
      return resolveConfig(
        { baseURL: app.url, auth: { user: { storageState: '.auth/user.json', setup: 'smokejumper/auth.setup.ts' } }, ...(http ? { http } : {}) },
        dir,
        null,
      );
    };

    it('runs behind the same protection: it loads the protected page when http.headers is set', async () => {
      await fresh();
      const states = createAuthStates(await setupConfig({ headers: { 'X-Bypass': BYPASS } }), { browser, baseURL: app.url });
      const path = await states.storageStatePath('user');
      expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ cookies: [] });
    });

    it('fails with the page status when no http option is set (positive control)', async () => {
      await fresh();
      const states = createAuthStates(await setupConfig(undefined), { browser, baseURL: app.url });
      await expect(states.storageStatePath('user')).rejects.toThrow('setup page answered 401');
    });
  });
});
