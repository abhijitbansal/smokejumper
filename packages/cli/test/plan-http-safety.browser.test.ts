import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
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
