/** A page `plan` cannot read is said so for that route, and the crawl goes on: the same `visit` as the drafts of a run. */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

let site: TestServer;
beforeAll(async () => {
  site = await startServer({
    routes: {
      '/': respond.html(page('<a href="/boom">boom</a><a href="/ok">ok</a>')),
      '/ok': respond.html(page('<p>fine</p>')),
      // the read of the anchors throws, so this page cannot be read
      '/boom': respond.html(page('<p>boom</p>', '<script>document.querySelectorAll = () => { throw new Error("no") }</script>')),
    },
  });
});
afterAll(() => site.close());

const project = (): Promise<string> =>
  tempProject({ 'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440] });\n` }, { linkCli: true });

describe('plan and a page that cannot be read', () => {
  it('says so for that route and drafts the others', async () => {
    const dir = await project();

    const r = await runCli(['plan', '--all', '--no-model'], { cwd: dir });

    expect(r.stderr).toContain('warning: skipped /boom: the page could not be read: the browser reported an error\n');
    const specs = await readFile(join(dir, 'smokejumper', 'specs', 'specs.yaml'), 'utf8');
    expect([...specs.matchAll(/^\s*route: (\S+)/gm)].map((m) => m[1])).toEqual(['/', '/ok']);
    expect(r.code).toBe(0);
  });

  it('says so and exits 2 when the one route it was given cannot be read', async () => {
    const dir = await project();

    const r = await runCli(['plan', '/boom', '--no-model'], { cwd: dir });

    expect(r.stderr).toContain('error: cannot plan /boom: the page could not be read: the browser reported an error\n');
    expect(r.code).toBe(2);
  });
});
