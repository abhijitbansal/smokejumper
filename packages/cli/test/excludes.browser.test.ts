import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { latestRun, page, runCli, tempProject } from './helpers';

describe('config crawl.exclude', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({
      routes: {
        '/links': respond.html(page('<a href="/auth/end">end session</a> <a href="/gone">gone</a> <a href="/logout">log out</a>')),
        '/auth/end': respond.status(404),
        '/gone': respond.status(404),
        '/logout': respond.status(404),
      },
    });
  });
  afterAll(() => server.close());

  const config = (exclude: string[]) =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${server.url}', viewports: [1440], crawl: { exclude: ${JSON.stringify(exclude)} } });\n`;
  const spec = '---\nroute: /links\npurpose: links page\nstatus: approved\n---\n';

  it('run mode never requests a configured excluded link, still checks the others and always skips logout paths', async () => {
    const cwd = await tempProject(
      { 'smokejumper.config.ts': config(['**/auth/end*']), 'smokejumper/specs/links.md': spec },
      { linkCli: true },
    );
    server.requests.length = 0;
    const r = await runCli(['run', '--no-model'], { cwd });
    const requested = server.requests.map((q) => q.url);
    expect(requested).not.toContain('/auth/end');
    expect(requested).not.toContain('/logout');
    expect(requested).toContain('/gone');
    expect(r.code).toBe(1);
    const { report } = await latestRun(cwd);
    expect(report.findings.map((f: { details: { url: string } }) => new URL(f.details.url).pathname)).toEqual(['/gone']);
    expect(report.warnings).toEqual([]);
  });

  it('without the exclude the same link is requested and reported (positive control)', async () => {
    const cwd = await tempProject(
      { 'smokejumper.config.ts': config([]), 'smokejumper/specs/links.md': spec },
      { linkCli: true },
    );
    await runCli(['run', '--no-model'], { cwd });
    const { report } = await latestRun(cwd);
    expect(report.findings.map((f: { details: { url: string } }) => new URL(f.details.url).pathname).sort()).toEqual(['/auth/end', '/gone']);
  });
});

describe('config crawl.exclude and a link written with a trailing slash (D230)', () => {
  let site: TestServer;
  beforeEach(async () => {
    site = await startServer({
      routes: {
        '/links': respond.html(page('<a href="/admin/">admin</a> <a href="/drafts/q1/">drafts</a> <a href="/gone/">gone</a>')),
        '/admin/': respond.html(page('<p>admin</p>')),
        '/drafts/q1/': respond.html(page('<p>q1</p>')),
        '/gone/': respond.status(404),
      },
    });
  });
  afterEach(() => site.close());

  const config = (exclude: string[]) =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], crawl: { exclude: ${JSON.stringify(exclude)} } });\n`;
  const spec = '---\nroute: /links\npurpose: links page\nstatus: approved\n---\n';
  const requested = () => site.requests.map((q) => q.url);

  it('run mode never probes /admin/ for the glob /admin, nor /drafts/q1/ for /drafts/*, and still probes the others', async () => {
    const cwd = await tempProject(
      { 'smokejumper.config.ts': config(['/admin', '/drafts/*']), 'smokejumper/specs/links.md': spec },
      { linkCli: true },
    );
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(1);
    expect(requested()).toContain('/gone/'); // positive control: the link probe ran
    expect(requested()).not.toContain('/admin/');
    expect(requested()).not.toContain('/drafts/q1/');
    const { report } = await latestRun(cwd);
    expect(report.findings.map((f: { details: { url: string } }) => new URL(f.details.url).pathname)).toEqual(['/gone/']);
  });

  it('crawl mode never visits /admin/ for the glob /admin, nor /drafts/q1/ for /drafts/*, and still visits the others', async () => {
    const cwd = await tempProject({ 'smokejumper.config.ts': config(['/admin', '/drafts/*']) }, { linkCli: true });
    await runCli(['crawl', `${site.url}/links`, '--viewports', '1440'], { cwd });
    expect(requested()).toContain('/gone/'); // positive control: the crawl reached its links
    expect(requested()).not.toContain('/admin/');
    expect(requested()).not.toContain('/drafts/q1/');
  });

  it('without the excludes the same links are requested (positive control)', async () => {
    const cwd = await tempProject({ 'smokejumper.config.ts': config([]) }, { linkCli: true });
    await runCli(['crawl', `${site.url}/links`, '--viewports', '1440'], { cwd });
    expect(requested()).toContain('/admin/');
    expect(requested()).toContain('/drafts/q1/');
  });
});

describe('an anonymous crawl with crawl.exclude names the paths it did not visit', () => {
  let site: TestServer;
  beforeAll(async () => {
    site = await startServer({
      routes: {
        '/': respond.html(page('<a href="/Admin/users">users</a> <a href="/about">about</a>')),
        '/Admin/users': respond.html(page('<p>users</p>')),
        '/about': respond.html(page('<p>about</p>')),
      },
    });
  });
  afterAll(() => site.close());

  const config = (exclude: string[]) =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], crawl: { exclude: ${JSON.stringify(exclude)} } });\n`;

  it('does not visit /Admin/users for the glob /admin/** and the warning names it', async () => {
    const cwd = await tempProject({ 'smokejumper.config.ts': config(['/admin/**']) }, { linkCli: true });
    const r = await runCli(['crawl', `${site.url}/`, '--viewports', '1440', '--json'], { cwd });
    const report = JSON.parse(r.stdout);
    expect(site.requests.map((q) => q.url)).toContain('/about'); // positive control: the crawl reached its other link
    expect(site.requests.map((q) => q.url)).not.toContain('/Admin/users');
    expect(report.warnings).toContain('excluded: 1 path(s) matched an exclude glob and were not visited: /Admin/users');
    expect(report.run.safety).toBeUndefined(); // an exclude glob is not the safety list
  });

  it('names nothing when no glob matches a link (positive control)', async () => {
    const cwd = await tempProject({ 'smokejumper.config.ts': config([]) }, { linkCli: true });
    const r = await runCli(['crawl', `${site.url}/`, '--viewports', '1440', '--json'], { cwd });
    expect(JSON.parse(r.stdout).warnings.filter((w: string) => w.startsWith('excluded:'))).toEqual([]);
  });
});

