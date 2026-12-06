import { describe, expect, it } from 'vitest';
import { DEFAULT_LOGIN_PATHS } from '@smokejumper/spec';
import { classifyLanding } from '../src/landing';

const base = 'http://127.0.0.1:3000';
const withAuth = { hasAuth: true, loginPaths: DEFAULT_LOGIN_PATHS };

describe('classifyLanding', () => {
  it.each([
    ['another host', `${base}/a`, 'http://127.0.0.2:3000/a'],
    ['another port', `${base}/a`, 'http://127.0.0.1:3001/a'],
    ['another scheme', `${base}/a`, 'https://127.0.0.1:3000/a'],
  ])('reports a redirect to %s as offsite, with or without auth', (_name, requested, landed) => {
    expect(classifyLanding(requested, landed, withAuth)).toBe('redirected-offsite');
    expect(classifyLanding(requested, landed, { hasAuth: false, loginPaths: DEFAULT_LOGIN_PATHS })).toBe('redirected-offsite');
  });

  it.each([
    ['/login'],
    ['/signin'],
    ['/sign-in'],
    ['/auth'],
    ['/login/'],
    ['/login?next=%2Fmembers'],
  ])('reports a same-origin redirect to %s as a login redirect when the spec has auth', (path) => {
    expect(classifyLanding(`${base}/members`, `${base}${path}`, withAuth)).toBe('redirected-to-login');
  });

  it('does not report a login redirect when the spec has no auth', () => {
    expect(classifyLanding(`${base}/members`, `${base}/login`, { hasAuth: false, loginPaths: DEFAULT_LOGIN_PATHS })).toBeNull();
  });

  it.each([['/dashboard'], ['/login-help'], ['/authors'], ['/account/login']])(
    'does not report a redirect to %s as a login redirect',
    (path) => {
      expect(classifyLanding(`${base}/members`, `${base}${path}`, withAuth)).toBeNull();
    },
  );

  it('does not report a login page that was requested directly', () => {
    expect(classifyLanding(`${base}/login`, `${base}/login`, withAuth)).toBeNull();
    expect(classifyLanding(`${base}/login?x=1`, `${base}/login`, withAuth)).toBeNull();
  });

  it('uses the configured login paths instead of the defaults, as globs', () => {
    const sso = { hasAuth: true, loginPaths: ['/sso/**'] };
    expect(classifyLanding(`${base}/members`, `${base}/sso/start`, sso)).toBe('redirected-to-login');
    expect(classifyLanding(`${base}/members`, `${base}/login`, sso)).toBeNull();
  });

  it('reports no problem when the page stayed where it was sent', () => {
    expect(classifyLanding(`${base}/a?x=1#top`, `${base}/a?x=1`, withAuth)).toBeNull();
    expect(classifyLanding(`${base}/old`, `${base}/new`, withAuth)).toBeNull();
  });
});
