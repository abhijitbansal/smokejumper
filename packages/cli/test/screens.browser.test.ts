import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { latestRun, runCli, tempProject } from './helpers';

/** A page that is laid out at the width of its screen and tells its server the size of its window. */
const PAGE =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>s</title></head>' +
  '<body><main><h1>Shop</h1></main><script>fetch(`/size?at=${location.pathname}+${window.innerWidth}x${window.innerHeight}`)</script></body></html>';

describe('the screens of a run of the CLI (D411)', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({ routes: { '/shop': respond.html(PAGE), '/own': respond.html(PAGE), '/size': respond.text(200, 'ok') } });
  });
  afterAll(() => server.close());

  /** `<route> <size>` of every window a page of the server was opened in since `from` requests, each once. */
  const sizes = (from: number): string[] =>
    [...new Set(server.requests.slice(from).flatMap((q) => /^\/size\?at=([^+]+)\+(\d+x\d+)$/.exec(q.url)?.slice(1).join(' ') ?? []))].sort();

  const project = () =>
    tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${server.url}', viewports: ['tablet', { name: 'classic', width: 1600, ratio: '4:3' }, { name: 'short', width: 1000, height: 700 }] });\n`,
        'smokejumper/specs/specs.yaml': 'shop:\n  route: /shop\n  purpose: p\n  status: approved\nown:\n  route: /own\n  purpose: p\n  status: approved\n  viewports: [1000, 1100]\n',
      },
      { linkCli: true },
    );

  it("opens a preset, a ratio of the project and a spec's own widths at their heights, and records the screens", async () => {
    const cwd = await project();
    const from = server.requests.length;
    const r = await runCli(['run', '--no-model'], { cwd });
    expect(r.code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(sizes(from)).toEqual(['/own 1000x700', '/own 1100x900', '/shop 1000x700', '/shop 1600x1200', '/shop 768x1024']);
    expect(report.run.screens).toEqual([
      { name: 'tablet', width: 768, height: 1024 },
      { name: 'short', width: 1000, height: 700 },
      { name: '1100px', width: 1100, height: 900 },
      { name: 'classic', width: 1600, height: 1200 },
    ]);
  });

  it('opens a crawl at the screens named by --viewports, and records only those', async () => {
    const cwd = await project();
    const from = server.requests.length;
    const r = await runCli(['crawl', `${server.url}/shop`, '--viewports', 'macbook-16,classic,375'], { cwd });
    expect(r.code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(sizes(from)).toEqual(['/shop 1600x1200', '/shop 1728x1117', '/shop 375x812']);
    expect(report.run.screens).toEqual([
      { name: 'phone', width: 375, height: 812 },
      { name: 'classic', width: 1600, height: 1200 },
      { name: 'macbook-16', width: 1728, height: 1117 },
    ]);
  });
});
