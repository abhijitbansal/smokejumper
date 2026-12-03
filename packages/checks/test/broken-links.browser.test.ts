import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond } from '../../../test/helpers/static-server';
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
