// A request the signed-in guard stopped is answered empty. When the page then has an error, the report says where to look.
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRun, runPagePass, silentLogger, type CheckPlugin, type FlowExecutor } from '@smokejumper/core';
import { parseSpec } from '@smokejumper/spec';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { a11y, consoleCheck, failedRequests, overflow } from '../src/index';

const html = (script: string) => respond.html(`<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>t</h1></main><script>${script}</script></body></html>`);
const WARNING = 'signed-in safety did not send a request to /api/delete-draft and answered it empty; an error on this page may come from that';

describe('the warning of a request the signed-in guard stopped', () => {
  let browser: Browser;
  let app: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    app = await startServer({
      routes: {
        '/reads': html("fetch('/api/delete-draft').then((r) => r.json());"),
        '/list': html("fetch('/api/deleted-items').then((r) => r.json());"),
        '/sends': html("fetch('/api/delete-draft');"),
        '/own-error': html("throw new Error('boom');"),
        '/icons': respond.html('<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>t</h1><button type="button"><img src="/icons/delete.svg" alt="Delete"></button><img src="/users/sign_out.png" alt="Sign out"></main></body></html>'),
        '/form': html("document.querySelector('main').insertAdjacentHTML('beforeend', '<button id=save>Save</button>'); document.getElementById('save').onclick = () => fetch('/api/delete-draft').then((r) => r.json());"),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await app.close();
  });

  async function pass(path: string, checks: CheckPlugin[] = [consoleCheck]) {
    return runPagePass({
      browser,
      route: path,
      url: `${app.url}${path}`,
      width: 1440,
      devServer: false,
      links: { check: async () => ({ status: 200, method: 'HEAD' }) },
      excludes: [],
      runDir: await makeTempDir('sj-guard-warn-'),
      key: 'p@1440',
      checks,
      // a header alone turns the guard on, so no state file is needed
      http: { headers: { 'x-bypass': 't' } },
      guardDestructive: true,
      onContext: blockNonLoopback,
      timeouts: { networkIdleMs: 1500, settleMs: 100 },
    });
  }

  it('names the stopped request when the page has an exception', async () => {
    const result = await pass('/reads');
    expect(result.findings.map((f) => f.checkId)).toEqual(['console']);
    expect(result.warnings).toEqual([WARNING]);
  });

  it('keeps a read of a state word stopped: the exception still gates, and the warning says where to look', async () => {
    const result = await pass('/list');
    expect(result.findings.map((f) => [f.checkId, f.gating])).toEqual([['console', true]]);
    expect(result.warnings).toEqual(['signed-in safety did not send a request to /api/deleted-items and answered it empty; an error on this page may come from that']);
    expect(app.requests.filter((r) => r.url === '/api/deleted-items')).toEqual([]);
  });

  it('says nothing when the page has no error', async () => {
    const result = await pass('/sends');
    expect([result.findings, result.warnings, result.page.skippedPaths]).toEqual([[], [], ['/api/delete-draft']]);
  });

  it('names the stopped request when a flow step causes the exception', async () => {
    const spec = parseSpec('---\nroute: /form\npurpose: p\nflows:\n  - id: save\n    steps: [Click save]\nstatus: approved\n---\n', '/r/specs/form.md', '/r').spec;
    // clicks, and waits for the error that the empty answer causes
    const flows: FlowExecutor = {
      async run(page, input) {
        await Promise.all([page.waitForEvent('pageerror'), page.click('#save')]);
        return { specId: input.spec.id, route: '/form', flowId: input.flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1 };
      },
    };
    const outcome = await executeRun(
      {
        mode: 'run', baseURL: app.url, targets: [{ spec, url: '/form', viewports: [], flowViewport: 1440 }], specs: [spec], excludes: [],
        concurrency: 1, devServer: false, runDir: await makeTempDir('sj-guard-warn-flow-'), deadline: Date.now() + 60_000,
        http: { headers: { 'x-bypass': 't' } },
      },
      { checks: [consoleCheck], log: silentLogger, browser, flows },
    );
    expect(outcome.findings.map((f) => f.checkId)).toEqual(['console']);
    expect(outcome.warnings).toEqual([`/form@1440 (flows): ${WARNING}`]);
  });

  it('brings no finding of its own when it stops an icon that is named for a listed word', async () => {
    const result = await pass('/icons', [consoleCheck, failedRequests, a11y, overflow]);
    expect([result.findings, result.warnings, result.page.skippedPaths]).toEqual([[], [], ['/icons/delete.svg', '/users/sign_out.png']]);
  });

  it('says nothing when the page has an error and nothing was stopped', async () => {
    const result = await pass('/own-error');
    expect([result.findings.map((f) => f.checkId), result.warnings]).toEqual([['console'], []]);
  });
});
