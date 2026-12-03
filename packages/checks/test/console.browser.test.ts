import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { consoleCheck } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

describe('console check', () => {
  let env: Env;
  let other: TestServer;
  beforeAll(async () => {
    other = await startServer({
      routes: {
        '/data': respond.json(200, { ok: true }),
        '/throws.js': respond.text(200, "throw new Error('secret cross-origin failure');", 'text/javascript'),
      },
    });
    const page = (body: string) =>
      respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1>${body}</main></body></html>`);
    env = await createEnv({
      routes: {
        '/console/clean-cors.html': page(`<script>fetch('${other.url}/data').catch(function () {});</script>`),
        '/console/trigger-script-error.html': page(`<script src="${other.url}/throws.js"></script>`),
      },
    });
  });
  afterAll(async () => {
    await env.close();
    await other.close();
  });

  const run = (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) =>
    env.run({ path: `/console/${path}`, checks: [consoleCheck], ...extra });

  it('flags console.error as medium and gating, merging repeats of the same message', async () => {
    const r = await run('trigger-console-error.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      checkId: 'console',
      severity: 'medium',
      gating: true,
      target: 'console.error:Cart sync failed for item N',
    });
    expect(r.findings[0]!.message).toContain('Cart sync failed for item 42');
    expect(r.findings[0]!.details).toMatchObject({ count: 2 });
  });

  it('flags an uncaught exception as high', async () => {
    const r = await run('trigger-throw.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'high', gating: true, target: 'exception:render boom' });
  });

  it('flags an unhandled promise rejection as high', async () => {
    const r = await run('trigger-rejection.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'high', gating: true, target: 'exception:unhandled boom' });
  });

  it.each([
    'clean-page',
    'clean-resizeobserver',
    'clean-failed-resource',
    'clean-extension',
    'clean-cors',
  ])('raises nothing on %s', async (name) => {
    const r = await run(`${name}.html`);
    expect(summarize(r), name).toEqual([]);
  });

  it('reports the real message of an exception thrown by a cross-origin script (CDP does not make it opaque)', async () => {
    const r = await run('trigger-script-error.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'high', gating: true, target: 'exception:secret cross-origin failure' });
  });

  it('marks a finding suppressed when a spec pattern matches (regex and substring)', async () => {
    for (const pattern of ['/Cart sync failed/', 'Cart sync']) {
      const r = await run('trigger-console-error.html', { checksConfig: { console: { ignore: [{ pattern }] } } });
      expect(r.findings, pattern).toHaveLength(1);
      expect(r.findings[0], pattern).toMatchObject({ gating: false, suppressedBy: { pattern } });
    }
  });
});
