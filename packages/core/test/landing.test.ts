import { describe, expect, it } from 'vitest';
import { DEFAULT_LOGIN_PATHS } from '@smokejumper/spec';
import { classifyLanding } from '../src/landing';

const base = 'http://127.0.0.1:3000';
const defaults = { loginPaths: DEFAULT_LOGIN_PATHS };

describe('classifyLanding', () => {
  it.each([
    ['another host', `${base}/a`, 'http://127.0.0.2:3000/a'],
    ['another port', `${base}/a`, 'http://127.0.0.1:3001/a'],
    ['another scheme', `${base}/a`, 'https://127.0.0.1:3000/a'],
  ])('reports a redirect to %s as offsite', (_name, requested, landed) => {
    expect(classifyLanding(requested, landed, defaults)).toBe('redirected-offsite');
  });

  it.each([
    ['/login'],
    ['/signin'],
    ['/sign-in'],
    ['/auth'],
    ['/login/'],
    ['/login?next=%2Fmembers'],
  ])('reports a same-origin redirect to %s as a login redirect, whether or not the spec has auth (D141)', (path) => {
    expect(classifyLanding(`${base}/members`, `${base}${path}`, defaults)).toBe('redirected-to-login');
  });

  it.each([['/dashboard'], ['/login-help'], ['/authors'], ['/account/login']])(
    'does not report a redirect to %s as a login redirect',
    (path) => {
      expect(classifyLanding(`${base}/members`, `${base}${path}`, defaults)).toBeNull();
    },
  );

  it('does not report a login page that was requested directly', () => {
    expect(classifyLanding(`${base}/login`, `${base}/login`, defaults)).toBeNull();
    expect(classifyLanding(`${base}/login?x=1`, `${base}/login`, defaults)).toBeNull();
  });

  it('uses the configured login paths instead of the defaults, as globs', () => {
    const sso = { loginPaths: ['/sso/**'] };
    expect(classifyLanding(`${base}/members`, `${base}/sso/start`, sso)).toBe('redirected-to-login');
    expect(classifyLanding(`${base}/members`, `${base}/login`, sso)).toBeNull();
  });

  it('reports no problem when the page stayed where it was sent', () => {
    expect(classifyLanding(`${base}/a?x=1#top`, `${base}/a?x=1`, defaults)).toBeNull();
    expect(classifyLanding(`${base}/old`, `${base}/new`, defaults)).toBeNull();
  });
});
