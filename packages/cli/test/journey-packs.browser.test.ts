import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';
import { packFiles } from './pack-files';

const GO = `<button id="g">Go</button><p id="o"></p><script>document.getElementById('g').addEventListener('click',function(){document.getElementById('o').textContent='done';});</script>`;
const SPEC = `---\nroute: /go\npurpose: Go.\nflows:\n  - id: go\n    steps:\n      - Click Go\n    expect: 'shows "done"'\nstatus: approved\n---\n`;

// what a real run writes for a journey is what `review` and `analyze` read: the unit tests of both build that report by hand
describe('the files of a journey in the packs of a real run', () => {
  let site: TestServer;
  let dir = '';
  let cwd = '';
  beforeAll(async () => {
    site = await startServer({ routes: { '/go': respond.html(page(GO)) } });
    cwd = await tempProject({ 'smokejumper.config.yaml': configYaml({ baseURL: site.url, viewports: [1440] }), 'smokejumper/specs/go.md': SPEC });
    const run = await runCli(['run', '--no-model'], { cwd });
    expect(run.code).toBe(0);
    dir = (await latestRun(cwd)).dir;
  });
  afterAll(async () => {
    await site.close();
  });

  it('the review pack names the picture of the page after the journey', async () => {
    const r = await runCli(['review', dir], { cwd });
    expect(r.code).toBe(0);
    const shot = join(dir, 'screenshots', 'go@1440-flows.png');
    expect(await packFiles(dir)).toContain(`(1440 px, first viewport only): ${shot}\n`);
    expect((await stat(shot)).size).toBeGreaterThan(0);
  });

  it('the analyze pack names the request log of the journey and lists it as citable', async () => {
    const r = await runCli(['analyze', dir], { cwd });
    expect(r.code).toBe(0);
    const log = 'requests/go@1440-flows.json';
    // by the path relative to the run folder, which the pack gives once
    expect(await readFile(join(dir, 'analysis', 'pack.md'), 'utf8')).toContain(`\`${log}\``);
    expect((JSON.parse(await readFile(join(dir, 'analysis', 'pack.json'), 'utf8')) as { citable: string[] }).citable).toContain(log);
  });
});
