import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

// D304: `plan` carries the config's http.headers and http.credentials like `run` does, so it never requests a logout or
// delete path with them either: a link to one is not followed, a typed route is refused, and a page's own scripts are held.

const WHY = 'it is a logout or delete path, which a run that sends http.headers or http.credentials never requests';

describe('plan with http.headers never requests a logout or delete path', () => {
  const token = randomUUID();
  let app: TestServer;
  beforeAll(async () => {
    app = await startServer({
      routes: {
        '/': respond.html(
          page(
            `<a href="/users/sign_out">out</a> <a href="/account/delete">delete</a> <a href="/unsubscribe/${token}">unsubscribe</a> <a href="/ok/">ok</a> <a href="/prefetch/">prefetch</a>`,
          ),
        ),
        '/ok/': respond.html(page('<p>Ok</p>')),
        '/prefetch/': respond.html(page(`<p>Loads</p><script>fetch('/api/auth/signout?_rsc=1'); fetch('/api/ok');</script>`)),
        '/api/ok': respond.json(200, { ok: true }),
        '/api/auth/signout': respond.json(200, { signedOut: true }),
      },
    });
  });
  afterAll(() => app.close());
  beforeEach(() => {
    app.requests.length = 0;
  });

  const hits = (pathname: string) => app.requests.filter((q) => q.url.split('?')[0] === pathname).length;
  const project = (http: string) =>
    tempProject(
      { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${app.url}', viewports: [1440]${http} });\n` },
      { linkCli: true },
    );
  const BEARER = ", http: { headers: { authorization: 'Bearer t' } }";

  it('plan --all follows no link to one, names each skipped path with its token masked, and still plans the others', async () => {
    const cwd = await project(BEARER);
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    for (const p of ['/users/sign_out', '/account/delete', `/unsubscribe/${token}`]) expect(hits(p), p).toBe(0);
    // positive control: the other links were visited, with the header
    expect(app.requests.find((q) => q.url === '/ok/')?.headers.authorization).toBe('Bearer t');
    expect(r.stderr).toContain(`warning: skipped /users/sign_out: ${WHY}\n`);
    expect(r.stderr).toContain(`warning: skipped /account/delete: ${WHY}\n`);
    expect(r.stderr).toContain(`warning: skipped /unsubscribe/REDACTED: ${WHY}\n`);
    expect(r.stderr).not.toContain(token);
  });

  it('plan --all holds the scripts of a page it visits: the sign-out fetch is not sent, the other one is', async () => {
    const cwd = await project(BEARER);
    await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(hits('/api/ok')).toBeGreaterThan(0); // positive control: the page ran its script
    expect(hits('/api/auth/signout')).toBe(0);
  });

  it('plan <route> refuses a logout or delete route before it visits it', async () => {
    const cwd = await project(BEARER);
    const r = await runCli(['plan', '/account/delete', '--no-model'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: cannot plan /account/delete: ${WHY}\n`);
    expect(hits('/account/delete')).toBe(0);
    expect(hits('/')).toBeGreaterThan(0); // positive control: the reachability check ran
  });

  it('without a header or credential plan keeps its 0.2 requests (control)', async () => {
    const cwd = await project('');
    const r = await runCli(['plan', '--all', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    expect(hits('/account/delete')).toBeGreaterThan(0);
    expect(hits('/users/sign_out')).toBeGreaterThan(0);
    expect(hits('/api/auth/signout')).toBeGreaterThan(0);
    expect(r.stderr).not.toContain(WHY);
  });
});

// A redirect hop is not handed to a browser route (D304 (8)), so a page that the server redirects into a logout or delete
// path would reach it with the header. The visit asks the page by hand first, hop by hop, as the link probe of `run` does.
describe('a page that redirects into a logout or delete path (R1)', () => {
  const token = randomUUID();
  const REDIRECT_WHY = (path: string) => `it redirects to a logout or delete path (${path}), which a run that sends http.headers or http.credentials never requests`;
  let app: TestServer;
  let idp: TestServer;
  /** `/<name>1` to `/<name><last>`, each redirecting to the next, the last to `end` */
  const chain = (name: string, last: number, end: string): Record<string, RouteHandler> =>
    Object.fromEntries(Array.from({ length: last }, (_, i) => [`/${name}${i + 1}`, respond.redirect(i + 1 === last ? end : `/${name}${i + 2}`)]));
  beforeAll(async () => {
    // another origin (another port): an identity provider that sends the visitor back to the app's logout path
    idp = await startServer({ routes: { '/x': (req, res) => respond.redirect(`${app.url}/logout`)(req, res) } });
    app = await startServer({
      routes: {
        '/': respond.html(page('<a href="/bye">bye</a> <a href="/gone">gone</a> <a href="/ok/">ok</a>')),
        '/ok/': respond.html(page('<p>Ok</p>')),
        '/bye': (req, res) => respond.redirect('/logout')(req, res),
        '/gone': (req, res) => respond.redirect(`/account/delete/${token}`)(req, res),
        '/js-gone': respond.html(page("<p>One moment</p><script>setTimeout(() => { location.href = '/gone'; }, 50);</script>")),
        '/logout': respond.html(page('<p>Logged out</p>')),
        [`/account/delete/${token}`]: respond.html(page('<p>Deleted</p>')),
        // seven redirects to /logout: more than the probe follows (5), so it cannot see the end
        ...chain('long', 7, '/logout'),
        // five redirects to a plain page: the most the probe follows to the end
        ...chain('five', 5, '/ok/'),
        '/sso': (req, res) => respond.redirect(`${idp.url}/x`)(req, res),
      },
    });
  });
  afterAll(async () => {
    await app.close();
    await idp.close();
  });
  beforeEach(() => {
    app.requests.length = 0;
    idp.requests.length = 0;
  });

  const hits = (prefix: string) => app.requests.filter((q) => q.url.startsWith(prefix)).length;
  const project = (http: string) =>
    tempProject(
      { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${app.url}', viewports: [1440]${http} });\n` },
      { linkCli: true },
    );
  const BEARER = ", http: { headers: { authorization: 'Bearer t' } }";

  it('plan --all never sends the header to the path the redirect leads to, names the page, and plans the others', async () => {
    const r = await runCli(['plan', '--all', '--no-model'], { cwd: await project(BEARER) });
    expect(r.code).toBe(0);
    expect(hits('/logout')).toBe(0);
    expect(hits('/account/delete')).toBe(0);
    expect(app.requests.find((q) => q.url === '/bye')?.headers.authorization).toBe('Bearer t'); // positive control: the page itself was asked, with the header
    expect(app.requests.find((q) => q.url === '/ok/')?.headers.authorization).toBe('Bearer t');
    expect(r.stderr).toContain(`warning: skipped /bye: ${REDIRECT_WHY('/logout')}\n`);
    expect(r.stderr).toContain(`warning: skipped /gone: ${REDIRECT_WHY('/account/delete/REDACTED')}\n`);
    expect(r.stderr).not.toContain(token);
  });

  it('plan <route> refuses a route that redirects into one, exit 2', async () => {
    const r = await runCli(['plan', '/bye', '--no-model'], { cwd: await project(BEARER) });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: cannot plan /bye: ${REDIRECT_WHY('/logout')}\n`);
    expect(hits('/logout')).toBe(0);
    expect(app.requests.find((q) => q.url === '/bye')?.headers.authorization).toBe('Bearer t');
  });

  it('plan <route> does not take a page as the destructive path a script and a redirect left it on (a hop the probe could not see)', async () => {
    const r = await runCli(['plan', '/js-gone', '--no-model'], { cwd: await project(BEARER) });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: cannot plan /js-gone: ${REDIRECT_WHY('/account/delete/REDACTED')}\n`);
    expect(r.stderr).not.toContain(token);
    // the documented limit (D304 (8)): a redirect hop the browser follows after a script moved the page is not routed, so
    // the request is sent with the header before the page is refused by its final path. The day that is closed, change this.
    expect(app.requests.find((q) => q.url === `/account/delete/${token}`)?.headers.authorization).toBe('Bearer t');
  });

  it('plan --pack <route> refuses it the same way', async () => {
    const r = await runCli(['plan', '/bye', '--pack'], { cwd: await project(BEARER) });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(REDIRECT_WHY('/logout'));
    expect(hits('/logout')).toBe(0);
    expect(app.requests.find((q) => q.url === '/bye')?.headers.authorization).toBe('Bearer t'); // positive control: the page itself was asked, with the header
  });

  it('plan <route> refuses a redirect into a logout path with http.credentials too, and the page is asked with them', async () => {
    const r = await runCli(['plan', '/bye', '--no-model'], { cwd: await project(", http: { credentials: { username: 'u', password: 'p' } }") });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: cannot plan /bye: ${REDIRECT_WHY('/logout')}\n`);
    expect(hits('/logout')).toBe(0);
    expect(app.requests.find((q) => q.url === '/bye')?.headers.authorization).toBe(`Basic ${Buffer.from('u:p').toString('base64')}`);
  });

  // B1: a chain the probe cannot follow to its end (more than 5 same-origin redirects, a timeout, a network error) is not
  // loaded: the browser would follow it into /logout with the header on every hop.
  const UNFINISHED_WHY =
    'its redirect chain could not be followed to its end, and a run that sends http.headers or http.credentials never loads a page it cannot see the end of';

  it('plan <route> refuses a page whose seven redirects the probe cannot follow, and the logout path at their end is never requested', async () => {
    const r = await runCli(['plan', '/long1', '--no-model'], { cwd: await project(BEARER) });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: cannot plan /long1: ${UNFINISHED_WHY}\n`);
    expect(app.requests.find((q) => q.url === '/long1')?.headers.authorization).toBe('Bearer t'); // positive control: the chain was asked, with the header
    expect(hits('/long7')).toBe(0);
    expect(hits('/logout')).toBe(0);
  });

  it('plan <route> follows five redirects to a plain page, the most the probe sees to the end (control for the row above)', async () => {
    const r = await runCli(['plan', '/five1', '--no-model'], { cwd: await project(BEARER) });
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain(UNFINISHED_WHY);
    expect(app.requests.find((q) => q.url === '/ok/')?.headers.authorization).toBe('Bearer t');
  });

  // B2: a chain that leaves the origin and comes back into /logout: the browser re-applies the header on the later hops
  it('plan <route> refuses a page that redirects to another origin, which sends it back to /logout, and asks neither', async () => {
    const r = await runCli(['plan', '/sso', '--no-model'], { cwd: await project(BEARER) });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: cannot plan /sso: redirected to another origin (${idp.url})`);
    expect(app.requests.find((q) => q.url === '/sso')?.headers.authorization).toBe('Bearer t'); // positive control: the page itself was asked
    expect(idp.requests).toEqual([]);
    expect(hits('/logout')).toBe(0);
  });

  it('plan <route> with no header or credential still follows the page through another origin as in 0.2 (control)', async () => {
    const r = await runCli(['plan', '/sso', '--no-model'], { cwd: await project('') });
    expect(idp.requests.map((q) => q.url)).toEqual(['/x']);
    expect(r.stderr).not.toContain('could not be followed to its end');
  });

  it('routes --crawl never requests it and does not list the path it leads to', async () => {
    const r = await runCli(['routes', '--crawl', '--json'], { cwd: await project(BEARER) });
    expect(r.code).toBe(0);
    expect(hits('/logout')).toBe(0);
    expect(r.stdout).toContain('"/ok"'); // positive control: the crawl ran
    expect(r.stdout).not.toContain('/logout');
    expect(r.stderr).toContain(`warning: skipped /bye: ${REDIRECT_WHY('/logout')}\n`);
  });

  it('without a header or credential the same page is followed to its end as in 0.2 (control)', async () => {
    // /gone, not /bye: the built-in exclude `**/logout*` refuses a page that lands on /logout in every run
    const r = await runCli(['plan', '/gone', '--no-model'], { cwd: await project('') });
    expect(r.code).toBe(0);
    expect(hits('/account/delete')).toBeGreaterThan(0);
    expect(r.stderr).not.toContain('it redirects to a logout or delete path');
  });
});

// F2 (D352): an exclude glob is the user's never-visit list. A visit that sends http.headers stops the chain before the hop
// that a glob names, and does not load the page: the browser would send the header to every hop, and to the landing.
describe('a page that redirects into an excluded path (F2)', () => {
  const EXCLUDED = (path: string) => `redirected to the excluded path ${path}`;
  let app: TestServer;
  beforeAll(async () => {
    app = await startServer({
      routes: {
        '/': respond.html(page('<a href="/fwd">fwd</a> <a href="/land">land</a> <a href="/ok/">ok</a>')),
        '/ok/': respond.html(page('<p>Ok</p>')),
        // a hop in the middle of a chain, then a plain page
        '/fwd': respond.redirect('/admin/reset?all=1'),
        '/admin/reset': respond.redirect('/final'),
        '/final': respond.html(page('<p>Final</p>')),
        // the landing is the excluded path
        '/land': respond.redirect('/admin/reset-db'),
        '/admin/reset-db': respond.html(page('<p>Reset db</p>')),
      },
    });
  });
  afterAll(() => app.close());
  beforeEach(() => {
    app.requests.length = 0;
  });

  const hits = (prefix: string) => app.requests.filter((q) => q.url.startsWith(prefix)).length;
  const project = (extra: string) =>
    tempProject(
      { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${app.url}', viewports: [1440]${extra} });\n` },
      { linkCli: true },
    );
  const BEARER = ", http: { headers: { authorization: 'Bearer t' } }";
  const EXCLUDE = ", crawl: { exclude: ['/admin/reset*'] }";

  it('plan <route> refuses a chain that passes through an excluded hop, exit 2, and the hop and the page after it are never asked', async () => {
    const r = await runCli(['plan', '/fwd', '--no-model'], { cwd: await project(BEARER + EXCLUDE) });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: cannot plan /fwd: ${EXCLUDED('/admin/reset')}\n`);
    expect(app.requests.find((q) => q.url === '/fwd')?.headers.authorization).toBe('Bearer t'); // positive control: the page was asked, with the header
    expect(hits('/admin/reset')).toBe(0);
    expect(hits('/final')).toBe(0);
  });

  it('plan <route> refuses a page that lands on an excluded path before it loads it: the landing is never asked with the header', async () => {
    const r = await runCli(['plan', '/land', '--no-model'], { cwd: await project(BEARER + EXCLUDE) });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`error: cannot plan /land: ${EXCLUDED('/admin/reset-db')}\n`);
    expect(app.requests.find((q) => q.url === '/land')?.headers.authorization).toBe('Bearer t');
    expect(hits('/admin/reset-db')).toBe(0);
  });

  it('plan --all names both pages as skipped, plans the others, and never asks an excluded hop', async () => {
    const r = await runCli(['plan', '--all', '--no-model'], { cwd: await project(BEARER + EXCLUDE) });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(`warning: skipped /fwd: ${EXCLUDED('/admin/reset')}\n`);
    expect(r.stderr).toContain(`warning: skipped /land: ${EXCLUDED('/admin/reset-db')}\n`);
    expect(app.requests.find((q) => q.url === '/ok/')?.headers.authorization).toBe('Bearer t'); // positive control
    expect(hits('/admin/reset')).toBe(0);
    expect(hits('/admin/reset-db')).toBe(0);
    expect(hits('/final')).toBe(0);
  });

  it('the same chain is followed with the header when no glob names a hop (control for the rows above)', async () => {
    const r = await runCli(['plan', '/fwd', '--no-model'], { cwd: await project(BEARER) });
    expect(r.code).toBe(0);
    expect(app.requests.find((q) => q.url.startsWith('/admin/reset'))?.headers.authorization).toBe('Bearer t');
    expect(hits('/final')).toBeGreaterThan(0);
  });

  it('with no header or credential nothing is asked by hand first, as in 0.2: the hop is asked and only the landing is refused (control)', async () => {
    const r = await runCli(['plan', '/fwd', '--no-model'], { cwd: await project(EXCLUDE) });
    expect(r.code).toBe(0);
    expect(hits('/admin/reset')).toBeGreaterThan(0);
    expect(r.stderr).not.toContain('excluded path');
  });
});
