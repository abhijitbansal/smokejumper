import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type RouteHandler, type TestServer } from '../../../test/helpers/static-server';
import { consoleCheck } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

// built from parts, so no committed file holds a secret-shaped string; it starts at character 461 of the message
/** Chromium's own words for a frame that a report-only policy names; `trigger-report-only-words.html` writes them by script. */
const REPORT_ONLY = `violates the following report-only Content Security Policy directive: "frame-src 'none'". The violation has been logged, but no further action has been taken.`;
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
    /** A page with one frame, whose policy `header` allows no frame. */
    const framing = (header: string): RouteHandler => (req, res) => {
      res.setHeader(header, "frame-src 'none'");
      return page('<iframe src="/console/framed.html"></iframe>')(req, res);
    };
    env = await createEnv({
      routes: {
        '/console/clean-cors.html': page(`<script>fetch('${other.url}/data').catch(function () {});</script>`),
        '/console/trigger-long-secret.html': page(`<script>console.error('${'x '.repeat(230)}${LONG_JWT} tail');</script>`),
        '/console/clean-report-only-frame.html': framing('content-security-policy-report-only'),
        '/console/trigger-enforced-frame.html': framing('content-security-policy'),
        '/console/framed.html': page('framed'),
        '/console/trigger-report-only-words.html': page(`<script>console.error(${JSON.stringify(`Framing 'http://a.test/' ${REPORT_ONLY}`)})</script>`),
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

  it('gives the message on a report-only policy as advice, because nothing was blocked', async () => {
    const r = await run('clean-report-only-frame.html');
    expect(r.findings.map((f) => [f.gating, f.message.includes(REPORT_ONLY), f.message.endsWith('(not gating: a report-only policy blocks nothing; it says what an enforced one would block)')])).toEqual([[false, true, true]]);
  });

  it.each([
    ['a policy that blocks the frame', 'trigger-enforced-frame.html'],
    ['a script that writes the same words', 'trigger-report-only-words.html'],
  ])('still fails the run for %s', async (_name, path) => {
    const r = await run(path);
    expect(r.findings.map((f) => f.gating)).toEqual([true]);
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

describe('console check on what comes from frames (D454)', () => {
  const ERROR = 'widget slot failed: no fill';
  const page = (body: string) =>
    respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1>${body}</main></body></html>`);
  const iframe = (src: string) => `<iframe title="embedded" src="${src}"></iframe>`;
  const refusing = (status: number) => (_req: unknown, res: import('node:http').ServerResponse) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'SAMEORIGIN' });
    res.end('<!doctype html><title>no</title><h1>No</h1>');
  };
  let env: Env;
  let other: TestServer;
  /** The other server by another name: another site too, so its frame runs in a process of its own. */
  let elsewhere: string;
  beforeAll(async () => {
    other = await startServer({
      routes: {
        '/frame.html': page(`<script>console.error('${ERROR}');</script>`),
        '/logs.js': respond.text(200, `console.error('${ERROR}');`, 'text/javascript'),
        '/frame-script.html': page('<script src="/logs.js"></script>'),
        '/frame-goes.html': page('<script src="/logs.js"></script><script>parent.postMessage("logged", "*");</script>'),
        '/noisy.js': respond.text(200, `for (let i = 0; i < 250; i++) console.error('${ERROR}');`, 'text/javascript'),
        '/frame-noisy.html': page('<script src="/noisy.js"></script>'),
        '/refused-403': refusing(403),
        '/refused-200': refusing(200),
        '/quiet.html': page('<p>Ad</p>'),
        // an ad tag: a blank frame, a script in it that logs, and the frame is taken out again; the page says so itself
        '/blank-ad.js': respond.text(
          200,
          `var ad = document.body.appendChild(document.createElement('iframe'));
           ad.title = 'ad';
           var tag = ad.contentDocument.createElement('script');
           tag.src = document.currentScript.src.replace('blank-ad.js', 'logs.js');
           tag.onload = function () { ad.remove(); console.error('frame removed'); };
           ad.contentDocument.body.appendChild(tag);`,
          'text/javascript',
        ),
      },
    });
    elsewhere = `http://vendor.localhost:${other.port}`;
    env = await createEnv({
      routes: {
        '/frames/trigger-other-port.html': page(iframe(`${other.url}/frame.html`)),
        '/frames/trigger-other-site.html': page(iframe(`${elsewhere}/frame.html`)),
        '/frames/trigger-other-site-script.html': page(iframe(`${elsewhere}/frame-script.html`)),
        '/frames/trigger-noisy-frame.html': page(iframe(`${elsewhere}/frame-noisy.html`)),
        '/frames/trigger-cdn-script.html':page(`<script src="${other.url}/logs.js"></script>`),
        '/frames/trigger-vendor-script.html': page(`<script src="${elsewhere}/logs.js"></script>`),
        // the page takes the frame out as soon as it has logged, and says so itself
        '/frames/trigger-removed-frame.html': page(
          `<script>addEventListener('message', function () { document.querySelector('iframe').remove(); console.error('frame removed'); });</script>${iframe(`${elsewhere}/frame-goes.html`)}`,
        ),
        '/frames/trigger-srcdoc-ad.html': page(`<iframe title="embedded" srcdoc="<script src='${elsewhere}/logs.js'></script>"></iframe>`),
        // the app's own worker runs a script of another site, on a page with a frame of another site
        '/frames/trigger-worker.html': page(`<script>new Worker('/frames/worker.js');</script>${iframe(`${elsewhere}/quiet.html`)}`),
        '/frames/worker.js': respond.text(200, `importScripts('${elsewhere}/logs.js');`, 'text/javascript'),
        '/frames/trigger-blank-ad.html': page(`<script src="${elsewhere}/blank-ad.js"></script>`),
        '/frames/trigger-own-frame.html': page(iframe('/frames/inner.html')),
        '/frames/inner.html': page(`<script>console.error('${ERROR}');</script>`),
        '/frames/trigger-refused-403.html': page(iframe(`${other.url}/refused-403`)),
        '/frames/trigger-refused-200.html': page(iframe(`${other.url}/refused-200`)),
        '/frames/trigger-refused-both.html': page(iframe(`${other.url}/refused-403`) + iframe(`${other.url}/refused-200`)),
      },
    });
  });
  afterAll(async () => {
    await env.close();
    await other.close();
  });

  const run = (name: string) => env.run({ path: `/frames/${name}.html`, checks: [consoleCheck], otherSite: 'vendor.localhost' });

  it('reports an error that a frame of another origin of the same site writes as advisory, saying why', async () => {
    const r = await run('trigger-other-port');
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => [f.message, f.gating])).toEqual([
      [`console.error: ${ERROR} (not gating: written by an embedded frame of ${other.url}, another site, not by this page)`, false],
    ]);
  });

  it.each([
    ['its own document', 'trigger-other-site'],
    ['a script it loads', 'trigger-other-site-script'],
  ])('leaves out an error that a frame of another site writes by %s', async (_name, name) => {
    const r = await run(name);
    expect(r.warnings).toEqual([]);
    expect(r.findings).toEqual([]);
  });

  it.each([
    ['a script of another origin on the main page', 'trigger-cdn-script'],
    ['a script of another site on the main page', 'trigger-vendor-script'],
    ['a frame of the page\'s own origin', 'trigger-own-frame'],
    ['the app\'s worker, through a script of another site,', 'trigger-worker'],
  ])('gates the same error when %s writes it', async (_name, name) => {
    const r = await run(name);
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => [f.message, f.gating])).toEqual([[`console.error: ${ERROR}`, true]]);
  });

  // whether the frame still answers when it is asked is a race: it is left out, or reported and advisory
  it('does not fail on an error of a frame of another site that is removed at once', async () => {
    const r = await run('trigger-removed-frame');
    expect(r.warnings).toEqual([]);
    // the page's own line says that the frame logged and was removed
    expect(r.findings.filter((f) => f.gating).map((f) => f.message)).toEqual(['console.error: frame removed']);
  });

  it('does not fail on an error of a blank frame that a script of another site makes and takes out', async () => {
    const r = await run('trigger-blank-ad');
    expect(r.warnings).toEqual([]);
    // the page's own line says that the script in the frame ran and the frame was removed
    expect(r.findings.map((f) => [f.message.split(' (')[0], f.gating]).sort()).toEqual([
      ['console.error: frame removed', true],
      [`console.error: ${ERROR}`, false],
    ]);
  });

  it('reports an error that a script of another site writes from a srcdoc frame as advisory, saying why', async () => {
    const r = await run('trigger-srcdoc-ad');
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => [f.message, f.gating])).toEqual([
      [`console.error: ${ERROR} (not gating: written at an address of ${elsewhere}, another site, by an embedded document with no address of its own, as a srcdoc or blank frame)`, false],
    ]);
  });

  it('does not fail on a frame of another site that writes more errors than are asked about', async () => {
    const r = await run('trigger-noisy-frame');
    expect(r.warnings).toEqual([]);
    // the first 200 were the frame's and are left out
    expect(r.findings.map((f) => [f.gating, f.details?.['count']])).toEqual([[false, 50]]);
  });

  it('reports the refusal of a frame that answered 403 as advisory, saying why', async () => {
    const r = await run('trigger-refused-403');
    expect(r.warnings).toEqual([]);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ gating: false });
    expect(r.findings[0]!.message).toContain(`(not gating: ${other.url} answered 403 to this browser`);
  });

  it('gates the refusal of a frame that answered 200: the page embeds what forbids it', async () => {
    const r = await run('trigger-refused-200');
    expect(r.warnings).toEqual([]);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ gating: true });
    expect(r.findings[0]!.message).toContain("Refused to display");
    expect(r.findings[0]!.message).not.toContain('not gating');
  });

  // Chromium names only the origin of a refused frame, so the two refusals read as one text, logged twice: which frame it is
  // about cannot be told, and the one that answered 200 keeps that text gating
  it('still gates a frame that answered 200 next to one of the same site that answered 403', async () => {
    const r = await run('trigger-refused-both');
    expect(r.warnings).toEqual([]);
    expect(r.findings.map((f) => [f.message, f.gating, f.details?.['count'], f.alsoSeen])).toEqual([
      [`console.error: Refused to display '${other.url}/' in a frame because it set 'X-Frame-Options' to 'sameorigin'.`, true, 2, undefined],
    ]);
  });
});

