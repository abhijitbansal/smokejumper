import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { request as pwRequest, type Browser, type BrowserContext } from 'playwright';
import { vi } from 'vitest';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, silentLogger, type CheckPlugin, type RawFinding, type RunPlan } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

export const page = (title: string, body = '') =>
  respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`);

export function findingCheck(opts: { forPath: string; suppressedBy?: { pattern: string } }): CheckPlugin {
  return {
    id: 'overflow',
    listener: false,
    create: (ctx) => ({
      async setup() {},
      async collect() {},
      async evaluate(): Promise<RawFinding[]> {
        if (new URL(ctx.url).pathname !== opts.forPath) return [];
        return [
          {
            checkId: 'overflow',
            severity: 'high',
            gating: opts.suppressedBy === undefined,
            message: 'stub',
            target: 'clip:h1',
            selector: 'h1',
            ...(opts.suppressedBy ? { suppressedBy: opts.suppressedBy } : {}),
          },
        ];
      },
    }),
  };
}

/**
 * Stands in for TLS in front of a plain loopback server, so a test can watch an http start URL upgrade to https
 * without a certificate. For the one `port`: link probes fetch the http server but report the https URL they landed
 * on, and browser requests for https://localhost:<port> are served from the http server (a redirect becomes a script
 * navigation to the same Location).
 * Pass the returned `browser` to executeRun and call `restore` when done.
 */
export function tlsFront(browser: Browser, port: number, hosts: string[] = ['localhost']): { browser: Browser; restore: () => void } {
  // every host in `hosts` (`localhost`, `www.localhost`) is served over "https" from the one http server
  const toHttp = (url: string): string => hosts.reduce((u, h) => u.replace(`https://${h}:${port}`, `http://${h}:${port}`), url);
  const toHttps = (url: string): string => hosts.reduce((u, h) => u.replace(`http://${h}:${port}`, `https://${h}:${port}`), url);
  const httpsHosts = new RegExp(`^https://(${hosts.map((h) => h.replace(/\./g, '\\.')).join('|')}):${port}/`);
  const bound = <T extends object>(target: T, key: string | symbol): unknown => {
    const value: unknown = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  };
  const realNewContext = pwRequest.newContext.bind(pwRequest);
  const spy = vi.spyOn(pwRequest, 'newContext').mockImplementation(async (options) => {
    const api = await realNewContext(options);
    return new Proxy(api, {
      get: (target, key) => {
        if (key !== 'fetch') return bound(target, key);
        return async (url: string, fetchOptions: Parameters<typeof target.fetch>[1]) => {
          const res = await target.fetch(toHttp(url), fetchOptions);
          return new Proxy(res, {
            get: (resTarget, resKey) => (resKey === 'url' ? () => toHttps(resTarget.url()) : bound(resTarget, resKey)),
          });
        };
      },
    });
  });
  const serveFromHttp = async (context: BrowserContext): Promise<void> => {
    await context.route(httpsHosts, async (route) => {
      const res = await fetch(route.request().url().replace(/^https:\/\/[^/]+/, `http://127.0.0.1:${port}`), { redirect: 'manual' });
      const location = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && location) {
        // Playwright does not route the request that follows a fulfilled redirect, so the browser is sent on by script
        await route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><script>location.replace(${JSON.stringify(location)})</script>` });
        return;
      }
      await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) });
    });
  };
  const wrapped = new Proxy(browser, {
    get: (target, key) => {
      if (key !== 'newContext') return bound(target, key);
      return async (options: Parameters<Browser['newContext']>[0]) => {
        const context = await target.newContext(options);
        await serveFromHttp(context);
        return context;
      };
    },
  });
  return { browser: wrapped, restore: () => spy.mockRestore() };
}

/**
 * A loopback server whose `held` pages answer only when the test releases them (a latch, not a timer), and that
 * counts how many of them are waiting at once. A `plain` page answers at once.
 */
export async function startLatchedServer(held: string[], plain: string[] = []) {
  const gates = new Map<string, { opened: Promise<void>; open: () => void; left: Promise<void>; leave: () => void }>();
  for (const path of held) {
    let open: () => void = () => {};
    let leave: () => void = () => {};
    const opened = new Promise<void>((resolve) => (open = resolve));
    const left = new Promise<void>((resolve) => (leave = resolve));
    gates.set(path, { opened, open, left, leave });
  }
  const waiting: string[] = []; // held pages that were asked for and not released yet, in arrival order
  let peak = 0;
  const routes: Record<string, RouteHandler> = {};
  for (const path of held) {
    routes[path] = async (req, res) => {
      waiting.push(path);
      peak = Math.max(peak, waiting.length);
      await gates.get(path)?.opened;
      waiting.splice(waiting.indexOf(path), 1);
      gates.get(path)?.leave();
      return page(path)(req, res);
    };
  }
  for (const path of plain) routes[path] = page(path);
  const server = await startServer({ routes });
  return {
    ...server,
    /** How many held pages are being waited on right now. */
    inFlight: (): number => waiting.length,
    /** The most held pages that were ever waited on at once. */
    peak: (): number => peak,
    /** The held page that has waited longest. */
    oldest: (): string | undefined => waiting[0],
    /** Lets the page go without waiting for the server to answer it. */
    open: (path: string): void => gates.get(path)?.open(),
    /** Lets the page go and resolves once it is no longer counted in `inFlight`. */
    release: async (path: string): Promise<void> => {
      gates.get(path)?.open();
      await gates.get(path)?.left;
    },
    releaseAll: (): void => gates.forEach((gate) => gate.open()),
  };
}

/** The two loopback servers of the executeRun tests: `other` (a second origin) and `server` (the site every test crawls or runs). */
export async function startRunServers(): Promise<{ server: TestServer; other: TestServer }> {
  const other = await startServer({ routes: { '/x': page('Elsewhere') } });
  const server = await startServer({
    routes: {
      '/': page('Home', '<a href="/a">a</a> <a href="/b/">b slash</a> <a href="/missing">missing</a> <a href="/logout">logout</a> <a href="/redir-same">same</a> <a href="/redir-cross">cross</a> <a href="/file.pdf">pdf</a> <a href="/a?x=1">aq</a>'),
      '/a': page('A', '<a href="/c">c</a> <a href="/">home</a>'),
      '/dyn': page('Dyn', '<a href="/p/1">one</a> <a href="/p/2">two</a>'),
      '/p/1': page('P1'),
      '/p/2': page('P2'),
      '/b': page('B'),
      '/c': page('C'),
      '/logout': respond.status(404),
      '/redir-same': respond.redirect('/b'),
      '/redir-cross': (req, res) => respond.redirect(`${other.url}/x`)(req, res),
      '/file.pdf': respond.text(200, '%PDF', 'application/pdf'),
      '/whoami': page('who'),
      '/login': respond.cookie('session', 'from-setup', page('Login')),
      // /members wants the cookie only a working sign-in sets; the two setup routes decide whether it does
      '/members': (req, res) =>
        (req.headers.cookie ?? '').includes('members-session=fresh') ? page('Members')(req, res) : respond.redirect('/login')(req, res),
      '/setup-fresh': respond.cookie('members-session', 'fresh', page('Signed in')),
      '/setup-stale': page('Still signed out'),
    },
  });
  return { server, other };
}

/** A spec read from the frontmatter text, as if it sat in `root/specs`. */
export const mkSpecIn = (root: string, name: string, frontmatter: string): Spec =>
  parseSpec(`---\n${frontmatter}\n---\n`, join(root, 'specs', `${name}.md`), root).spec;

/** A run plan against `server` with the defaults of these tests. */
export const basePlanOf = (server: TestServer, root: string, over: Partial<RunPlan> = {}): RunPlan => ({
  mode: 'run',
  baseURL: server.url,
  targets: [],
  specs: [],
  excludes: [],
  concurrency: 2,
  devServer: false,
  runDir: root,
  deadline: Date.now() + 120_000,
  lostWaitMs: 0,
  ...over,
});

/** A fresh run directory with a `specs` folder. */
export async function freshRunDir(): Promise<string> {
  const root = await makeTempDir('sj-run-');
  await mkdir(join(root, 'specs'), { recursive: true });
  return root;
}

/** What the signed-in safety tests share: the destructive paths, a saved sign-in, a probing check, a home site and a crawl of it. */
export function signedInCrawl(ctx: {
  browser: () => Browser;
  root: () => string;
  mkSpec: (name: string, frontmatter: string) => Spec;
  basePlan: (over?: Partial<RunPlan>) => RunPlan;
  fresh: () => Promise<void>;
}) {
  const DESTRUCTIVE = ['/Account/LogOff', '/account/delete', '/logout', '/users/sign_out'];
  const SIGNED_IN = `${JSON.stringify({ cookies: [{ name: 'sj_session', value: 'abc', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] })}\n`;
  /** A check that probes `/bye` through the link cache of the pass of `/`, as broken-links probes the links of a page. */
  const probeBye: CheckPlugin = {
    id: 'broken-links',
    listener: false,
    create: (ctx) => ({
      async setup() {},
      async collect() {
        if (new URL(ctx.url).pathname === '/') await ctx.links.check(`${ctx.origin}/bye`);
      },
      async evaluate(): Promise<RawFinding[]> {
        return [];
      },
    }),
  };
  const requestedPaths = (site: TestServer) => site.requests.map((q) => q.url.split('?')[0]);
  const homeSite = () =>
    startServer({
      routes: {
        '/': page('Home', '<a href="/users/sign_out">out</a> <a href="/Account/LogOff">off</a> <a href="/account/delete">delete</a> <a href="/bye">bye</a> <a href="/about">about</a>'),
        '/bye': respond.redirect('/logout'),
        '/about': page('About'),
      },
    });

  /**
   * A crawl of `site` from `startPath`; the page of each of `routes` has a spec that signs in with a state file when
   * `signedIn`. A link is probed with the sign-in of the spec of its own path, so every path the test follows has one.
   */
  const crawl = async (site: TestServer, startPath: string, signedIn: boolean, routes: string[] = [startPath]) => {
    await ctx.fresh();
    const stateFile = join(ctx.root(), 'state.json');
    await writeFile(stateFile, SIGNED_IN);
    const specs = routes.map((route, i) => ctx.mkSpec(`s${i}`, `route: ${route}\npurpose: p\n${signedIn ? 'auth: user\n' : ''}status: approved`));
    return executeRun(
      ctx.basePlan({ mode: 'crawl', baseURL: site.url, specs, crawl: { startURL: `${site.url}${startPath}`, maxPages: 10, excludes: [], viewports: [1440] } }),
      { checks: [probeBye], log: silentLogger, browser: ctx.browser(), auth: { storageStatePath: async () => stateFile } },
    );
  };
  return { DESTRUCTIVE, SIGNED_IN, probeBye, requestedPaths, homeSite, crawl };
}
