/** A run says it was signed in only when something it did used a sign-in: a configured `auth` that no spec or crawl used is none. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { latestRun, page, runCli, tempProject } from './helpers';

let site: TestServer;
beforeAll(async () => {
  site = await startServer({ routes: { '/': respond.html(page('<p>Home.</p>')), '/account': respond.html(page('<p>Account.</p>')) } });
});
afterAll(() => site.close());

const STATE = `${JSON.stringify({ cookies: [{ name: 'sid', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] })}\n`;

const spec = (route: string, extra = '') => `---\nroute: ${route}\npurpose: p\nstatus: approved\n${extra}---\n`;

async function ran(specs: Record<string, string>) {
  const dir = await tempProject(
    {
      'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440], auth: { user: { storageState: 'auth/user.json' } } });\n`,
      'auth/user.json': STATE,
      ...specs,
    },
    { linkCli: true },
  );
  const r = await runCli(['run', '--no-model'], { cwd: dir });
  expect(r.code).toBe(0);
  return { out: `${r.stdout}${r.stderr}`, signedIn: (await latestRun(dir)).report.run.signedIn as unknown };
}

describe('whether a run was signed in', () => {
  it('is not, when the configured sign-in is used by no spec that ran', async () => {
    const got = await ran({ 'smokejumper/specs/home.md': spec('/') });

    expect(got.signedIn).toBe(false);
    expect(got.out).toContain('note: this copy shows the screens of your app.');
    expect(got.out).not.toContain('was signed in');
  });

  it('is, when one spec that ran has that sign-in', async () => {
    const got = await ran({ 'smokejumper/specs/home.md': spec('/'), 'smokejumper/specs/account.md': spec('/account', 'auth: user\n') });

    expect(got.signedIn).toBe(true);
    expect(got.out).toContain('warning: this run was signed in, so the copy shows what the signed-in session saw');
  });
});