describe('console check on a permission that the browser refused to an embedded third party', () => {
  const page = (body: string) =>
    respond.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title></head><body><main><h1>Page</h1>${body}</main></body></html>`);
  const CAMERA = '<script>navigator.mediaDevices.getUserMedia({ video: true }).catch(function () {});</script>';
  let env: Env;
  let other: TestServer;
  beforeAll(async () => {
    // the widget asks for its cookies and for the camera as it loads, with no gesture of a visitor
    other = await startServer({ routes: { '/widget.html': page(`<script>document.requestStorageAccess().catch(function () {});</script>${CAMERA}`) } });
    env = await createEnv({
      routes: {
        '/storage/clean-widget.html': page(`<iframe title="embedded" src="http://vendor.localhost:${other.port}/widget.html"></iframe>`),
        '/storage/trigger-own-words.html': page(`<script>console.error('requestStorageAccess: Permission denied.');</script>`),
        '/storage/trigger-own-camera.html': (req, res) => {
          res.setHeader('permissions-policy', 'camera=()');
          return page(CAMERA)(req, res);
        },
      },
    });
  });
  afterAll(async () => {
    await env.close();
    await other.close();
  });

  const run = (name: string) => env.run({ path: `/storage/${name}.html`, checks: [consoleCheck], otherSite: 'vendor.localhost' });

  it('says nothing of what the browser prints when it refuses the widget', async () => {
    expect((await run('clean-widget')).findings.map((f) => f.message)).toEqual([]);
  });

  it.each([
    ['the same words written by the app', 'trigger-own-words'],
    ['a camera that the app refuses itself', 'trigger-own-camera'],
  ])('still fails the run for %s', async (_name, name) => {
    expect((await run(name)).findings.map((f) => f.gating)).toEqual([true]);
  });
});
