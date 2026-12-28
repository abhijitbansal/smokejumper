// `redirectsTo` (D571): a page that a spec says should send the visitor on. Real browser, loopback servers only.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { countPhrase, countRun, executeRun, runPagePass, silentLogger, type CheckPlugin, type FlowExecutor, type PagePassInput, type RawFinding, type RunOutcome } from '../src/index';
import { createInput, stubCheck } from './page-pass-harness';
import { basePlanOf, freshRunDir, mkSpecIn, page } from './run-harness';

const jsPage = (to: string): string => `<!doctype html><html lang="en"><title>js</title><body><h1>js</h1><script>setTimeout(() => location.replace('${to}'), 100);</script></body></html>`;

describe('a page that a spec expects to redirect', () => {
  let browser: Browser;
  let server: TestServer;
  let foreign: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    foreign = await startServer({ routes: { '/landing': page('Foreign') } });
    server = await startServer({
      routes: {
        '/old': respond.redirect('/home?from=old'),
        '/home': page('Home', '<a href="/about">about</a>'),
        '/about': page('About'),
        '/js-old': respond.html(jsPage('/home')),
        '/orders': respond.redirect('/orders/7'),
        '/orders/7': page('Order'),
        '/go-login': respond.redirect('/login?next=%2Fgo-login'),
        '/go-dashboard': respond.redirect('/dashboard'),
        '/go-offsite': (req, res) => respond.redirect(`${foreign.url}/landing`)(req, res),
        '/go-missing': respond.redirect('/nothing-here'),
        '/nothing-here': respond.status(404),
        '/limited': respond.status(429),
        '/login': page('Sign in'),
        '/dashboard': page('Dashboard'),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
    await foreign.close();
  });

  const input = createInput(() => ({ browser, server }));
  const trigger: RawFinding = { checkId: 'overflow', severity: 'high', gating: true, message: 'm', target: 'clip:#x' };

  const land = async (path: string, over: Partial<PagePassInput> = {}) => {
    const calls: string[] = [];
    const r = await runPagePass(await input({ route: path, url: `${server.url}${path}`, key: 'landing@1440', checks: [stubCheck({ calls, findings: [trigger] })], ...over }));
    return { r, calls, kinds: r.findings.map((f) => [f.checkId, f.target, f.gating]) };
  };
  const signedIn = async (): Promise<string> => {
    const state = join(await makeTempDir('sj-redirect-'), 'user.json');
    await writeFile(state, JSON.stringify({ cookies: [{ name: 'session', value: 'x', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }));
    return state;
  };

  it.each([
    ['a server redirect', '/old', '/home', '/home', '/home?from=old'],
    ['a script after load', '/js-old', '/home', '/home', '/home'],
    ['a route pattern', '/orders', '/orders/[id]', '/orders/7', '/orders/7'],
    ['a sign-in page that the spec asks for', '/go-login', '/login', '/login', '/login?next=%2Fgo-login'],
  ])('passes %s that lands where the spec says, and measures nothing there', async (_how, path, redirectsTo, to, landed) => {
    const { r, calls } = await land(path, { redirectsTo });

    expect([r.findings, r.warnings, calls]).toEqual([[], [], ['setup']]);
    expect(r.page.redirect).toEqual({ to, expected: true });
    expect([r.page.metrics, r.page.screenshot, r.page.incomplete]).toEqual([{}, undefined, undefined]);
    expect(r.links).toEqual([`${server.url}${landed}`]);
  });

  it('passes a signed-in page that lands where its spec says, which would else read as a lost sign-in', async () => {
    const storageState = await signedIn();

    const { r, kinds } = await land('/go-dashboard', { storageState, redirectsTo: '/dashboard' });

    expect([kinds, r.page.redirect]).toEqual([[], { to: '/dashboard', expected: true }]);
  });

  it.each([
    ['lands somewhere else', '/go-dashboard', 'wrong-redirect', 'Page did not redirect as the spec expects: /go-dashboard landed on /dashboard, not on /home'],
    ['does not redirect at all', '/dashboard', 'wrong-redirect', 'Page did not redirect as the spec expects: /dashboard stayed where it is, expected /home'],
  ])('gates a page that %s, naming what was expected, and checks nothing on it', async (_how, path, target, message) => {
    const { r, calls, kinds } = await land(path, { redirectsTo: '/home' });

    expect(kinds).toEqual([['page', target, true]]);
    expect(r.findings[0]!.message).toBe(message);
    expect([calls, r.page.redirect, r.links]).toEqual([['setup'], undefined, []]);
  });

  it.each([
    ['the login page', '/go-login', 'redirected-to-login'],
    ['another origin', '/go-offsite', 'redirected-offsite'],
  ])('a landing on %s that the spec does not expect stays that failure, and says what was expected', async (_where, path, target) => {
    const { r, kinds } = await land(path, { redirectsTo: '/home' });

    expect(kinds).toEqual([['page', target, true]]);
    expect(r.findings[0]!.message).toContain('(the spec expects a redirect to /home)');
  });

  it('runs the checks where the expected redirect ends on an error page', async () => {
    const { r, calls, kinds } = await land('/go-missing', { redirectsTo: '/nothing-here' });

    expect([r.page.status, calls, kinds]).toEqual([404, ['setup', 'collect', 'evaluate'], [['overflow', 'clip:#x', true]]]);
    expect(r.page.redirect).toEqual({ to: '/nothing-here', expected: false });
  });

  it('reads a refused page as not checked, not as a redirect that did not happen', async () => {
    const { r, kinds } = await land('/limited', { redirectsTo: '/home', crawl: true });

    expect([kinds, r.page.incomplete]).toEqual([[], ['refused']]);
  });

  it('without the key, names the redirect on the page it checked where it landed', async () => {
    const { r, calls } = await land('/go-dashboard');

    expect([calls, r.page.redirect]).toEqual([['setup', 'collect', 'evaluate'], { to: '/dashboard', expected: false }]);
  });

  it('gives a page that stays where it is no redirect (positive control)', async () => {
    const { r } = await land('/dashboard');

    expect(Object.hasOwn(r.page, 'redirect')).toBe(false);
  });

  describe('in a run', () => {
    const run = async (mode: 'run' | 'crawl', frontmatter: string, start = '/old'): Promise<RunOutcome> => {
      const root = await freshRunDir();
      const spec = mkSpecIn(root, 'old', `route: ${start}\npurpose: p\n${frontmatter}\nstatus: approved`);
      const over = mode === 'run'
        ? { specs: [spec], targets: [{ spec, url: start, viewports: [1440], flowViewport: null }] }
        : { mode, specs: [spec], crawl: { startURL: `${server.url}${start}`, maxPages: 10, excludes: [], viewports: [1440] } };
      return executeRun(basePlanOf(server, root, over), { checks: [stubCheck({})], log: silentLogger, browser });
    };
    const seen = (outcome: RunOutcome) => outcome.pages.map((p) => [p.route, p.redirect]).sort();

    /** A run of a spec with one flow, on a check that reports wherever it is asked to look. */
    const runFlow = async (start: string, redirectsTo: string) => {
      const root = await freshRunDir();
      const spec = mkSpecIn(root, 'old', `route: ${start}\npurpose: p\nredirectsTo: ${redirectsTo}\nflows:\n  - { id: look, steps: [look] }\nstatus: approved`);
      const ran: string[] = [];
      const flows: FlowExecutor = {
        run: async (at, { flow }) => {
          ran.push(new URL(at.url()).pathname);
          return { specId: spec.id, route: spec.frontmatter.route, flowId: flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 0 };
        },
      };
      const listener: CheckPlugin = { ...stubCheck({ id: 'console', findings: [{ ...trigger, checkId: 'console', target: 'error:x' }] }), listener: true };
      const outcome = await executeRun(basePlanOf(server, root, { specs: [spec], targets: [{ spec, url: start, viewports: [], flowViewport: 1440 }] }), { checks: [listener], flows, log: silentLogger, browser });
      return { ran, statuses: outcome.flows.map((f) => f.status), kinds: outcome.findings.map((f) => [f.checkId, f.target]) };
    };

    it('runs the flows of a spec where its expected redirect lands, and measures nothing there', async () => {
      expect(await runFlow('/go-login', '/login')).toEqual({ ran: ['/login'], statuses: ['passed'], kinds: [] });
    });

    it('runs no flow of a spec whose page did not redirect as expected', async () => {
      expect(await runFlow('/dashboard', '/home')).toEqual({ ran: [], statuses: ['error'], kinds: [['page', 'wrong-redirect']] });
    });

    it('passes a spec that redirects, and does not count its route as a checked page', async () => {
      const outcome = await run('run', 'redirectsTo: /home');

      expect([outcome.findings, seen(outcome)]).toEqual([[], [['/old', { to: '/home', expected: true }]]]);
      const counts = countRun({ ...outcome, findings: [] });
      expect([counts.pageChecks, counts.redirected, counts.notChecked]).toEqual([0, 1, 0]);
      expect(countPhrase(counts)).toBe('0 page checks; 1 route redirects as expected');
    });

    it('a crawl reads the destination of a start page that redirects as expected, and checks it', async () => {
      const outcome = await run('crawl', 'redirectsTo: /home');

      expect(outcome.findings).toEqual([]);
      expect(seen(outcome)).toEqual([['/about', undefined], ['/home', undefined], ['/old', { to: '/home', expected: true }]]);
      const counts = countRun({ ...outcome, findings: [] });
      expect(countPhrase(counts)).toBe('3 routes at 1 screen size, 2 checks; 1 route redirects as expected');
    });

    it.each([
      ['the sign-in of the visit', 'redirectsTo:\n  none: /home\n  admin: /admin', { to: '/home', expected: true }, []],
      ['a sign-in the map does not name', 'redirectsTo:\n  admin: /admin', { to: '/home', expected: false }, []],
    ])('takes from a map the target of %s', async (_what, frontmatter, redirect, findings) => {
      const outcome = await run('run', frontmatter);

      expect([seen(outcome), outcome.findings]).toEqual([[['/old', redirect]], findings]);
    });
  });
});
