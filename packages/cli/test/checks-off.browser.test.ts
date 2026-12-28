/**
 * `checks.<id>.enabled` through the built command (D580): a check that is off does not run, the report names it, a comparison
 * calls nothing it found "fixed", and a run that nothing is left to fail says so once.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { configYaml, latestRun, page, runCli, tempProject } from './helpers';

const NOISY = page('<p>Hello.</p><script>console.error("the cart could not be read")</script>');
const SPEC = '---\nroute: /\npurpose: test\nviewports: [1440]\nstatus: approved\n---\n';

describe('a check that is switched off', () => {
  let site: TestServer;
  beforeAll(async () => {
    site = await startServer({ routes: { '/': respond.html(NOISY) } });
  });
  afterAll(() => site.close());

  const config = (checks: Record<string, unknown>) => configYaml({ baseURL: site.url, viewports: [1440], checks });
  const project = (checks: Record<string, unknown> = {}) => tempProject({ 'smokejumper.config.yaml': config(checks), 'smokejumper/specs/home.md': SPEC });
  const off = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, { enabled: false }]));

  it('does not run, is named in the report, and its earlier finding is not looked at rather than fixed', async () => {
    const cwd = await project();
    expect((await runCli(['run'], { cwd })).code).toBe(1);
    const before = (await latestRun(cwd)).report;
    expect(before.findings.map((f: { source: string }) => f.source)).toEqual(['console']);
    expect(before.run.looked).not.toHaveProperty('off');

    await writeFile(join(cwd, 'smokejumper.config.yaml'), config(off('console', 'layout')));
    expect((await runCli(['run'], { cwd })).code).toBe(0);
    const after = (await latestRun(cwd)).report;
    expect(after.findings).toEqual([]);
    expect(after.run.looked.off).toEqual(['console', 'layout']);
    expect(after.run.looked.checks).not.toContain('console');
    expect(after.run.looked.checks).toContain('overflow');
    // other checks that can fail a run are on, so nothing is said of the switches
    expect(after.warnings.filter((w: string) => w.startsWith('checks: '))).toEqual([]);

    const compared = JSON.parse((await runCli(['compare', '--json'], { cwd })).stdout).comparison;
    // nothing fixed, the console problem not looked for, and both checks named as not run
    expect([compared.fixed.total, compared.notChecked.problems, compared.notChecked.checks]).toEqual([0, 1, 2]);
  });

  it('warns once when every check that can fail a run is off', async () => {
    const cwd = await project(off('overflow', 'duplicate-requests', 'console', 'failed-requests', 'broken-links', 'perf'));
    expect((await runCli(['run'], { cwd })).code).toBe(0);
    const { report } = await latestRun(cwd);
    expect(report.warnings.filter((w: string) => w.startsWith('checks: '))).toEqual([
      'checks: every check that can fail a run is switched off (checks.<id>.enabled), so this run fails only for a page that does not load or is redirected, and for a journey',
    ]);
  });
});
