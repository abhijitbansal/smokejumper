// The outcome of `run`, `crawl` and `baseline` that reach a report, through `runCli` with the shared headless browser. The cases that
// need no browser are in outcome.test.ts; this file holds the three that do.
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { CLEAN_PAGE, page, tempProject } from './helpers';

const UNLABELLED = '<form><input id="email" name="email" type="email"></form>';

describe('the outcome of a command that makes a report', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({ routes: { '/page': respond.html(CLEAN_PAGE), '/bad': respond.html(page(UNLABELLED)) } });
  });
  afterAll(() => server.close());

  // `gate`: whether the unlabelled input of `/bad` fails the run (D408); the tests of the verdict need a finding that gates
  const project = (route: string, gate = true) =>
    tempProject({
      'smokejumper.config.mjs': `export default ${JSON.stringify({ baseURL: server.url, framework: 'generic', viewports: [375], checks: { a11y: { gate } } })};\n`,
      'smokejumper/specs/page.md': `---\nroute: ${route}\npurpose: test\nviewports: [375]\nstatus: approved\n---\n`,
    });

  const outcomeOf = async (argv: string[], cwd: string) => {
    const f = fakeIo(cwd, { SMOKEJUMPER_BROWSER_WS: inject('wsEndpoint'), SMOKEJUMPER_LOG_DIR: join(cwd, 'logs') });
    const code = await runCli(argv, f.io);
    return { code, outcome: f.invocation.outcome };
  };

  it('run: a clean page is a PASS with the run it wrote and the one spec of the project', async () => {
    const cwd = await project('/page');

    const { code, outcome } = await outcomeOf(['run'], cwd);

    expect(code).toBe(0);
    expect(outcome).toMatchObject({ command: 'run', code: 0, hasConfig: true, verdict: 'PASS', findings: 0, gating: 0, specs: 1, anonymous: false, via: 'run', earlierRun: false, skippedPasses: 0, budgetExhausted: false });
    expect((outcome as { reportPath: string }).reportPath).toBe(join(cwd, '.smokejumper', 'runs', (outcome as { runRef: string }).runRef, 'report.html'));
  });

  it('run: a page with a bug is a FAIL that counts the finding that gates', async () => {
    const { code, outcome } = await outcomeOf(['run'], await project('/bad'));

    expect(code).toBe(1);
    expect(outcome).toMatchObject({ command: 'run', code: 1, verdict: 'FAIL', findings: 1, gating: 1 });
  });

  it('run: with the default config the same page is a PASS that still counts the accessibility finding (D408)', async () => {
    const { code, outcome } = await outcomeOf(['run'], await project('/bad', false));

    expect(code).toBe(0);
    expect(outcome).toMatchObject({ command: 'run', code: 0, verdict: 'PASS', findings: 1, gating: 0 });
  });

  it('crawl: counts the specs of the project and is not anonymous when the address is the project own (design 2: a crawl reads them too)', async () => {
    const { outcome } = await outcomeOf(['crawl', `${server.url}/page`], await project('/page'));

    expect(outcome).toMatchObject({ command: 'crawl', via: 'crawl', verdict: 'PASS', specs: 1, anonymous: false });
  });

  it('baseline: records the findings of the run and says how many entries the file holds', async () => {
    const { code, outcome } = await outcomeOf(['baseline'], await project('/bad'));

    expect(code).toBe(0);
    expect(outcome).toMatchObject({ command: 'baseline', code: 0, verdict: 'FAIL', findings: 1, entries: 1 });
  });
});
