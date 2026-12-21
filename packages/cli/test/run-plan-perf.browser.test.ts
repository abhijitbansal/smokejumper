// `buildRunReport` builds the plan the run executes. Nothing else in the suite reaches that line: run-flags and crawl-flags
// stop at `prepareRun`. The real `executeRun` is watched, so a run that drops `perf.longRequests` from its plan fails here.
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { executeRun } from '@smokejumper/core';
import { prepareRun } from '../src/commands/run';
import { buildRunReport } from '../src/commands/shared';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { fakeIo } from './fake-io';
import { CLEAN_PAGE, tempProject } from './helpers';

vi.mock('@smokejumper/core', async (importActual) => {
  const actual = await importActual<typeof import('@smokejumper/core')>();
  return { ...actual, executeRun: vi.fn(actual.executeRun) };
});

beforeEach(() => {
  vi.mocked(executeRun).mockClear();
});

describe('buildRunReport puts perf.longRequests in the run plan', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({ routes: { '/page': respond.html(CLEAN_PAGE) } });
  });
  afterAll(() => server.close());

  const planOf = async (perf: object) => {
    const cwd = await tempProject({
      'smokejumper.config.mjs': `export default ${JSON.stringify({ baseURL: server.url, framework: 'generic', viewports: [1440], perf })};\n`,
      'smokejumper/specs/page.md': '---\nroute: /page\npurpose: test\nviewports: [1440]\nstatus: approved\n---\n',
    });
    const f = fakeIo(cwd, { SMOKEJUMPER_BROWSER_WS: inject('wsEndpoint') });
    const args = await prepareRun({}, f.io);
    if (typeof args === 'number') throw new Error(`prepareRun exited ${args}: ${f.stderr()}`);
    await buildRunReport(args, { useBaseline: false });
    expect(executeRun).toHaveBeenCalledOnce();
    return vi.mocked(executeRun).mock.calls[0]![0].perf;
  };

  it('the config list reaches the plan, apart from the thresholds', async () => {
    const perf = await planOf({ longRequests: ['/api/poll/**'], slowFailMs: 20000 });
    expect(perf?.longRequests).toEqual(['/api/poll/**']);
    expect(perf?.thresholds).toMatchObject({ slowWarnMs: 5000, slowFailMs: 20000 });
    expect(perf?.thresholds).not.toHaveProperty('longRequests');
  });

  it('a config without the key gives an empty list (control)', async () => {
    expect((await planOf({}))?.longRequests).toEqual([]);
  });
});
