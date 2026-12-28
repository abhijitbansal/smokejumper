/** `CheckSession.probe`: what a check does with the page after everything else of the pass is read and saved (D602). */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { request, type APIRequestContext, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { createLinkStatusCache, runPagePass, type CheckPlugin, type ProbeResult, type RawFinding } from '../src/index';

let browser: Browser;
let server: TestServer;
let api: APIRequestContext;

beforeAll(async () => {
  browser = await connectBrowser();
  api = await request.newContext();
  server = await startServer({
    routes: {
      '/page': respond.html('<!doctype html><html lang="en"><title>t</title><main><button id="b">b</button></main></html>'),
      '/from-the-probe': respond.status(200),
    },
  });
});
afterAll(async () => {
  await api.dispose();
  await browser.close();
  await server.close();
});

const finding: RawFinding = { checkId: 'keyboard', severity: 'medium', gating: false, message: 'found by use', target: 'button', selector: '#b' };

function probing(probe: (page: Page) => Promise<ProbeResult>): CheckPlugin {
  return { id: 'keyboard', listener: false, needsPage: false, create: () => ({ setup: async () => {}, collect: async () => {}, evaluate: async () => [], probe }) };
}

async function pass(plugin: CheckPlugin, path = '/page') {
  const runDir = await makeTempDir('sj-probe-');
  const result = await runPagePass({
    browser,
    route: path,
    url: `${server.url}${path}`,
    width: 1440,
    checks: [plugin],
    devServer: false,
    links: createLinkStatusCache(api),
    excludes: [],
    runDir,
    key: 'k@1440',
    timeouts: { networkIdleMs: 2000, settleMs: 50 },
    onContext: blockNonLoopback,
  });
  return { ...result, runDir };
}

describe('CheckSession.probe', () => {
  it('runs after the request log is written, and its findings get the evidence of the page and a picture', async () => {
    const plugin = probing(async (page) => {
      await page.evaluate(() => fetch('/from-the-probe'));
      return { findings: [finding], warnings: ['one warning'], capped: ['keyboard'] };
    });

    const out = await pass(plugin);

    expect(server.requests.some((r) => r.url === '/from-the-probe')).toBe(true);
    expect(await readFile(join(out.runDir, 'requests/k@1440.json'), 'utf8')).not.toContain('/from-the-probe');
    expect(out.findings.map((f) => [f.message, f.route, f.viewport, f.evidence.requestLog, f.evidence.screenshot !== undefined, f.evidence.trace])).toEqual([
      ['found by use', '/page', 1440, 'requests/k@1440.json', true, undefined],
    ]);
    expect(out.findings[0]!.evidence.pictures).toHaveLength(1);
    expect(out.page.capped).toEqual(['keyboard']);
    expect(out.warnings).toEqual(['one warning']);
  });

  it('is not called for a page that did not load', async () => {
    let called = 0;
    const out = await pass(probing(async () => ((called += 1), { findings: [finding] })), '/nothing-here-is-a-404-but-loads');
    const failed = await runPagePass({
      browser,
      route: '/x',
      url: 'http://127.0.0.1:1/x',
      width: 1440,
      checks: [probing(async () => ((called += 1), { findings: [finding] }))],
      devServer: false,
      links: createLinkStatusCache(api),
      excludes: [],
      runDir: await makeTempDir('sj-probe-'),
      key: 'k@1440',
      onContext: blockNonLoopback,
    });

    // the control: a page that answers 404 is a page all the same
    expect(out.findings.map((f) => f.checkId)).toEqual(['keyboard']);
    expect(failed.findings.map((f) => f.checkId)).toEqual(['page']);
    expect(called).toBe(1);
  });

  it('is not called for a page that stalled, which its check is marked capped for', async () => {
    let called = 0;
    const stuck: CheckPlugin = {
      id: 'layout',
      listener: false,
      create: () => ({ setup: async () => {}, collect: async (page) => page.evaluate(() => { for (;;); }), evaluate: async () => [] }),
    };
    const result = await runPagePass({
      browser,
      route: '/page',
      url: `${server.url}/page`,
      width: 1440,
      checks: [stuck, probing(async () => ((called += 1), { findings: [finding] }))],
      devServer: false,
      links: createLinkStatusCache(api),
      excludes: [],
      runDir: await makeTempDir('sj-probe-'),
      key: 'k@1440',
      timeouts: { networkIdleMs: 2000, settleMs: 50, readMs: 1500 },
      onContext: blockNonLoopback,
    });

    expect(called).toBe(0);
    expect(result.page.incomplete).toEqual(['layout']);
    expect(result.page.capped).toEqual(['keyboard']);
  });

  it('that throws is a warning and leaves the page complete', async () => {
    const out = await pass(probing(async () => Promise.reject(new Error('broke\nsomewhere'))));

    expect(out.findings).toEqual([]);
    expect(out.page.incomplete).toBeUndefined();
    expect(out.page.capped).toEqual(['keyboard']);
    expect(out.warnings).toEqual(['check keyboard could not use the page: broke']);
  });
});
