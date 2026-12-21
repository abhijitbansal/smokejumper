import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { CLEAN_PAGE, latestRun, page, runCli, tempProject } from './helpers';

// The app version a run records (D347): the owner's word, the project's package.json, then the first page.

// an AWS key id built from parts, so no committed file holds a secret-shaped string (D283)
const SECRET_SHAPED = 'AK' + 'IA' + 'ABCDEFGHIJKLMNOP';
const NO_ENV = { SMOKEJUMPER_APP_VERSION: '' };

describe('run.app of a crawl', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({
      routes: {
        '/clean': respond.html(CLEAN_PAGE),
        '/meta': respond.html(page('<p>Versioned.</p>', '<meta name="app-version" content="3.1.0">')),
      },
    });
  });
  afterAll(() => server.close());

  const crawl = (cwd: string, path: string, env: Record<string, string> = NO_ENV) =>
    runCli(['crawl', `${server.url}${path}`, '--viewports', '1440'], { cwd, env });
  const configTs = (baseURL: string, app: string) =>
    `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${baseURL}', viewports: [1440]${app} });\n`;

  it('records the version of the environment, over the page', async () => {
    const cwd = await tempProject();
    const r = await crawl(cwd, '/meta', { SMOKEJUMPER_APP_VERSION: '5.0.0' });
    expect(r.code).toBe(0);
    expect((await latestRun(cwd)).report.run.app).toEqual({ version: '5.0.0', source: 'env' });
  });

  it('records the version a meta tag of the first page names when nothing else does', async () => {
    const cwd = await tempProject();
    expect((await crawl(cwd, '/meta')).code).toBe(0);
    expect((await latestRun(cwd)).report.run.app).toEqual({ version: '3.1.0', source: 'meta' });
  });

  it('records no app when nothing names a version (control)', async () => {
    const cwd = await tempProject();
    expect((await crawl(cwd, '/clean')).code).toBe(0);
    expect('app' in (await latestRun(cwd)).report.run).toBe(false);
  });

  it('prefers the config over package.json, and package.json over the page, for a loopback base URL', async () => {
    const withConfig = await tempProject(
      { 'smokejumper.config.ts': configTs(server.url, ", app: { version: '8.8.8' }"), 'package.json': '{"version":"7.7.7"}' },
      { linkCli: true },
    );
    expect((await crawl(withConfig, '/meta')).code).toBe(0);
    expect((await latestRun(withConfig)).report.run.app).toEqual({ version: '8.8.8', source: 'config' });

    const onlyPackage = await tempProject({ 'smokejumper.config.ts': configTs(server.url, ''), 'package.json': '{"version":"7.7.7"}' }, { linkCli: true });
    expect((await crawl(onlyPackage, '/meta')).code).toBe(0);
    expect((await latestRun(onlyPackage)).report.run.app).toEqual({ version: '7.7.7', source: 'package.json' });
  });

  it('lets the environment win over the config', async () => {
    const cwd = await tempProject({ 'smokejumper.config.ts': configTs(server.url, ", app: { version: '8.8.8' }") }, { linkCli: true });
    expect((await crawl(cwd, '/clean', { SMOKEJUMPER_APP_VERSION: '5.0.0' })).code).toBe(0);
    expect((await latestRun(cwd)).report.run.app).toEqual({ version: '5.0.0', source: 'env' });
  });

  it('does not give the project version, from the config or from package.json, to a crawl of another origin', async () => {
    // the config's baseURL is a loopback URL on another port, so the folder's package.json would apply to it if the crawl were the project's
    const cwd = await tempProject(
      { 'smokejumper.config.ts': configTs('http://127.0.0.1:9', ", app: { version: '9.9.9' }"), 'package.json': '{"version":"7.7.7"}' },
      { linkCli: true },
    );
    const r = await crawl(cwd, '/clean');
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('running anonymously');
    expect('app' in (await latestRun(cwd)).report.run).toBe(false);
  });
});

describe('a version of the owner that cannot be stored is an exit 2 before any run', () => {
  const DEAD = 'http://127.0.0.1:9/';
  const crawlDead = (cwd: string, env: Record<string, string>) => runCli(['crawl', DEAD, '--viewports', '1440'], { cwd, env });

  it('refuses a SMOKEJUMPER_APP_VERSION that is not a version, names the rule and not the value', async () => {
    const cwd = await tempProject();
    const r = await crawlDead(cwd, { SMOKEJUMPER_APP_VERSION: 'x y' });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('SMOKEJUMPER_APP_VERSION must be 1 to 64 characters');
    expect(r.stderr).not.toContain('x y');
    expect(await readdir(cwd)).toEqual([]); // no run folder was made
  });

  it('refuses a SMOKEJUMPER_APP_VERSION that has the shape of a secret, without the value', async () => {
    const cwd = await tempProject();
    const r = await crawlDead(cwd, { SMOKEJUMPER_APP_VERSION: SECRET_SHAPED });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('SMOKEJUMPER_APP_VERSION must not have the shape of a secret');
    expect(r.stderr).not.toContain(SECRET_SHAPED);
  });

  it('is told of the dead URL, not of the version, when the version is fine (control)', async () => {
    const cwd = await tempProject();
    const r = await crawlDead(cwd, { SMOKEJUMPER_APP_VERSION: '1.0.0' });
    expect(r.code).toBe(2);
    expect(r.stderr).not.toContain('SMOKEJUMPER_APP_VERSION');
  });

  it.each([
    ['is not a version', 'x y', 'invalid config key "app.version": must be 1 to 64 characters'],
    ['has the shape of a secret', SECRET_SHAPED, 'invalid config key "app.version": must not have the shape of a secret'],
  ])('refuses a config app.version that %s', async (_name, version, message) => {
    const cwd = await tempProject(
      { 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${DEAD}', app: { version: '${version}' } });\n` },
      { linkCli: true },
    );
    const r = await runCli(['crawl', DEAD, '--viewports', '1440'], { cwd, env: NO_ENV });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(message);
    expect(r.stderr).not.toContain(SECRET_SHAPED);
  });
});
