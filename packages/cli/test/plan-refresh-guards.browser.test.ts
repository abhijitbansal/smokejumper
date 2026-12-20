import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

// `plan --refresh` takes its targets from a new source: the `route` and `url` of the specs that exist. The guards of a visit
// (destructive path with http access, another origin, a sign-in) belong to `visitRequest`, `visit` and `refreshTargets`; this
// file proves that the server gets no request when a spec's page is one the guards refuse (security review after Task 7A, B3).

const DESTRUCTIVE_WHY = 'it is a logout or delete path, which a run that sends http.headers or http.credentials never requests';

describe('plan --refresh requests no page that a guard refuses', () => {
  let app: TestServer;
  let idp: TestServer;
  beforeAll(async () => {
    // another origin (another port): where a page of the app may send the visitor
    idp = await startServer({ routes: { '/x': respond.html(page('<p>Identity provider</p>')) } });
    app = await startServer({
      routes: {
        '/ok/': respond.html(page('<p>Ok</p>')),
        '/account/delete': respond.html(page('<p>Account deleted</p>')),
        '/sso': (req, res) => respond.redirect(`${idp.url}/x`)(req, res),
        '/secure': respond.html(page('<p>Signed-in data of the test account</p>')),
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

  const spec = (route: string, extra = ''): string => `---\nroute: ${route}\n${extra}purpose: A page.\nstatus: draft\n---\n`;
  const SPECS = {
    'smokejumper/specs/ok.md': spec('/ok/'),
    'smokejumper/specs/danger.md': spec('/account/delete'),
    'smokejumper/specs/sso.md': spec('/sso'),
    'smokejumper/specs/secure.md': spec('/secure', 'auth: admin\n'),
  };
  const BEARER = ", http: { headers: { authorization: 'Bearer t' } }";
  const project = (http: string) =>
    tempProject(
      { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${app.url}', viewports: [1440]${http} });\n`, ...SPECS },
      { linkCli: true },
    );
  const hits = (pathname: string) => app.requests.filter((q) => q.url.split('?')[0] === pathname).length;
  const packOf = async (cwd: string): Promise<{ refreshable: Array<{ specId: string }>; access?: boolean }> => {
    const runsDir = join(cwd, '.smokejumper', 'runs');
    const id = (await readdir(runsDir)).find((n) => n !== 'latest.txt') as string;
    return JSON.parse(await readFile(join(runsDir, id, 'plan', 'pack.json'), 'utf8'));
  };
  const offeredIds = async (cwd: string): Promise<string[]> => (await packOf(cwd)).refreshable.map((s) => s.specId);

  it('with http.headers it never requests the delete path of a spec, the page of a signed-in spec or another origin, and still packs the page no guard refuses', async () => {
    const cwd = await project(BEARER);

    const r = await runCli(['plan', '--refresh'], { cwd });

    expect(r.code).toBe(0);
    // positive control: the one spec that no guard refuses was read, with the header
    expect(app.requests.find((q) => q.url === '/ok/')?.headers.authorization).toBe('Bearer t');
    expect(await offeredIds(cwd)).toEqual(['ok']);
    // D356: the pages were read with the header, so the pack says so and its ingest proposes every update
    expect((await packOf(cwd)).access).toBe(true);
    // the destructive path of a spec: not requested, and listed with the reason
    expect(hits('/account/delete')).toBe(0);
    expect(r.stderr).toContain(`warning: not refreshable danger: ${DESTRUCTIVE_WHY}\n`);
    // a spec that signs in: its page is not requested, and it is listed as not refreshable
    expect(hits('/secure')).toBe(0);
    expect(r.stderr).toContain('warning: not refreshable secure: it needs the sign-in "admin", which plan --refresh does not use\n');
    // a page that sends the visitor to another origin: the page is asked, the other origin never
    expect(hits('/sso')).toBeGreaterThan(0);
    expect(idp.requests).toEqual([]);
    expect(r.stderr).toContain(`warning: not refreshable sso: redirected to another origin (${idp.url})`);
  });

  it('without http access the same delete path is requested and packed, so the guard above is what held it back (control)', async () => {
    const cwd = await project('');

    const r = await runCli(['plan', '--refresh'], { cwd });

    expect(r.code).toBe(0);
    expect(hits('/account/delete')).toBeGreaterThan(0);
    expect(await offeredIds(cwd)).toContain('danger');
    expect(await packOf(cwd)).not.toHaveProperty('access');
    expect(r.stderr).not.toContain(DESTRUCTIVE_WHY);
    // a spec that signs in is left out of a refresh whatever the config says
    expect(hits('/secure')).toBe(0);
    expect(r.stderr).toContain('warning: not refreshable secure:');
  });
});
