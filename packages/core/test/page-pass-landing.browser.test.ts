import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runPagePass, type PagePassInput, type RawFinding } from '../src/index';
import { createInput, pagesDir, startPagePassServer, stubCheck } from './page-pass-harness';

describe('runPagePass', () => {
  let browser: Browser;
  let server: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startPagePassServer();
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });

  const input = createInput(() => ({ browser, server }));

  describe('where the page landed', () => {
    const jsPage = (script: string) =>
      `<!doctype html><html lang="en"><title>js</title><body><h1>js</h1><script>setTimeout(() => { ${script}; }, 100);</script></body></html>`;
    let foreign: TestServer;
    let sameOrigin: TestServer;
    beforeAll(async () => {
      foreign = await startServer({ routes: { '/landing': respond.html('<!doctype html><title>f</title><h1>Foreign</h1>') } });
      const ok = respond.html('<!doctype html><html lang="en"><title>ok</title><h1>ok</h1></html>');
      sameOrigin = await startServer({
        routes: {
          '/go-offsite': (req, res) => respond.redirect(`${foreign.url}/landing`)(req, res),
          '/go-login': respond.redirect('/login?next=%2Fgo-login'),
          '/go-sso': respond.redirect('/sso/start'),
          '/go-dashboard': respond.redirect('/dashboard'),
          // client-side redirects: the page loads, then a script sends the browser on while the pass waits for idle
          '/js-login': respond.html(jsPage("location.replace('/login')")),
          '/js-offsite': (req, res) => respond.html(jsPage(`location.replace('${foreign.url}/landing')`))(req, res),
          '/js-sso': respond.html(jsPage("location.replace('/sso/start')")),
          '/js-stay': respond.html(jsPage("document.title = 'still here'")),
          '/login': ok,
          '/sso/start': ok,
          '/dashboard': ok,
        },
      });
    });
    afterAll(async () => {
      await foreign.close();
      await sameOrigin.close();
    });

    const land = async (path: string, over: Partial<PagePassInput> = {}, findings: RawFinding[] = []) => {
      const calls: string[] = [];
      const r = await runPagePass(
        await input({
          route: path,
          url: `${sameOrigin.url}${path}`,
          key: 'landing@1440',
          checks: [stubCheck({ calls, findings })],
          ...over,
        }),
      );
      return { r, calls };
    };
    const trigger: RawFinding = { checkId: 'overflow', severity: 'high', gating: true, message: 'm', target: 'clip:#x' };

    it('a redirect to another origin gates and runs no checks there', async () => {
      const { r, calls } = await land('/go-offsite', {}, [trigger]);
      expect(foreign.requests.some((q) => q.url === '/landing')).toBe(true);
      expect(calls).toEqual(['setup']);
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0]).toMatchObject({
        checkId: 'page',
        target: 'redirected-offsite',
        severity: 'high',
        gating: true,
        route: '/go-offsite',
        viewport: 1440,
      });
      expect(r.findings[0]!.message).toContain(`${foreign.url}/landing`);
      expect(r.links).toEqual([]);
    });

    it.each([
      ['a server redirect', '/go-offsite'],
      ['a script after load', '/js-offsite'],
    ])('%s to another origin gates although an exclude glob names the path there', async (_how, path) => {
      const { r, calls } = await land(path, { leftOut: ['/landing'] }, [trigger]);
      expect(calls).toEqual(['setup']);
      expect(r.movedTo).toBeUndefined();
      expect(r.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-offsite', true]]);
    });

    it('a page of the site that moves to an excluded path is left out, with no finding (positive control)', async () => {
      const { r, calls } = await land('/go-dashboard', { leftOut: ['/dashboard'] }, [trigger]);
      expect([r.movedTo, r.findings, calls]).toEqual(['/dashboard', [], ['setup']]);
    });

    it('a page that lands on /login gates as redirected to the login page and runs no checks', async () => {
      const { r, calls } = await land('/go-login', {}, [trigger]);
      expect(calls).toEqual(['setup']);
      expect(r.findings).toHaveLength(1);
      expect(r.findings[0]).toMatchObject({ checkId: 'page', target: 'redirected-to-login', severity: 'high', gating: true, route: '/go-login' });
      expect(r.findings[0]!.message).toContain('redirected to the login page');
      expect(r.findings[0]!.message).toContain('/login');
    });

    it('a redirect to a page that is not a login path is an ordinary page', async () => {
      const { r, calls } = await land('/go-dashboard');
      expect(calls).toEqual(['setup', 'collect', 'evaluate']);
      expect(r.findings).toEqual([]);
      // but it is said: the checks ran on a page that is not the one that was asked for (final review A11)
      expect(r.warnings).toEqual(['landed on /dashboard instead of /go-dashboard; checked where it landed']);
    });

    it('a page that stays on its path adds no landing warning (positive control)', async () => {
      const { r } = await land('/dashboard');
      expect(r.warnings).toEqual([]);
    });

    // Final review A11: a spec with `auth` whose saved login expired is sent to a sign-in page the loginPaths list does
    // not know (`/sso/start`, `/session/new`), gets a 200 and must never pass with only a warning.
    describe('a spec with auth that lands on another path of the same origin', () => {
      const signedIn = async (): Promise<string> => {
        const dir = await makeTempDir('sj-auth-landing-');
        const state = join(dir, 'user.json');
        await writeFile(
          state,
          JSON.stringify({
            cookies: [{ name: 'session', value: 'stale', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
            origins: [],
          }),
        );
        return state;
      };

      it('gates as redirected elsewhere when the sign-in page is not a login path, and runs no check there', async () => {
        const storageState = await signedIn();
        const { r, calls } = await land('/go-sso', { storageState }, [trigger]);
        expect(calls).toEqual(['setup']);
        expect(r.findings).toHaveLength(1);
        expect(r.findings[0]).toMatchObject({ checkId: 'page', target: 'redirected-elsewhere', severity: 'high', gating: true, route: '/go-sso', viewport: 1440 });
        expect(r.findings[0]!.message).toContain('/sso/start');
        expect(r.findings[0]!.message).toContain('/go-sso');
        expect(r.warnings).toEqual([]);
        expect(r.links).toEqual([]);
      });

      it('gates a script that sends the page on after load', async () => {
        const storageState = await signedIn();
        const { r, calls } = await land('/js-sso', { storageState }, [trigger]);
        expect(calls).toEqual(['setup']);
        expect(r.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-elsewhere', true]]);
      });

      it.each([
        ['a server redirect', '/go-sso'],
        ['a script after load', '/js-sso'],
      ])('gates %s to an excluded path: the expired sign-in is not left out (D181)', async (_how, path) => {
        const storageState = await signedIn();
        const { r } = await land(path, { storageState, leftOut: ['/sso/**'] }, [trigger]);
        expect(r.movedTo).toBeUndefined();
        expect(r.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-elsewhere', true]]);
      });

      it('the same landing without a sign-in is left out (positive control)', async () => {
        const { r } = await land('/go-sso', { leftOut: ['/sso/**'] }, [trigger]);
        expect([r.movedTo, r.findings]).toEqual(['/sso/start', []]);
      });

      it('a login path still gates as redirected to the login page (the refresh keys on it)', async () => {
        const storageState = await signedIn();
        const { r } = await land('/go-login', { storageState }, [trigger]);
        expect(r.findings.map((f) => f.target)).toEqual(['redirected-to-login']);
      });

      it('a page that stays on its path is an ordinary page (positive control)', async () => {
        const storageState = await signedIn();
        const { r, calls } = await land('/dashboard', { storageState }, [trigger]);
        expect(calls).toEqual(['setup', 'collect', 'evaluate']);
        expect(r.findings.map((f) => f.checkId)).toEqual(['overflow']);
        expect(r.warnings).toEqual([]);
      });

      it('the same landing without auth stays a warning, not a finding (positive control)', async () => {
        const { r, calls } = await land('/go-sso', {}, [trigger]);
        expect(calls).toEqual(['setup', 'collect', 'evaluate']);
        expect(r.findings.map((f) => f.checkId)).toEqual(['overflow']);
        expect(r.warnings).toEqual(['landed on /sso/start instead of /go-sso; checked where it landed']);
      });
    });

    it('configured loginPaths replace the defaults', async () => {
      const sso = await land('/go-sso', { loginPaths: ['/sso/**'] });
      expect(sso.r.findings.map((f) => f.target)).toEqual(['redirected-to-login']);
      const defaults = await land('/go-login', { loginPaths: ['/sso/**'] });
      expect(defaults.r.findings).toEqual([]);
    });

    it('a login page requested directly is not a redirect', async () => {
      const { r, calls } = await land('/login');
      expect(calls).toEqual(['setup', 'collect', 'evaluate']);
      expect(r.findings).toEqual([]);
    });

    it('a script that sends the page to /login after load gates and runs no check on the login page', async () => {
      const { r, calls } = await land('/js-login', {}, [trigger]);
      expect(calls).toEqual(['setup']);
      expect(r.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-to-login', true]]);
      expect(r.links).toEqual([]);
    });

    it('a script that sends the page to another origin after load gates and runs no check there', async () => {
      const { r, calls } = await land('/js-offsite', {}, [trigger]);
      expect(calls).toEqual(['setup']);
      expect(r.findings.map((f) => [f.checkId, f.target, f.gating])).toEqual([['page', 'redirected-offsite', true]]);
    });

    it('a script that changes the page without leaving it is an ordinary page (positive control)', async () => {
      const { r, calls } = await land('/js-stay', {}, [trigger]);
      expect(calls).toEqual(['setup', 'collect', 'evaluate']);
      expect(r.findings.map((f) => f.checkId)).toEqual(['overflow']);
    });
  });

  it('a page that loads at once is requested once and yields no page finding', async () => {
    const own = await startServer({ dir: pagesDir });
    try {
      const r = await runPagePass(await input({ url: `${own.url}/basic.html`, checks: [stubCheck({})] }));
      expect(own.requests.filter((q) => q.url === '/basic.html')).toHaveLength(1);
      expect(r.findings).toEqual([]);
    } finally {
      await own.close();
    }
  });
});
