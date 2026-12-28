import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer } from '../../../test/helpers/static-server';
import { brokenLinks } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

describe('broken-links check', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({
      routes: {
        '/ok': respond.html('<!doctype html><html lang="en"><title>ok</title><main><h1>ok</h1></main></html>'),
        '/server-error': respond.status(500),
        '/basic-auth': respond.status(401),
        '/digest-auth': respond.status(401),
        '/logout': respond.status(404),
        '/bye': respond.redirect('/logout'),
        '/only-here': respond.html('<!doctype html><html lang="en"><title>ok</title><main><h1>ok</h1></main></html>'),
        '/account/sign-out': respond.status(404),
      },
    });
  });
  afterAll(() => env.close());

  const run = (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) =>
    env.run({ path: `/broken-links/${path}`, checks: [brokenLinks], ...extra });

  it('flags 404 and 500 links once per path, with the first anchor as selector', async () => {
    const r = await run('trigger-broken-links.html');
    expect(r.findings.map((f) => f.target).sort()).toEqual(['link:/blog/missing-post', 'link:/server-error']);
    const missing = r.findings.find((f) => f.target === 'link:/blog/missing-post')!;
    expect(missing).toMatchObject({ checkId: 'broken-links', severity: 'medium', gating: true });
    expect(missing.selector).toContain('first');
    expect(missing.message).toContain('404');
    expect(r.findings.find((f) => f.target === 'link:/server-error')!.message).toContain('500');
  });

  it('does not report a link that answers 401: the page exists and asks for credentials (found crawling the-internet.herokuapp.com)', async () => {
    const r = await run('clean-auth-links.html');
    expect(r.findings).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect((await run('trigger-broken-links.html')).findings).toHaveLength(2); // positive control: 404 and 500 still report
  });

  it('skips mailto, tel, hash, external and logout links without requesting them', async () => {
    env.server.requests.length = 0;
    const r = await run('clean-links.html');
    expect(summarize(r)).toEqual([]);
    const hit = env.server.requests.map((q) => q.url);
    expect(hit).not.toContain('/logout');
    expect(hit).not.toContain('/account/sign-out');
  });

  it('reads a link that answers 429 as not checked and never gates on it, while a dead link of the same page still gates', async () => {
    const site = await startServer({
      routes: {
        '/limited-page': respond.html('<!doctype html><html lang="en"><title>t</title><main><h1>t</h1><a href="/limited">a</a> <a href="/gone">b</a></main></html>'),
        '/limited': respond.status(429),
        '/gone': respond.status(404),
      },
    });
    try {
      const r = await env.run({ path: '/limited-page', checks: [brokenLinks], server: site });
      expect(r.warnings).toEqual([]);
      expect(r.findings.map((f) => [f.target, f.severity, f.gating, f.message]).sort()).toEqual([
        ['link:/gone', 'medium', true, 'Link to /gone returns 404'],
        ['link:/limited', 'low', false, 'Link to /limited not checked: it answered 429 (too many requests), which says nothing of the page behind it'],
      ]);
    } finally {
      await site.close();
    }
  });

  // D153 (1): the probe never requests another origin. A link on this site that redirects to a dead page elsewhere
  // therefore reports its 3xx, and no finding: the check cannot tell that the target is dead.
  it('does not report a same-origin link that redirects to a dead page on another origin, and never requests that origin', async () => {
    const elsewhere = await startServer({ routes: { '/dead': respond.status(404) } });
    const page = (link: string) =>
      respond.html(`<!doctype html><html lang="en"><title>t</title><main><h1>t</h1><a href="${link}">link</a></main></html>`);
    const site = await startServer({
      routes: { '/out-page': page('/out'), '/missing-page': page('/missing'), '/out': respond.redirect(`${elsewhere.url}/dead`), '/missing': respond.status(404) },
    });
    try {
      const out = await env.run({ path: '/out-page', checks: [brokenLinks], server: site });
      expect(out.findings).toEqual([]);
      expect(site.requests.map((q) => q.url)).toContain('/out'); // the link was probed (positive control)
      expect(elsewhere.requests).toEqual([]);
      // positive control: a same-origin link that is dead on this origin is still a finding
      const control = await env.run({ path: '/missing-page', checks: [brokenLinks], server: site });
      expect(control.findings.map((f) => f.target)).toEqual(['link:/missing']);
    } finally {
      await site.close();
      await elsewhere.close();
    }
  });

  describe('a pass that carries credentials (signed-in safety)', () => {
    const requested = () => env.server.requests.map((q) => q.url);

    it('does not probe or report a destructive link when the pass guards, and reports it when it does not (positive control)', async () => {
      env.server.requests.length = 0;
      const guarded = await run('clean-destructive-link.html', { guardDestructive: true });
      expect(guarded.warnings).toEqual([]);
      expect(guarded.findings).toEqual([]);
      expect(requested()).toContain('/only-here'); // positive control: the other link was probed (no other test uses this path)
      expect(requested()).not.toContain('/account/delete');
      expect(requested()).not.toContain('/users/sign_out');
      expect(guarded.page.skippedPaths).toEqual(['/account/delete', '/users/sign_out']);

      const open = await run('clean-destructive-link.html');
      expect(open.findings.map((f) => f.target).sort()).toEqual(['link:/account/delete', 'link:/users/sign_out']);
      expect(open.page.skippedPaths).toBeUndefined();
    });

    it('still reports a broken link on a pass that guards', async () => {
      const r = await run('trigger-broken-links.html', { guardDestructive: true });
      expect(r.findings.map((f) => f.target).sort()).toEqual(['link:/blog/missing-post', 'link:/server-error']);
      expect(r.page.skippedPaths).toBeUndefined();
    });

    it('reports no finding for a link whose redirect leads to a destructive path, and never requests that path', async () => {
      env.server.requests.length = 0;
      const guarded = await run('clean-redirect-to-destructive.html', { guardDestructive: true });
      expect(guarded.warnings).toEqual([]);
      expect(guarded.findings).toEqual([]);
      expect(requested()).toContain('/bye'); // the link itself was probed
      expect(requested()).not.toContain('/logout');
      expect(guarded.page.skippedPaths).toEqual(['/logout']);

      const open = await run('clean-redirect-to-destructive.html');
      expect(open.findings.map((f) => f.target)).toEqual(['link:/bye']); // the same page without the guard: the hop is followed and 404s
    });
  });

  it('honours extra excludes', async () => {
    const r = await run('trigger-broken-links.html', { excludes: ['/server-error', '**/blog/**'] });
    expect(summarize(r)).toEqual([]);
  });

  it('marks a finding suppressed when an ignore glob matches', async () => {
    const r = await run('trigger-broken-links.html', {
      checksConfig: { 'broken-links': { ignore: [{ pattern: '/blog/missing*', reason: 'known' }] } },
    });
    const missing = r.findings.find((f) => f.target === 'link:/blog/missing-post')!;
    expect(missing).toMatchObject({ gating: false, suppressedBy: { pattern: '/blog/missing*' } });
    expect(r.findings.find((f) => f.target === 'link:/server-error')).toMatchObject({ gating: true });
  });
});
