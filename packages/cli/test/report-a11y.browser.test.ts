import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { a11y } from '@smokejumper/checks';
import { createLinkStatusCache, runPagePass } from '@smokejumper/core';
import { request as pwRequest, type APIRequestContext, type Browser } from 'playwright';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUGGY_PAGE, latestRun, runCli, tempProject } from './helpers';

describe('rendered HTML report', () => {
  let browser: Browser;
  let site: TestServer;
  let reportServer: TestServer;
  let api: APIRequestContext;
  beforeAll(async () => {
    browser = await connectBrowser();
    api = await pwRequest.newContext();
    site = await startServer({ routes: { '/buggy': respond.html(BUGGY_PAGE) } });
  });
  afterAll(async () => {
    await api.dispose();
    await browser.close();
    await site.close();
    await reportServer?.close();
  });

  it('has no serious or critical accessibility violations at 375 and 1440', async () => {
    const cwd = await tempProject();
    const r = await runCli(['crawl', `${site.url}/buggy`, '--viewports', '1440'], { cwd });
    expect(r.code).toBe(1);
    const run = await latestRun(cwd);
    expect(run.report.findings.length).toBeGreaterThan(0);
    reportServer = await startServer({ dir: run.dir });
    for (const width of [375, 1440]) {
      const pass = await runPagePass({
        browser, route: '/report', url: `${reportServer.url}/report.html`, width, checks: [a11y], devServer: false,
        links: createLinkStatusCache(api), excludes: [], runDir: await mkdtemp(join(tmpdir(), 'sj-rep-')), key: `report@${width}`,
        timeouts: { networkIdleMs: 2000, settleMs: 100 }, onContext: blockNonLoopback,
      });
      const bad = pass.findings.filter((f) => f.severity === 'critical' || f.severity === 'high');
      expect(bad.map((f) => `${f.target}: ${f.message}`), `width ${width}`).toEqual([]);
      expect(pass.warnings).toEqual([]);
    }
  });
});
