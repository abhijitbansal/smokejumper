import { resolveConfig, type ResolvedConfig } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import { reachableTarget } from '../src/commands/shared';

/** The one URL the reachability check asks for: never a page the run was told to leave out, while there is another one (D412). */
const config = (more: Record<string, unknown> = {}): ResolvedConfig => resolveConfig({ baseURL: 'http://app.test', ...more }, '/project', null);
const BASE = 'http://app.test';

describe('reachableTarget', () => {
  it('asks the URL as it is when nothing leaves it out', () => {
    expect(reachableTarget(`${BASE}/`, config(), ['/admin/**'], [`${BASE}/about`])).toBe(`${BASE}/`);
  });

  it('asks the root when the URL is left out and the root is not', () => {
    expect(reachableTarget(`${BASE}/admin`, config(), ['/admin'], [`${BASE}/about`])).toBe(`${BASE}/`);
  });

  it('asks a page of the run when the root is left out too', () => {
    expect(reachableTarget(`${BASE}/`, config(), ['/', '/admin'], [`${BASE}/admin`, `${BASE}/about`])).toBe(`${BASE}/about`);
  });

  it('asks no page of another origin in place of the site', () => {
    expect(reachableTarget(`${BASE}/`, config(), ['/'], ['http://other.test/about', `${BASE}/about`])).toBe(`${BASE}/about`);
  });

  it('asks the root when the run has no page that may be asked', () => {
    expect(reachableTarget(`${BASE}/`, config(), ['/', '/admin'], [`${BASE}/admin`])).toBe(`${BASE}/`);
  });

  // D455: a user or password in the address is access, and the request would carry it
  it.each([
    ['a password', 'ann:pw@', '/logout'],
    ['a user', 'ann@', '/logout'],
    ['a password', 'ann:pw@', '/admin'],
  ])('asks the root in place of an address that holds %s and is not to be asked: %s%s', (_name, info, path) => {
    const excluding = config({ crawl: { exclude: ['/admin'] } });
    expect(reachableTarget(`http://${info}app.test${path}`, excluding)).toBe(`${BASE}/`);
  });

  it('asks an ordinary address with its password as it is', () => {
    expect(reachableTarget('http://ann:pw@app.test/about', config())).toBe('http://ann:pw@app.test/about');
  });

  it('asks no logout page of the run in place of the root when it sends headers', () => {
    const withAccess = config({ http: { headers: { 'x-bypass': 'v' } } });
    expect(reachableTarget(`${BASE}/`, withAccess, ['/'], [`${BASE}/logout`, `${BASE}/about`])).toBe(`${BASE}/about`);
  });
});
