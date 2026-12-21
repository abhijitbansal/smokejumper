import { randomUUID } from 'node:crypto';
import { access, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { startWsCutter } from '../../../test/helpers/ws-cutter';
import { BUGGY_PAGE, CLEAN_PAGE, latestRun, page, runCli, tempProject } from './helpers';

describe('smokejumper CLI (built dist/cli.js)', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({
      routes: {
        '/clean': respond.html(CLEAN_PAGE),
        '/buggy': respond.html(BUGGY_PAGE),
        '/a': respond.html(page('<p>a</p>')),
      },
    });
  });
  afterAll(() => server.close());

  describe('argument errors', () => {
    it('exits 2 for an unknown flag and lists the accepted flags', async () => {
      const cwd = await tempProject();
      const r = await runCli(['crawl', server.url, '--bogus'], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("unknown option '--bogus'");
      for (const flag of ['--max-pages', '--viewports', '--dev-server', '--json', '--config', '--cwd']) {
        expect(r.stderr, flag).toContain(flag);
      }
    });

    it('exits 2 for an unknown command and lists the commands', async () => {
      const r = await runCli(['frobnicate'], { cwd: await tempProject() });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("unknown command 'frobnicate'");
      expect(r.stderr).toMatch(/accepted commands:.*crawl.*run/);
    });

    it('exits 2 for a missing url, a bad url and bad viewports', async () => {
      const cwd = await tempProject();
      expect((await runCli(['crawl'], { cwd })).code).toBe(2);
      expect((await runCli(['crawl', 'not a url'], { cwd })).code).toBe(2);
      for (const bad of ['abc', '100', '375,99999', '']) {
        const r = await runCli(['crawl', server.url, '--viewports', bad], { cwd });
        expect(r.code, bad).toBe(2);
        expect(r.stderr, bad).toMatch(/viewports/);
      }
      expect((await runCli(['crawl', server.url, '--max-pages', '0'], { cwd })).code).toBe(2);
    });

    it('prints help and the version with exit 0', async () => {
      const cwd = await tempProject();
      const help = await runCli(['--help'], { cwd });
      expect(help.code).toBe(0);
      expect(help.stdout).toContain('crawl');
      expect(help.stdout).toContain('run');
      expect((await runCli(['--version'], { cwd })).code).toBe(0);
    });
  });

  describe('crawl', () => {
    it('exits 0 on a clean site and writes report.json, report.html and latest.txt', async () => {
      const cwd = await tempProject();
      const r = await runCli(['crawl', `${server.url}/clean`, '--viewports', '1440'], { cwd });
      expect(r.stderr).toContain('PASS');
      expect(r.code).toBe(0);
      const run = await latestRun(cwd);
      expect(run.report.schemaVersion).toBe(1);
      expect(run.report.summary).toMatchObject({ gating: 0, pages: 1, exitCode: 0 });
      await access(join(run.dir, 'report.html'));
      await access(join(run.dir, 'screenshots'));
    });

    it('exits 1 with gating findings (also proves in-page code survives the bundle, D77) and prints a summary', async () => {
      const cwd = await tempProject();
      const r = await runCli(['crawl', `${server.url}/buggy`, '--viewports', '375,1440'], { cwd });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('FAIL');
      expect(r.stderr).toContain('overflow');
      const { report } = await latestRun(cwd);
      const sources = report.findings.map((f: { source: string; gating: boolean }) => `${f.source}:${f.gating}`);
      expect(sources).toContain('overflow:true');
      // no config: an accessibility violation is reported and does not gate (D408)
      expect(sources).toContain('a11y:false');
      expect(sources).not.toContain('a11y:true');
      expect(report.findings.find((f: { source: string }) => f.source === 'a11y').details.ruleId).toBe('label');
      expect(report.findings.find((f: { source: string }) => f.source === 'overflow').viewports).toEqual([375]);
    });

    it('takes checks.a11y.gate of the config in a crawl of its baseURL: the unlabelled input then fails it (D408)', async () => {
      const cwd = await tempProject({ 'smokejumper.config.mjs': `export default ${JSON.stringify({ baseURL: server.url, checks: { a11y: { gate: true } } })};\n` });
      const r = await runCli(['crawl', `${server.url}/buggy`, '--viewports', '1440'], { cwd });
      expect(r.code).toBe(1);
      const { report } = await latestRun(cwd);
      expect(report.findings.filter((f: { gating: boolean }) => f.gating).map((f: { source: string }) => f.source)).toEqual(['a11y']);
    });

    it('--json prints the report on stdout', async () => {
      const cwd = await tempProject();
      const r = await runCli(['crawl', `${server.url}/clean`, '--viewports', '1440', '--json'], { cwd });
      expect(r.code).toBe(0);
      expect(JSON.parse(r.stdout).summary.exitCode).toBe(0);
    });

    describe('a URL that is not the config baseURL', () => {
      let foreign: TestServer;
      beforeAll(async () => {
        foreign = await startServer({
          routes: {
            '/clean': respond.html(page('<p><a href="/a">a</a></p>')),
            '/a': respond.html(CLEAN_PAGE),
            '/buggy': respond.html(BUGGY_PAGE),
          },
        });
      });
      afterAll(() => foreign.close());

      const SPEC = (route: string, auth: string) => `---\nroute: ${route}\npurpose: test\nstatus: approved\nauth: ${auth}\n---\n`;
      /** A saved sign-in whose cookie is for 127.0.0.1; cookies are not port-scoped, so every loopback test server is a match. */
      const savedState = (token: string) =>
        `${JSON.stringify({ cookies: [{ name: 'sj_session', value: token, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] })}\n`;

      /**
       * A project whose specs sign in; `auth/setup.mjs` leaves a marker file the moment it is imported, and
       * `auth/kept.json` is a saved sign-in (no setup) whose cookie value is the returned unique `token`.
       */
      async function authProject(baseURL: string): Promise<{ cwd: string; marker: string; gone: string; token: string }> {
        const token = randomUUID();
        const cwd = await tempProject(
          {
            'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${baseURL}', viewports: [1440], auth: { gone: { storageState: 'auth/gone.json', setup: 'auth/setup.mjs' }, kept: { storageState: 'auth/kept.json' } } });\n`,
            'auth/setup.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('./imported.marker', import.meta.url), 'imported');\nexport default async () => {};\n",
            'auth/kept.json': savedState(token),
            'smokejumper/specs/gone.md': SPEC('/clean', 'gone'),
            'smokejumper/specs/kept.md': SPEC('/a', 'kept'),
          },
          { linkCli: true },
        );
        return { cwd, marker: join(cwd, 'auth', 'imported.marker'), gone: join(cwd, 'auth', 'gone.json'), token };
      }
      const exists = (path: string) => access(path).then(() => true, () => false);
      /** True when any request this server saw carried the saved sign-in's cookie. */
      const sawCookie = (server: TestServer, token: string) => server.requests.some((req) => (req.headers.cookie ?? '').includes(token));
      const NOTICE = (url: string) => `crawl: ${new URL(url).origin} is not this project's baseURL; running anonymously`;

      it('crawl of a foreign origin runs no auth setup and writes no state file', async () => {
        const { cwd, marker, gone } = await authProject(server.url);
        const r = await runCli(['crawl', `${foreign.url}/clean`], { cwd });
        expect(r.stderr).toContain(NOTICE(foreign.url));
        expect(await exists(marker), 'the setup module was imported').toBe(false);
        expect(await exists(gone), 'a state file was written').toBe(false);
        expect(r.code).toBe(0);
        // the report says so too, so a PASS in report.json or the PR comment is not read as the project's own
        expect((await latestRun(cwd)).report.warnings).toContain(NOTICE(foreign.url));
        // both pages were crawled, so the spec for /clean and the one for /a had every chance to apply
        expect((await latestRun(cwd)).report.pages.map((p: { route: string }) => p.route).sort()).toEqual(['/a', '/clean']);
      });

      it("a crawl of a foreign origin never sends the project's saved cookie to it", async () => {
        const { cwd, token } = await authProject(server.url);
        const r = await runCli(['crawl', `${foreign.url}/clean`], { cwd });
        expect(r.code).toBe(0);
        // /a is the route of the spec that uses the saved state, so it was requested with every chance to carry the cookie
        expect(foreign.requests.some((req) => req.url === '/a')).toBe(true);
        expect(sawCookie(foreign, token), 'the foreign server received the saved cookie').toBe(false);
      });

      it("--project sends the project's saved cookie to the foreign origin (positive control)", async () => {
        const { cwd, token } = await authProject(server.url);
        const r = await runCli(['crawl', `${foreign.url}/clean`, '--project'], { cwd });
        expect(r.code).toBe(0);
        expect(sawCookie(foreign, token)).toBe(true);
      });

      it('a crawl of the baseURL origin runs the project auth, and --project opts a foreign origin back in', async () => {
        const own = await authProject(server.url);
        const ownRun = await runCli(['crawl', `${server.url}/clean`], { cwd: own.cwd });
        expect(ownRun.stderr).not.toContain('running anonymously');
        expect((await latestRun(own.cwd)).report.warnings.filter((w: string) => w.includes('running anonymously'))).toEqual([]);
        expect(await exists(own.marker), 'auth setup ran for the project origin').toBe(true);
        expect(await exists(own.gone)).toBe(true);

        const optIn = await authProject(server.url);
        const r = await runCli(['crawl', `${foreign.url}/clean`, '--project'], { cwd: optIn.cwd });
        expect(r.stderr).not.toContain('running anonymously');
        expect((await latestRun(optIn.cwd)).report.warnings.filter((w: string) => w.includes('running anonymously'))).toEqual([]);
        expect(await exists(optIn.marker), 'auth setup ran with --project').toBe(true);
        expect(await exists(optIn.gone)).toBe(true);
      });

      it('a foreign crawl ignores the project baseline; --project reads it', async () => {
        const cwd = await tempProject(
          { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${server.url}', viewports: [375] });\n` },
          { linkCli: true },
        );
        const record = await runCli(['baseline', '--crawl', `${server.url}/buggy`], { cwd });
        expect(record.code).toBe(0);
        expect(await exists(join(cwd, 'smokejumper', 'baseline.json'))).toBe(true);

        const anonymous = await runCli(['crawl', `${foreign.url}/buggy`, '--viewports', '375'], { cwd });
        expect(anonymous.code, 'known findings of the project must not hide a foreign site\'s').toBe(1);
        const optIn = await runCli(['crawl', `${foreign.url}/buggy`, '--viewports', '375', '--project'], { cwd });
        expect(optIn.code, 'positive control: the baseline does apply with --project').toBe(0);
      });
    });

    describe('--auth: a crawl signed in with a saved sign-in (D322)', () => {
      let gated: TestServer;
      beforeAll(async () => {
        // every page needs the `sid=1` cookie; the others are sent to /login
        const behindLogin = (body: string): RouteHandler => (req, res) =>
          /(^|;\s*)sid=1(;|$)/.test(req.headers.cookie ?? '') ? respond.html(page(body))(req, res) : respond.redirect('/login')(req, res);
        gated = await startServer({
          routes: { '/': behindLogin('<a href="/inside">inside</a>'), '/inside': behindLogin('<p>Inside.</p>'), '/login': respond.html(page('<h1>Sign in</h1>')) },
        });
      });
      afterAll(() => gated.close());

      const signedInProject = (extra = '') =>
        tempProject(
          {
            'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${gated.url}', viewports: [1440], auth: { user: { storageState: 'auth/user.json' } }${extra} });\n`,
            'auth/user.json': `${JSON.stringify({ cookies: [{ name: 'sid', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] })}\n`,
          },
          { linkCli: true },
        );

      it('crawls the pages behind the login, names the sign-in on stderr and in the report', async () => {
        const cwd = await signedInProject();
        const r = await runCli(['crawl', `${gated.url}/`, '--auth', 'user', '--json'], { cwd });
        expect(r.code).toBe(0);
        expect(r.stderr).toContain('crawling signed in as "user"');
        const report = JSON.parse(r.stdout);
        expect(report.run.crawlAuth).toBe('user');
        expect(report.pages.map((p: { route: string }) => p.route).sort()).toEqual(['/', '/inside']);
        expect(report.findings.filter((f: { source: string }) => f.source === 'page')).toEqual([]);
      });

      it('the same crawl without --auth is sent to the login page, one gating page finding, and names no sign-in (positive control)', async () => {
        const cwd = await signedInProject();
        const r = await runCli(['crawl', `${gated.url}/`, '--json'], { cwd });
        expect(r.code).toBe(1);
        expect(r.stderr).not.toContain('crawling signed in');
        const report = JSON.parse(r.stdout);
        expect('crawlAuth' in report.run).toBe(false);
        expect(report.findings.filter((f: { source: string }) => f.source === 'page').map((f: { message: string }) => f.message)).toEqual([
          'Page was redirected to the login page (/login) and not checked there: the page needs a sign-in the run does not have (give the spec an auth state, or refresh the saved one if it expired)',
        ]);
      });

      it('crawl.auth in the config signs in with no flag', async () => {
        const cwd = await signedInProject(", crawl: { auth: 'user' }");
        const r = await runCli(['crawl', `${gated.url}/`, '--json'], { cwd });
        expect(r.code).toBe(0);
        expect(r.stderr).toContain('crawling signed in as "user"');
        expect(JSON.parse(r.stdout).run.crawlAuth).toBe('user');
      });

      it('exits 2 for an unknown name before a browser starts, listing the accepted ones', async () => {
        const r = await runCli(['crawl', `${gated.url}/`, '--auth', 'root'], { cwd: await signedInProject() });
        expect(r.code).toBe(2);
        expect(r.stderr).toBe('error: --auth "root": unknown auth; accepted: user\n');
      });

      it('exits 2 for another origin, and the server there is never asked', async () => {
        const other = await startServer({ routes: { '/': respond.html(CLEAN_PAGE) } });
        try {
          const r = await runCli(['crawl', `${other.url.replace('127.0.0.1', 'localhost')}/`, '--auth', 'user'], { cwd: await signedInProject() });
          expect(r.code).toBe(2);
          expect(r.stderr).toContain('--auth is refused:');
          expect(other.requests).toEqual([]);
        } finally {
          await other.close();
        }
      });
    });

    it('exits 2 when the site is unreachable or the start page is a 404', async () => {
      const dead = await startServer();
      const url = dead.url;
      await dead.close();
      const cwd = await tempProject();
      const r = await runCli(['crawl', url], { cwd });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(`cannot reach ${url}`);
      const missing = await runCli(['crawl', `${server.url}/nope`, '--viewports', '1440'], { cwd });
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain('status 404');
    });
  });

  describe('run', () => {
    const configTs = (url: string) =>
      `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: process.env.PREVIEW_URL ?? '${url}', viewports: [1440] });\n`;
    const spec = (route: string, extra = '') => `---\nroute: ${route}\npurpose: test\nstatus: approved\n${extra}---\n`;

    it('exits 2 without a config and names smokejumper init', async () => {
      const r = await runCli(['run'], { cwd: await tempProject() });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('smokejumper init');
    });

    it('loads a .ts config through plain Node and runs the specs', async () => {
      const cwd = await tempProject(
        { 'smokejumper.config.ts': configTs(server.url), 'smokejumper/specs/clean.md': spec('/clean'), 'smokejumper/specs/a.md': spec('/a') },
        { linkCli: true },
      );
      const r = await runCli(['run'], { cwd });
      expect(r.stderr).not.toMatch(/cannot find|ERR_/i);
      expect(r.code).toBe(0);
      const { report } = await latestRun(cwd);
      expect(report.run.mode).toBe('run');
      expect(report.pages.map((p: { route: string }) => p.route).sort()).toEqual(['/a', '/clean']);
    });

    it('run writes a full-page screenshot by default and none with capture.fullPage: false', async () => {
      const withCapture = (capture: string) =>
        `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${server.url}', viewports: [1440]${capture} });\n`;
      const specs = { 'smokejumper/specs/clean.md': spec('/clean') };
      const on = await tempProject({ 'smokejumper.config.ts': withCapture(''), ...specs }, { linkCli: true });
      expect((await runCli(['run'], { cwd: on })).code).toBe(0);
      const first = await latestRun(on);
      const full = (await readdir(join(first.dir, 'screenshots'))).filter((f) => f.endsWith('-full.png'));
      expect(full).toHaveLength(1);
      expect(first.report.pages[0].screenshotFull).toBe(`screenshots/${full[0]}`);

      const off = await tempProject({ 'smokejumper.config.ts': withCapture(', capture: { fullPage: false }'), ...specs }, { linkCli: true });
      expect((await runCli(['run'], { cwd: off })).code).toBe(0);
      const second = await latestRun(off);
      expect((await readdir(join(second.dir, 'screenshots'))).filter((f) => f.endsWith('-full.png'))).toEqual([]);
      expect(second.report.pages[0].screenshot).toMatch(/^screenshots\/.+\.png$/);
      expect(second.report.pages[0]).not.toHaveProperty('screenshotFull');
    });

    it('gates on a bug, but never when the spec is a draft; --base-url and PREVIEW_URL are honoured', async () => {
      // at 1440 px the unlabelled input is the page's only bug that can gate, and it gates only with the gate on (D408)
      const gated = configTs('http://127.0.0.1:1').replace('viewports: [1440]', 'viewports: [1440], checks: { a11y: { gate: true } }');
      const cwd = await tempProject(
        { 'smokejumper.config.ts': gated, 'smokejumper/specs/buggy.md': spec('/buggy') },
        { linkCli: true },
      );
      const r = await runCli(['run', '--base-url', server.url], { cwd });
      expect(r.code).toBe(1);
      const draft = await tempProject(
        { 'smokejumper.config.ts': gated, 'smokejumper/specs/buggy.md': spec('/buggy').replace('approved', 'draft') },
        { linkCli: true },
      );
      const d = await runCli(['run'], { cwd: draft, env: { PREVIEW_URL: server.url } });
      expect(d.code).toBe(0);
      expect((await latestRun(draft)).report.findings.length).toBeGreaterThan(0);
    });

    describe('specs that are status: draft', () => {
      const draftWarning = (warnings: string[]) => warnings.filter((w) => w.includes('status: draft'));

      it('a run says in report.warnings that a draft does not gate, with the counts', async () => {
        const cwd = await tempProject(
          {
            'smokejumper.config.ts': configTs(server.url),
            'smokejumper/specs/clean.md': spec('/clean'),
            'smokejumper/specs/a.md': spec('/a').replace('approved', 'draft'),
          },
          { linkCli: true },
        );
        const r = await runCli(['run'], { cwd });
        expect(r.code).toBe(0);
        expect(draftWarning((await latestRun(cwd)).report.warnings)).toEqual([
          '1 of 2 specs is status: draft, so its findings do not gate; set status: approved if it should',
        ]);
      });

      it('says so for several drafts, and counts a spec with no status as a draft', async () => {
        const cwd = await tempProject(
          {
            'smokejumper.config.ts': configTs(server.url),
            'smokejumper/specs/clean.md': '---\nroute: /clean\npurpose: test\n---\n',
            'smokejumper/specs/a.md': spec('/a').replace('approved', 'draft'),
            'smokejumper/specs/buggy.md': spec('/buggy'),
          },
          { linkCli: true },
        );
        await runCli(['run'], { cwd });
        expect(draftWarning((await latestRun(cwd)).report.warnings)).toEqual([
          '2 of 3 specs are status: draft, so their findings do not gate; set status: approved on the ones that should',
        ]);
      });

      it('says nothing when every spec is approved (control)', async () => {
        const cwd = await tempProject(
          { 'smokejumper.config.ts': configTs(server.url), 'smokejumper/specs/clean.md': spec('/clean'), 'smokejumper/specs/a.md': spec('/a') },
          { linkCli: true },
        );
        expect((await runCli(['run'], { cwd })).code).toBe(0);
        expect(draftWarning((await latestRun(cwd)).report.warnings)).toEqual([]);
      });

      it('a crawl whose page is covered by a draft spec says it too, and counts only the specs that cover a page', async () => {
        const cwd = await tempProject(
          {
            'smokejumper.config.ts': configTs(server.url),
            'smokejumper/specs/clean.md': spec('/clean').replace('approved', 'draft'),
            'smokejumper/specs/elsewhere.md': spec('/no-link-leads-here').replace('approved', 'draft'),
          },
          { linkCli: true },
        );
        await runCli(['crawl', `${server.url}/clean`, '--viewports', '1440'], { cwd });
        expect(draftWarning((await latestRun(cwd)).report.warnings)).toEqual([
          '1 of 1 spec is status: draft, so its findings do not gate; set status: approved if it should',
        ]);
      });

      it('a crawl says nothing when no page it visited has a draft spec (control)', async () => {
        const cwd = await tempProject(
          {
            'smokejumper.config.ts': configTs(server.url),
            'smokejumper/specs/clean.md': spec('/clean'),
            'smokejumper/specs/elsewhere.md': spec('/no-link-leads-here').replace('approved', 'draft'),
          },
          { linkCli: true },
        );
        await runCli(['crawl', `${server.url}/clean`, '--viewports', '1440'], { cwd });
        expect(draftWarning((await latestRun(cwd)).report.warnings)).toEqual([]);
      });
    });

    it('a browser disconnect mid-run leaves a partial report and exits 2', async () => {
      const cutter = await startWsCutter(inject('wsEndpoint'));
      const site = await startServer({
        routes: {
          '/a': respond.html(CLEAN_PAGE),
          '/b': (_req, res) => {
            cutter.cut(); // the browser connection drops before this page answers
            res.writeHead(200).end();
          },
        },
      });
      try {
        const cwd = await tempProject(
          {
            'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], concurrency: 1 });\n`,
            'smokejumper/specs/a.md': spec('/a'),
            'smokejumper/specs/b.md': spec('/b'),
          },
          { linkCli: true },
        );
        const r = await runCli(['run'], { cwd, env: { SMOKEJUMPER_BROWSER_WS: cutter.endpoint } });
        expect(r.code).toBe(2);
        expect(r.stderr).toMatch(/closed|disconnected/i);
        const { dir, report } = await latestRun(cwd);
        expect(report.schemaVersion).toBe(1);
        expect(report.summary.exitCode).toBe(2);
        expect(report.pages.map((p: { route: string; status: number }) => [p.route, p.status])).toEqual([['/a', 200]]);
        expect(report.warnings.some((w: string) => w.startsWith('run stopped early: '))).toBe(true);
        await access(join(dir, 'report.html'));
      } finally {
        await site.close();
        await cutter.close();
      }
    });

    it('--spec filters by id or file, and a pattern matching nothing exits 2 listing the spec ids', async () => {
      const files = { 'smokejumper.config.ts': configTs(server.url), 'smokejumper/specs/clean.md': spec('/clean'), 'smokejumper/specs/a.md': spec('/a') };
      const cwd = await tempProject(files, { linkCli: true });
      const ok = await runCli(['run', '--spec', 'cle*'], { cwd });
      expect(ok.code).toBe(0);
      expect((await latestRun(cwd)).report.pages).toHaveLength(1);
      const none = await runCli(['run', '--spec', 'nomatch*'], { cwd });
      expect(none.code).toBe(2);
      expect(none.stderr).toMatch(/clean/);
      expect(none.stderr).toMatch(/\ba\b/);
    });

    it('exits 2 listing every spec error, and for an auth name that is not configured', async () => {
      const bad = await tempProject(
        { 'smokejumper.config.ts': configTs(server.url), 'smokejumper/specs/x.md': '---\nroute: /x\n---\n', 'smokejumper/specs/y.md': '---\nroute: /y\npurpose: p\nbogus: 1\n---\n' },
        { linkCli: true },
      );
      const r = await runCli(['run'], { cwd: bad });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('x.md');
      expect(r.stderr).toContain('y.md');
      const auth = await tempProject(
        { 'smokejumper.config.ts': configTs(server.url), 'smokejumper/specs/a.md': spec('/a', 'auth: admin\n') },
        { linkCli: true },
      );
      const a = await runCli(['run'], { cwd: auth });
      expect(a.code).toBe(2);
      expect(a.stderr).toMatch(/a\.md.*admin/s);
    });
  });

  describe('crawl stopped by the page limit (D309)', () => {
    let six: TestServer;
    beforeAll(async () => {
      // block links with room around them, so the target-size rule has nothing to say
      const links = [0, 1, 2, 3, 4, 5].map((i) => `<p><a href="/p${i}" style="display:inline-block;padding:12px">page number ${i}</a></p>`).join('');
      const routes: Record<string, RouteHandler> = {};
      for (let i = 0; i < 6; i++) routes[`/p${i}`] = respond.html(page(`<p>page ${i}</p>${links}`));
      six = await startServer({ routes });
    });
    afterAll(() => six.close());
    const SENTENCE = (checked: number, more: number) =>
      `page limit reached: checked ${checked} pages and found at least ${more} more; raise it with --max-pages <n> (up to 1000)`;

    it('reports run.crawl in the report and the sentence on stderr, and still exits by its findings', async () => {
      const cwd = await tempProject();
      const r = await runCli(['crawl', `${six.url}/p0`, '--max-pages', '2', '--viewports', '1440', '--json'], { cwd });
      const report = JSON.parse(r.stdout);
      expect(r.code).toBe(0); // the pages are clean: the limit alone does not fail a run
      expect(report.run.crawl).toEqual({ maxPages: 2, moreFound: 4 });
      expect(report.pages).toHaveLength(2); // positive control: the limit stopped the crawl
      expect(report.warnings).toContain(SENTENCE(2, 4));
      expect(r.stderr).toContain(SENTENCE(2, 4));
    });

    it('a crawl that fits the limit says nothing on stderr and reports moreFound 0 (positive control)', async () => {
      const cwd = await tempProject();
      const r = await runCli(['crawl', `${six.url}/p0`, '--max-pages', '6', '--viewports', '1440', '--json'], { cwd });
      expect(JSON.parse(r.stdout).run.crawl).toEqual({ maxPages: 6, moreFound: 0 });
      expect(r.stderr).not.toContain('page limit reached');
    });
  });

  it('crawl --max-pages takes 1 to 1000, like crawl.maxPages in the config (Lane G item 12)', async () => {
    const cwd = await tempProject();
    for (const bad of ['0', '1001', 'many']) {
      const r = await runCli(['crawl', 'http://127.0.0.1:9/', '--max-pages', bad], { cwd });
      expect(r.code, bad).toBe(2);
      expect(r.stderr, bad).toContain('from 1 to 1000');
    }
    const ok = await runCli(['crawl', 'http://127.0.0.1:9/', '--max-pages', '1000'], { cwd });
    expect(ok.stderr).toContain('cannot reach');
  });

  it('--quiet leaves out spec warnings (D86, Lane G item 15), and they print without it (positive control)', async () => {
    const cwd = await tempProject({
      'smokejumper.config.ts': "import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: 'http://127.0.0.1:9' });\n",
      'smokejumper/specs/a.md': '---\nroute: /a\npurpose: p\nchecks:\n  console:\n    ignore:\n      - something\nstatus: approved\n---\n',
    }, { linkCli: true });
    const loud = await runCli(['run'], { cwd });
    expect(loud.stderr).toContain('warning:');
    const quiet = await runCli(['--quiet', 'run'], { cwd });
    expect(quiet.stderr).not.toContain('warning:');
    expect(quiet.stderr).toContain('cannot reach');
  });

  describe('progress output (Task 5.5)', () => {
    const PROGRESS = /^\[(\d+)\/(\d+)\] (\S+) (\d+) findings? (\d+\.\d)s$/;
    const progressLines = (stderr: string): string[] => stderr.split('\n').filter((l) => l.startsWith('['));
    const specFor = (route: string) => `---\nroute: ${route}\npurpose: test\nstatus: approved\n---\n`;
    const project = (url: string) =>
      tempProject(
        {
          'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${url}', viewports: [375, 1440] });\n`,
          'smokejumper/specs/clean.md': specFor('/clean'),
          'smokejumper/specs/a.md': specFor('/a'),
          'smokejumper/specs/buggy.md': specFor('/buggy'),
        },
        { linkCli: true },
      );

    it('a run prints one progress line per pass on stderr', async () => {
      const cwd = await project(server.url);
      const r = await runCli(['run'], { cwd });
      expect(r.code).toBe(1);
      const lines = progressLines(r.stderr);
      // 3 specs at 2 viewports: six passes, each numbered out of six, in the order they finished
      expect(lines).toHaveLength(6);
      expect(lines.map((l) => PROGRESS.exec(l)?.[1])).toEqual(['1', '2', '3', '4', '5', '6']);
      expect(lines.map((l) => PROGRESS.exec(l)?.[2])).toEqual(['6', '6', '6', '6', '6', '6']);
      const byPass = new Map(lines.map((l) => [PROGRESS.exec(l)?.[3], Number(PROGRESS.exec(l)?.[4])]));
      expect([...byPass.keys()].sort()).toEqual(['/a@1440', '/a@375', '/buggy@1440', '/buggy@375', '/clean@1440', '/clean@375']);
      expect(byPass.get('/clean@375')).toBe(0);
      expect(byPass.get('/a@1440')).toBe(0);
      expect(byPass.get('/buggy@375')).toBeGreaterThan(0); // the overflow and the unlabelled input
      expect(r.stderr).toContain('FAIL');
    });

    it('a crawl prints its rounds and numbers its passes out of those scheduled so far', async () => {
      const site = await startServer({
        routes: {
          '/': respond.html(page('<a href="/clean">clean</a> <a href="/a">a</a>')),
          '/clean': respond.html(CLEAN_PAGE),
          '/a': respond.html(page('<p>a</p>')),
        },
      });
      try {
        const r = await runCli(['crawl', `${site.url}/`, '--viewports', '1440'], { cwd: await tempProject() });
        expect(r.stderr.split('\n').filter((l) => l.startsWith('round'))).toEqual(['round 1: 1 new page', 'round 2: 2 new pages']);
        const lines = progressLines(r.stderr);
        expect(lines[0]).toMatch(/^\[1\/1\] \/@1440 \d+ findings? \d+\.\ds$/);
        expect(lines.slice(1).map((l) => `${PROGRESS.exec(l)?.[1]}/${PROGRESS.exec(l)?.[2]}`)).toEqual(['2/3', '3/3']);
        expect(lines.slice(1).map((l) => PROGRESS.exec(l)?.[3]).sort()).toEqual(['/a@1440', '/clean@1440']);
        // round lines come before the passes of that round
        const text = r.stderr;
        expect(text.indexOf('round 2:')).toBeGreaterThan(text.indexOf('[1/1]'));
        expect(text.indexOf('round 2:')).toBeLessThan(text.indexOf('[2/3]'));
      } finally {
        await site.close();
      }
    });

    it('--quiet prints only the verdict and the report path', async () => {
      const cwd = await project(server.url);
      const loud = await runCli(['run'], { cwd });
      expect(progressLines(loud.stderr)).toHaveLength(6); // positive control: the same run prints progress
      const quiet = await runCli(['--quiet', 'run'], { cwd });
      expect(quiet.code).toBe(1);
      expect(progressLines(quiet.stderr)).toEqual([]);
      const lines = quiet.stderr.trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatch(/^smokejumper FAIL \(exit 1\): 3 routes at 2 screen sizes = 6 checks; \d+ findings \(\d+ fail the run,/);
      expect(lines[1]).toMatch(/^report: .*report\.html$/);
    });

    it('--json stdout parses as JSON while the progress lines go to stderr', async () => {
      const cwd = await project(server.url);
      const r = await runCli(['run', '--json'], { cwd });
      expect(r.code).toBe(1);
      expect(JSON.parse(r.stdout).summary).toMatchObject({ pages: 6, exitCode: 1 });
      expect(progressLines(r.stderr)).toHaveLength(6);
      expect(r.stdout).not.toMatch(/^\[\d+\/\d+\]/m);
    });

    it('--verbose streams a pass warning as it happens; without it the warning stays out of stderr', async () => {
      const site = await startServer({ routes: { '/drop': (req) => void req.socket.destroy() } });
      try {
        const cwd = await tempProject(
          {
            'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440] });\n`,
            'smokejumper/specs/drop.md': specFor('/drop'),
          },
          { linkCli: true },
        );
        const verbose = await runCli(['--verbose', 'run'], { cwd });
        const streamed = verbose.stderr.split('\n').filter((l) => l.startsWith('debug: ') && l.includes('/drop@1440') && l.includes('navigation failed'));
        expect(streamed).toHaveLength(1);
        // streamed before the pass's own progress line
        expect(verbose.stderr.indexOf(streamed[0] as string)).toBeLessThan(verbose.stderr.indexOf('[1/1] /drop@1440'));
        const plain = await runCli(['run'], { cwd });
        expect(plain.stderr).toContain('[1/1] /drop@1440');
        expect(plain.stderr).not.toContain('navigation failed');
      } finally {
        await site.close();
      }
    });
  });
});
