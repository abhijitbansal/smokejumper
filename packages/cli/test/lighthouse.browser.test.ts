import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchOwnBrowser, OWN_BROWSER_HOOK_MS, type OwnBrowser } from '../../../test/helpers/own-browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { CLEAN_PAGE, configYaml, latestRun, page, runCli, tempProject, type CliResult } from './helpers';

interface LighthousePage {
  route: string;
  viewport: number;
  lighthouse?: {
    formFactor: string;
    scores: { performance: number | null; accessibility: number | null; bestPractices: number | null; seo: number | null };
    opportunities: unknown[];
    report: string;
  };
}

const withLighthouse = (report: { pages: LighthousePage[] }): LighthousePage[] => report.pages.filter((p) => p.lighthouse !== undefined);
const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

const SKIP_NO_PORT = 'lighthouse: skipped: the browser was connected through SMOKEJUMPER_BROWSER_WS and SMOKEJUMPER_BROWSER_CDP_PORT is not set';
const SKIP_HTTP = "lighthouse: skipped: http.headers and http.credentials cannot be limited to the app's origin in a Lighthouse run";

const STATE = JSON.stringify({
  cookies: [{ name: 'sid', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
  origins: [],
});

// A real Lighthouse run on a loopback page takes 10 to 25 seconds (it loads the page, then throttles and traces it),
// and three of these tests run one: the default test timeout is far too short.
describe('run --lighthouse', { timeout: 120_000 }, () => {
  let server: TestServer;
  let started: OwnBrowser;
  beforeAll(async () => {
    started = await launchOwnBrowser();
    server = await startServer({
      routes: {
        '/': respond.html(CLEAN_PAGE),
        '/tokens': respond.html(page('<p>Loads a script</p><script src="/app.js?token=abc123"></script>')),
        '/app.js': respond.text(200, '/* nothing */', 'text/javascript'),
        '/login': respond.html(page('<p>Sign in</p>')),
        '/prefetch': respond.html(page(`<p>Prefetches</p><script>fetch('/api/auth/signout?_rsc=1');</script>`)),
        '/prefetch-me': (req, res) => {
          if ((req.headers.cookie ?? '').includes('sid=1')) return respond.html(page(`<p>Signed in</p><script>fetch('/api/auth/signout?_rsc=1');</script>`))(req, res);
          return respond.redirect('/login')(req, res);
        },
        '/api/auth/signout': respond.json(200, { signedOut: true }),
      },
    });
  }, OWN_BROWSER_HOOK_MS);
  afterAll(async () => {
    try {
      await server?.close();
    } finally {
      await started?.close();
    }
  }, OWN_BROWSER_HOOK_MS);

  /** the built CLI on the browser of this file, with its DevTools port unless `env` says otherwise */
  const runHere = (args: string[], opts: { cwd: string; env?: Record<string, string> }): Promise<CliResult> =>
    runCli(args, { cwd: opts.cwd, env: { SMOKEJUMPER_BROWSER_WS: started.wsEndpoint, SMOKEJUMPER_BROWSER_CDP_PORT: String(started.cdpPort), ...opts.env } });

  const config = (more: Record<string, unknown> = {}) => configYaml({ baseURL: server.url, viewports: [375, 768], ...more });
  const SIGNS_IN = { auth: { user: { storageState: 'auth/user.json' } } };
  const spec = (route: string, extra = '') => `---\nroute: ${route}\npurpose: test\nviewports: [375, 768]\n${extra}status: approved\n---\n`;
  const project = (route: string, settings: Record<string, unknown> = {}, specExtra = '', files: Record<string, string> = {}) =>
    tempProject({ 'smokejumper.config.yaml': config(settings), 'smokejumper/specs/page.md': spec(route, specExtra), ...files });

  it('run --lighthouse writes lighthouse/<key>.json and the four scores, on the browser the run used', async () => {
    const cwd = await project('/');
    const without = await runHere(['run', '--no-model'], { cwd });
    expect(without.code).toBe(0);

    const r = await runHere(['run', '--no-model', '--lighthouse'], { cwd });
    expect(r.code).toBe(without.code);
    const { report, dir } = await latestRun(cwd);
    expect(report.warnings).toEqual([]);

    // the narrowest viewport of the page holds it, and only that entry
    const held = withLighthouse(report);
    expect(held.map((p) => [p.route, p.viewport])).toEqual([['/', 375]]);
    const summary = held[0]?.lighthouse;
    expect(summary?.formFactor).toBe('mobile');
    expect(summary?.report).toBe('lighthouse/index@375.json');
    expect(typeof summary?.scores.performance).toBe('number');
    for (const score of Object.values(summary?.scores ?? {})) {
      expect(score === null || (typeof score === 'number' && score >= 0 && score <= 1)).toBe(true);
    }

    const lhr = JSON.parse(await readFile(join(dir, 'lighthouse', 'index@375.json'), 'utf8')) as { requestedUrl: string; userAgent: string };
    expect(lhr.requestedUrl).toBe(`${server.url}/`);
    // one browser: Lighthouse measured the Chromium that the run used, which is the one of this file
    const browser = await chromium.connect(started.wsEndpoint);
    try {
      expect(lhr.userAgent).toContain(`HeadlessChrome/${browser.version()}`);
    } finally {
      await browser.close();
    }
    expect(await readFile(join(dir, 'report.html'), 'utf8')).toContain('Lighthouse (advisory)');
  });

  it('a connected browser with no SMOKEJUMPER_BROWSER_CDP_PORT skips Lighthouse with a warning', async () => {
    const cwd = await project('/');
    const r = await runHere(['run', '--no-model', '--lighthouse'], { cwd, env: { SMOKEJUMPER_BROWSER_CDP_PORT: '' } });
    expect(r.code).toBe(0);
    const { report, dir } = await latestRun(cwd);
    expect(report.warnings).toEqual([SKIP_NO_PORT]);
    expect(await exists(join(dir, 'lighthouse'))).toBe(false);
    expect(withLighthouse(report)).toEqual([]);
    // control: the pages were visited, so the skip is the only reason there is no result
    expect(report.pages.map((p: LighthousePage) => p.viewport)).toEqual([375, 768]);
  });

  // D304: Lighthouse loads a page in the browser's default context, out of reach of the guard of a page pass, so a route
  // that a spec signs in is not measured: a script of the page could sign the account out with the session
  describe('a page whose script fetches the sign-out path', () => {
    const lighthouseRequestsOfSignout = () =>
      server.requests.filter((q) => q.url.split('?')[0] === '/api/auth/signout' && String(q.headers['user-agent']).includes('Android'));

    it('an anonymous route is measured, and the Lighthouse tab does request that path (the control of the next test)', async () => {
      server.requests.length = 0;
      const cwd = await project('/prefetch');
      const r = await runHere(['run', '--no-model', '--lighthouse'], { cwd });
      expect(r.code).toBe(0);
      const { report } = await latestRun(cwd);
      expect(withLighthouse(report).map((p) => [p.route, p.viewport])).toEqual([['/prefetch', 375]]);
      expect(lighthouseRequestsOfSignout()).toHaveLength(1);
    });

    it('a route that a spec signs in is skipped with a warning: nothing carries the session to that path, and the page pass still ran', async () => {
      server.requests.length = 0;
      const cwd = await project('/prefetch-me', SIGNS_IN, 'auth: user\n', { 'auth/user.json': STATE });
      const r = await runHere(['run', '--no-model', '--lighthouse'], { cwd });
      expect(r.code).toBe(0);
      const { report, dir } = await latestRun(cwd);
      const signout = server.requests.filter((q) => q.url.split('?')[0] === '/api/auth/signout');
      expect(signout.filter((q) => q.headers.cookie !== undefined)).toEqual([]); // no request with the session reached it
      expect(lighthouseRequestsOfSignout()).toEqual([]);
      expect(report.warnings).toContain(
        'lighthouse: skipped /prefetch-me: its page is signed in, and the requests of a Lighthouse run cannot be kept from a logout or delete path',
      );
      expect(withLighthouse(report)).toEqual([]);
      expect(await exists(join(dir, 'lighthouse'))).toBe(false);
      // positive controls: the page pass loaded the page with the session and stopped the request, and said so
      expect(server.requests.some((q) => q.url === '/prefetch-me' && q.headers.cookie === 'sid=1')).toBe(true);
      expect(report.run.safety.skippedPaths).toEqual(['/api/auth/signout']);
    });
  });

  // D322 (4): a crawl signed in with --auth has no spec that says so, but its pages are signed in all the same. Lighthouse
  // would load them anonymously, be sent to /login and put the login page's scores on the page's entry.
  describe('crawl --auth --lighthouse', () => {
    const crawlProject = () =>
      tempProject({ 'smokejumper.config.yaml': config(SIGNS_IN), 'auth/user.json': STATE });

    it('skips a route the crawl visited signed in, with the warning, and attaches no scores to it', async () => {
      server.requests.length = 0;
      const cwd = await crawlProject();
      const r = await runHere(['crawl', `${server.url}/prefetch-me`, '--auth', 'user', '--lighthouse', '--viewports', '375'], { cwd });
      expect(r.code).toBe(0);
      const { report, dir } = await latestRun(cwd);
      expect(report.warnings).toContain(
        'lighthouse: skipped /prefetch-me: its page is signed in, and the requests of a Lighthouse run cannot be kept from a logout or delete path',
      );
      expect(withLighthouse(report)).toEqual([]);
      expect(await exists(join(dir, 'lighthouse'))).toBe(false);
      // nothing in the Lighthouse tab (Android user agent) reached the server, and the crawl itself loaded the page signed in
      expect(server.requests.filter((q) => String(q.headers['user-agent']).includes('Android') && q.url === '/login')).toEqual([]);
      expect(server.requests.some((q) => q.url === '/prefetch-me' && q.headers.cookie === 'sid=1')).toBe(true);
      expect(report.run.crawlAuth).toBe('user');
    });

    it('the same crawl without --auth is measured: the skip is for the sign-in alone (positive control)', async () => {
      const cwd = await crawlProject();
      const r = await runHere(['crawl', `${server.url}/prefetch`, '--lighthouse', '--viewports', '375'], { cwd });
      expect(r.code).toBe(0);
      const { report } = await latestRun(cwd);
      expect(withLighthouse(report).map((p) => p.route)).toEqual(['/prefetch']);
    });
  });

  it('http.headers set in the config skips Lighthouse', async () => {
    const cwd = await project('/', { http: { headers: { 'x-bypass': 'k' } } });
    const r = await runHere(['run', '--no-model', '--lighthouse'], { cwd });
    expect(r.code).toBe(0);
    const { report, dir } = await latestRun(cwd);
    expect(report.warnings).toEqual([SKIP_HTTP]);
    expect(await exists(join(dir, 'lighthouse'))).toBe(false);
    expect(withLighthouse(report)).toEqual([]);
    expect(report.pages.map((p: LighthousePage) => p.viewport)).toEqual([375, 768]);
  });

  it('the Lighthouse JSON holds no token from a URL', async () => {
    const cwd = await project('/tokens');
    const r = await runHere(['run', '--no-model', '--lighthouse'], { cwd });
    expect(r.code).toBe(0);
    const { report, dir } = await latestRun(cwd);
    expect(withLighthouse(report).map((p) => p.lighthouse?.report)).toEqual(['lighthouse/tokens@375.json']);
    const text = await readFile(join(dir, 'lighthouse', 'tokens@375.json'), 'utf8');
    // control: the script was loaded, so the URL is in the file; the token is not
    // booleans, not `toContain(text)`: a failure would print the whole file, which is megabytes of base64 screenshots
    expect(text.includes('/app.js?token=REDACTED'), 'the script URL is in the file with its token redacted').toBe(true);
    expect(text.includes('abc123'), 'the token is nowhere in the file').toBe(false);
  });
});