describe('signed-in safety', () => {
  const DESTRUCTIVE = ['/users/sign_out', '/Account/LogOff', '/account/delete', '/logout'];
  /** An `InfraError` (the crawl cannot start) ends the CLI with exit code 2 (`guarded` in `commands/shared.ts`). */
  const EXCLUDED_START_CODE = 2;
  /** The saved sign-in: one cookie for 127.0.0.1 (cookies are not port-scoped, so it reaches every loopback server). */
  const STATE = `${JSON.stringify({ cookies: [{ name: 'sj_session', value: 'abc', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] })}\n`;

  let app: TestServer;
  let elsewhere: TestServer;
  beforeAll(async () => {
    elsewhere = await startServer({ routes: { '/pixel.png': respond.text(200, 'x', 'image/png') } });
    app = await startServer({
      routes: {
        '/': respond.html(
          page(
            '<a href="/users/sign_out">out</a> <a href="/Account/LogOff">off</a> <a href="/account/delete">delete</a> <a href="/bye">bye</a> <a href="/blog/how-to-delete-x">post</a> <a href="/about">about</a>',
          ),
        ),
        '/bye': respond.redirect('/logout'),
        '/blog/how-to-delete-x': respond.html(page('<p>A post.</p>')),
        '/about': respond.html(page('<p>About.</p>')),
        '/direct': respond.html(page('<a href="/logout">out</a> <a href="/about">about</a>')),
        '/prefetch': respond.html(
          page(`<img src="${elsewhere.url}/pixel.png" alt="px"><script>fetch('/api/auth/signout?_rsc=1'); fetch('/api/ok');</script>`),
        ),
        '/leaves': respond.html(page(`<p>Leaving.</p><script>addEventListener('load', () => { location.href = '/users/sign_out'; });</script>`)),
        '/deleted-items': respond.html(page('<p>Items you removed.</p>')),
        '/api/ok': respond.json(200, { ok: true }),
        '/api/auth/signout': respond.json(200, { signedOut: true }),
      },
    });
  });
  afterAll(async () => {
    await app.close();
    await elsewhere.close();
  });
  beforeEach(() => {
    app.requests.length = 0;
    elsewhere.requests.length = 0;
  });

  /** How many HEAD and GET requests the app saw for exactly `pathname` (query ignored). */
  const hits = (pathname: string) => {
    const seen = app.requests.filter((q) => q.url.split('?')[0] === pathname);
    return { HEAD: seen.filter((q) => q.method === 'HEAD').length, GET: seen.filter((q) => q.method === 'GET').length };
  };
  const headersSeen = (server: TestServer, pathname: string) =>
    server.requests.filter((q) => q.url.split('?')[0] === pathname).at(-1)?.headers ?? {};

  /** A project with one spec for `spec`; `auth` makes the spec sign in with the saved state, `headers` go in `http.headers`. */
  const project = (opts: { auth: boolean; headers?: Record<string, string>; spec: string }) =>
    tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${app.url}', viewports: [1440], auth: { user: { storageState: 'auth/user.json' } }${opts.headers ? `, http: { headers: ${JSON.stringify(opts.headers)} }` : ''} });\n`,
        'auth/user.json': STATE,
        'smokejumper/specs/page.md': `---\nroute: ${opts.spec}\npurpose: page\nstatus: approved\n${opts.auth ? 'auth: user\n' : ''}---\n`,
      },
      { linkCli: true },
    );

  it('a signed-in spec run sends no request to a destructive path', async () => {
    const cwd = await project({ auth: true, spec: '/' });
    const r = await runCli(['run', '--json', '--no-model'], { cwd });
    const report = JSON.parse(r.stdout);
    for (const p of DESTRUCTIVE) expect(hits(p), p).toEqual({ HEAD: 0, GET: 0 });
    const post = hits('/blog/how-to-delete-x'); // positive control: a path that only contains the word is still probed
    expect(post.HEAD + post.GET).toBeGreaterThan(0);
    expect(hits('/about').HEAD + hits('/about').GET).toBeGreaterThan(0);
    expect(report.findings.filter((f: { source: string }) => f.source === 'broken-links')).toEqual([]);
    // report.json carries them (pages[].skippedPaths, see docs/report-schema.md): /logout is the hop of /bye
    expect(report.pages[0].skippedPaths).toEqual(['/Account/LogOff', '/account/delete', '/logout', '/users/sign_out']);
    // and so does the run, with the warning that names them
    expect(report.run.safety).toEqual({ skippedPaths: ['/Account/LogOff', '/account/delete', '/logout', '/users/sign_out'], more: 0 });
    expect(report.warnings).toContain('signed-in safety: 4 path(s) were not requested: /Account/LogOff, /account/delete, /logout, /users/sign_out');
  });

  it('a signed-in spec run names a direct /logout link in run.safety although a built-in exclude also matches it', async () => {
    const cwd = await project({ auth: true, spec: '/direct' });
    const r = await runCli(['run', '--json', '--no-model'], { cwd });
    const report = JSON.parse(r.stdout);
    expect(hits('/logout')).toEqual({ HEAD: 0, GET: 0 });
    expect(hits('/about').HEAD + hits('/about').GET).toBeGreaterThan(0); // positive control: the other link was probed
    expect(report.run.safety).toEqual({ skippedPaths: ['/logout'], more: 0 });
    expect(report.warnings).toContain('signed-in safety: 1 path(s) were not requested: /logout');
  });

  it('a pass that sends http.headers skips destructive links', async () => {
    const cwd = await project({ auth: false, headers: { authorization: 'Bearer t' }, spec: '/' });
    await runCli(['run', '--json', '--no-model'], { cwd });
    for (const p of DESTRUCTIVE) expect(hits(p), p).toEqual({ HEAD: 0, GET: 0 });
    expect(hits('/about').HEAD + hits('/about').GET).toBeGreaterThan(0); // positive control: the check ran
  });

  it('an anonymous run still probes /account/delete (0.2 behaviour)', async () => {
    const cwd = await project({ auth: false, spec: '/' });
    await runCli(['run', '--json', '--no-model'], { cwd });
    expect(hits('/account/delete').HEAD).toBe(1);
  });

  it('a signed-in pass aborts a script request to a destructive path on its own origin', async () => {
    // the page runs fetch('/api/auth/signout?_rsc=1') and fetch('/api/ok') on load
    const cwd = await project({ auth: true, spec: '/prefetch' });
    const r = await runCli(['run', '--json', '--no-model'], { cwd });
    expect(hits('/api/auth/signout')).toEqual({ HEAD: 0, GET: 0 });
    expect(hits('/api/ok').GET).toBe(1); // positive control: other requests continue
    const report = JSON.parse(r.stdout);
    expect(report.pages[0].skippedPaths).toEqual(['/api/auth/signout']); // the abort is recorded without its query
    expect(report.run.safety?.skippedPaths).toContain('/api/auth/signout');
  });

  it('a request the guard stops is not reported as a failed request or a console error', async () => {
    // the tool stopped it, not the app: the page must read clean (exit 0, no finding at all)
    const cwd = await project({ auth: true, spec: '/prefetch' });
    const r = await runCli(['run', '--json', '--no-model'], { cwd });
    const report = JSON.parse(r.stdout);
    expect(report.findings.map((f: { source: string; title?: string }) => `${f.source}: ${f.title ?? ''}`)).toEqual([]);
    expect(r.code).toBe(0);
    expect(hits('/api/ok').GET).toBe(1); // positive control: the page ran its script
  });

  it('a signed-in page whose script navigates to a sign-out path stays on the page, requests nothing and reads clean', async () => {
    const cwd = await project({ auth: true, spec: '/leaves' });
    const r = await runCli(['run', '--json', '--no-model'], { cwd });
    const report = JSON.parse(r.stdout);
    expect(hits('/users/sign_out')).toEqual({ HEAD: 0, GET: 0 });
    expect(hits('/leaves').GET).toBeGreaterThan(0); // positive control: the page itself loaded
    expect(report.pages[0].skippedPaths).toEqual(['/users/sign_out']);
    expect(report.findings.filter((f: { source: string }) => f.source === 'page')).toEqual([]);
  });

  it('a signed-in spec whose own route looks destructive still loads (the spec author chose that page)', async () => {
    const cwd = await project({ auth: true, spec: '/deleted-items' });
    const r = await runCli(['run', '--json', '--no-model'], { cwd });
    const report = JSON.parse(r.stdout);
    expect(hits('/deleted-items').GET).toBe(1);
    expect(report.findings.filter((f: { source: string }) => f.source === 'page')).toEqual([]);
    expect(r.code).toBe(0);
  });

  it('an anonymous pass lets the same script request through (0.2 behaviour)', async () => {
    const cwd = await project({ auth: false, spec: '/prefetch' });
    await runCli(['run', '--json', '--no-model'], { cwd });
    expect(hits('/api/auth/signout').GET).toBe(1);
  });

  it('the guard leaves the http.headers route working: the header reaches the page origin and no other', async () => {
    // /prefetch also loads an image from a second loopback server; both servers record the headers they saw
    const cwd = await project({ auth: false, headers: { 'x-bypass': 't' }, spec: '/prefetch' });
    await runCli(['run', '--json', '--no-model'], { cwd });
    expect(headersSeen(app, '/api/ok')['x-bypass']).toBe('t');
    expect(elsewhere.requests.map((q) => q.url)).toContain('/pixel.png'); // positive control: the image was requested
    expect(headersSeen(elsewhere, '/pixel.png')['x-bypass']).toBeUndefined();
    expect(hits('/api/auth/signout')).toEqual({ HEAD: 0, GET: 0 }); // and the guard is on for a headers-only run
  });

  describe('the reachability check of a crawl whose start URL is a logout or delete path (D304)', () => {
    const BEARER = { SMOKEJUMPER_HEADERS: 'authorization: Bearer t' };

    it('sends nothing to /account/delete when a header would go with it, then refuses the start, and the header still reaches the origin root', async () => {
      const cwd = await project({ auth: false, spec: '/' });
      const r = await runCli(['crawl', `${app.url}/account/delete`, '--json'], { cwd, env: BEARER });
      expect(r.code).toBe(EXCLUDED_START_CODE);
      expect(r.stderr).toContain(`cannot crawl ${app.url}/account/delete: the start path /account/delete is a logout or delete path, which a signed-in run never requests`);
      expect(hits('/account/delete')).toEqual({ HEAD: 0, GET: 0 });
      // positive control: the app was asked whether it is reachable, with the header
      expect(headersSeen(app, '/').authorization).toBe('Bearer t');
    });

    it('sends nothing to an excluded /logout either', async () => {
      const cwd = await project({ auth: false, spec: '/' });
      const r = await runCli(['crawl', `${app.url}/logout`, '--json'], { cwd, env: BEARER });
      expect(r.code).toBe(EXCLUDED_START_CODE);
      expect(r.stderr).toContain(`cannot crawl ${app.url}/logout: the start path /logout is excluded`);
      expect(hits('/logout')).toEqual({ HEAD: 0, GET: 0 });
      expect(headersSeen(app, '/').authorization).toBe('Bearer t');
    });

    it('asks a start URL that is an ordinary page, header and all (control)', async () => {
      const cwd = await project({ auth: false, spec: '/' });
      const r = await runCli(['crawl', `${app.url}/about`, '--json'], { cwd, env: BEARER });
      expect(r.code).toBe(0);
      expect(headersSeen(app, '/about').authorization).toBe('Bearer t');
    });

    it('asks a destructive start URL as before when no header or credential is sent (0.2 behaviour)', async () => {
      const cwd = await project({ auth: false, spec: '/' });
      await runCli(['crawl', `${app.url}/account/delete`, '--json'], { cwd });
      expect(hits('/account/delete').GET).toBeGreaterThan(0);
    });
  });

  it('a signed-in crawl whose start URL redirects to /logout stops with a clear error', async () => {
    const cwd = await project({ auth: true, spec: '/bye' });
    const r = await runCli(['crawl', `${app.url}/bye`, '--json'], { cwd });
    expect(r.code).toBe(EXCLUDED_START_CODE);
    expect(r.stderr).toContain(`cannot crawl ${app.url}/bye: it redirects to /logout, which a signed-in run never requests`);
    expect(hits('/logout')).toEqual({ HEAD: 0, GET: 0 });
  });
});
