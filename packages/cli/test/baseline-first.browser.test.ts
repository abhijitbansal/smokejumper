/** A baseline that cannot be read stops `run` and `crawl` before the browser starts, so no finished run loses its report to it. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

let site: TestServer;
beforeAll(async () => {
  site = await startServer({ routes: { '/': respond.html(page('<p>fine</p>')) } });
});
afterAll(() => site.close());
beforeEach(() => {
  site.requests.length = 0;
});

const project = (baseline: string): Promise<string> =>
  tempProject(
    {
      'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', viewports: [1440] });\n`,
      'smokejumper/specs/home.md': '---\nroute: /\npurpose: home\nstatus: approved\n---\n',
      'smokejumper/baseline.json': baseline,
    },
    { linkCli: true },
  );

const CONFLICT = '<<<<<<< HEAD\n{"version":1,"entries":[]}\n=======\n{"version":1,"entries":[]}\n>>>>>>> other\n';

describe.each([
  ['run', () => ['run', '--no-model']],
  ['crawl', () => ['crawl', site.url]],
])('%s with a baseline', (_name, args) => {
  it('that is not valid JSON exits 2 before it asks the site for anything', async () => {
    const dir = await project(CONFLICT);

    const r = await runCli(args(), { cwd: dir });

    expect(r.stderr).toContain('is not valid JSON, so it is not a smokejumper baseline');
    expect(r.code).toBe(2);
    expect(site.requests).toEqual([]);
    expect(existsSync(join(dir, '.smokejumper', 'runs'))).toBe(false);
  });

  it('that is valid runs and asks the site (control)', async () => {
    const r = await runCli(args(), { cwd: await project('{"version":1,"entries":[]}\n') });

    expect(r.code).toBe(0);
    expect(site.requests.length).toBeGreaterThan(0);
  });
});
