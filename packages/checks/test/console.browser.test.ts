import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { consoleCheck } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

// built from parts, so no committed file holds a secret-shaped string; it starts at character 461 of the message
const LONG_JWT = ['eyJ' + 'hbGciOiJIUzI1NiJ9', 'eyJ' + 'zdWIiOiIxMjM0NTY3ODkwIn0', 'c2lnbmF0dXJlc2lnbmF0dXJl'].join('.');

describe('console check', () => {
  let env: Env;
  let other: TestServer;
  beforeAll(async () => {
    other = await startServer({
      routes: {
        '/data': respond.json(200, { ok: true }),
        '/throws.js': respond.text(200, "throw new Error('secret cross-origin failure');", 'text/javascript'),
        '/throws-dup.js': respond.text(200, "throw new Error('dup boom');", 'text/javascript'),
        '/lib.js': respond.text(200, 'window.callIt = function (cb) { cb(); };', 'text/javascript'),
      },
    });
    const page = (body: string) =>
      respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1>${body}</main></body></html>`);
    env = await createEnv({
      routes: {
        '/console/clean-cors.html': page(`<script>fetch('${other.url}/data').catch(function () {});</script>`),
        '/console/trigger-long-secret.html': page(`<script>console.error('${'x '.repeat(230)}${LONG_JWT} tail');</script>`),
        '/console/trigger-script-error.html': page(`<script src="${other.url}/throws.js"></script>`),
        '/console/trigger-same-message-both-origins.html': page(`<script src="${other.url}/throws-dup.js"></script><script>throw new Error('dup boom');</script>`),
        '/console/trigger-callback-through-third-party.html': page(`<script src="${other.url}/lib.js"></script><script>callIt(function () { throw new Error('app callback boom'); });</script>`),
      },
    });
  });
  afterAll(async () => {
    await env.close();
    await other.close();
  });

  const run = (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) =>
    env.run({ path: `/console/${path}`, checks: [consoleCheck], ...extra });

  // the message is cut at 500 characters: a secret across the cut has no shape once it is cut, so it is masked first
  it('prints no part of a secret that the 500-character cut would split', async () => {
    const r = await run('trigger-long-secret.html');
    expect(r.findings).toHaveLength(1);
    const { message } = r.findings[0]!;
    expect(message).toContain(`${'x '.repeat(230)}eyJh`);
    expect(message).not.toContain(LONG_JWT.slice(5, 25));
  });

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

  it('reports an exception thrown by a cross-origin script as medium and non-gating, naming the script origin in details', async () => {
    const r = await run('trigger-script-error.html');
    expect(r.warnings).toEqual([]);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({
      checkId: 'console',
      severity: 'medium',
      gating: false,
      target: 'exception:secret cross-origin failure',
      details: { scriptOrigin: other.url },
    });
    expect(r.findings[0]!.message).toBe('Uncaught exception: secret cross-origin failure');
  });

  it('an exception thrown by a script on an origin listed in apiOrigins (the app\'s own CDN) stays high and gating', async () => {
    const r = await run('trigger-script-error.html', { apiOrigins: [other.url] });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'high', gating: true, target: 'exception:secret cross-origin failure' });
    expect(r.findings[0]!.details).not.toHaveProperty('scriptOrigin');
  });

  it('an unlisted CDN origin is still third-party when apiOrigins lists a different host', async () => {
    const r = await run('trigger-script-error.html', { apiOrigins: ['http://127.0.0.1:1'] });
    expect(r.findings[0]).toMatchObject({ severity: 'medium', gating: false, details: { scriptOrigin: other.url } });
  });

  it('an exception whose top frame is the app stays high and gating, even when a third-party script is further down the stack', async () => {
    const r = await run('trigger-callback-through-third-party.html');
    expect(r.warnings).toEqual([]);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'high', gating: true, target: 'exception:app callback boom' });
    expect(r.findings[0]!.details).not.toHaveProperty('scriptOrigin');
  });

  it('one occurrence from the app itself makes a message that a third-party script also threw high and gating again', async () => {
    const r = await run('trigger-same-message-both-origins.html');
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ severity: 'high', gating: true, target: 'exception:dup boom', details: { count: 2 } });
    expect(r.findings[0]!.details).not.toHaveProperty('scriptOrigin');
  });

  it('marks a finding suppressed when a spec pattern matches (regex and substring)', async () => {
    for (const pattern of ['/Cart sync failed/', 'Cart sync']) {
      const r = await run('trigger-console-error.html', { checksConfig: { console: { ignore: [{ pattern }] } } });
      expect(r.findings, pattern).toHaveLength(1);
      expect(r.findings[0], pattern).toMatchObject({ gating: false, suppressedBy: { pattern } });
    }
  });
});
