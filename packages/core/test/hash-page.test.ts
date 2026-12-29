import { describe, expect, it } from 'vitest';
import { addressKey, addressPaths, documentUrl, hashQueryUrl, isHashPage, isHashRoute, keepHashPage, pageUrl, placeOf, routeOfUrl, specClaimsRoute } from '../src/hash-page';
import { pageKey } from '../src/page-key';

const at = (path: string): URL => new URL(path, 'http://127.0.0.1:3000');

describe('isHashPage', () => {
  it.each([['/#/a'], ['/#!/a'], ['/#/?tab=2'], ['/docs#/intro'], ['/x?q=1#/a?b=2']])('is true for %s', (path) => {
    expect(isHashPage(at(path))).toBe(true);
  });

  it.each([['/a'], ['/a#section'], ['/a#'], ['/a#!'], ['/a#!top'], ['/a#a/b'], ['/a?x=#1']])('is false for %s', (path) => {
    expect(isHashPage(at(path))).toBe(false);
  });

  // nothing behind the slash is the home of a hash router, and `href="#/"` is a placeholder on many sites: the document itself
  it.each([['/#/'], ['/#!/'], ['/a#/'], ['/#//']])('is false for %s, which names the document', (path) => {
    expect(isHashPage(at(path))).toBe(false);
  });
});

describe('addressKey', () => {
  it.each([
    ['/cart', '/cart/', true],
    ['/#/cart', '/#/cart/', true],
    ['/#/cart/?step=1', '/#/cart?step=1', true],
    ['/', '/#/', true],
    ['/item?id=1', '/item?id=2', false],
    ['/#/cart', '/#/done', false],
  ])('%s and %s are one page: %s', (a, b, same) => {
    expect(addressKey(`http://localhost${a}`) === addressKey(`http://localhost${b}`)).toBe(same);
  });
});

describe('placeOf', () => {
  it.each([
    ['/#/a/', '/#/a'],
    ['/#!/a//', '/#!/a'],
    ['/#/a/?tab=2', '/#/a?tab=2'],
    ['/dir/', '/dir/'],
  ])('compares %s as %s', (path, place) => {
    expect(placeOf(at(path).href)).toBe(at(place).href);
  });
});

describe('pageUrl', () => {
  it('keeps the hash of a hash page, its query included', () => {
    expect(pageUrl('http://127.0.0.1:3000/#/product/1?ref=a')).toBe('http://127.0.0.1:3000/#/product/1?ref=a');
  });

  it('drops any other hash, as before', () => {
    expect(pageUrl('/a#section', 'http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000/a');
  });

  it('keeps a trailing slash', () => {
    expect(pageUrl('http://127.0.0.1:3000/dir/')).toBe('http://127.0.0.1:3000/dir/');
  });
});

describe('documentUrl', () => {
  it('is the address without any hash, the one an HTTP probe asks', () => {
    expect(documentUrl('http://127.0.0.1:3000/app?x=1#/a?b=2')).toBe('http://127.0.0.1:3000/app?x=1');
  });
});

describe('routeOfUrl', () => {
  it.each([
    ['/#/product/1', '/#/product/1'],
    ['/#/product/1?ref=home', '/#/product/1'],
    ['/#!/about', '/#!/about'],
    ['/app/?x=1#/a', '/app/#/a'],
    ['/a?x=1#section', '/a'],
    ['/a/', '/a/'],
  ])('of %s is %s', (path, route) => {
    expect(routeOfUrl(at(path))).toBe(route);
  });
});

describe('addressPaths', () => {
  it('is the pathname alone for a page without a hash page', () => {
    expect(addressPaths(at('/a/b#top'))).toEqual(['/a/b']);
  });

  it('adds the path of the hash and the whole route for a hash page, so that each list is asked about all of them', () => {
    expect(addressPaths(at('/app#!/admin/users?page=2'))).toEqual(['/app', '/admin/users', '/app#!/admin/users']);
  });

  it.each([
    ['/#/account%2Flogout', '/account/logout'],
    ['/#/%2Flogout', '//logout'],
    ['/#/a/../logout', '/logout'],
    ['/#/x/%2e%2e/admin/users', '/admin/users'],
    ['/#/x%2F..%2Fadmin', '/admin'],
  ])('reads the path behind the hash of %s as a client router may, also as %s', (path, read) => {
    expect(addressPaths(at(path))).toContain(read);
  });

  it('keeps a pathname as it is written, encoded slash and all', () => {
    expect(addressPaths(at('/account%2Flogout'))).toEqual(['/account%2Flogout']);
  });

  it('keeps a part of the path behind a hash that cannot be decoded', () => {
    expect(addressPaths(at('/#/a%zz%2Flogout'))).toContain('/a%zz%2Flogout');
  });

  // such an address has no origin to resolve the path behind its hash against
  it.each(['about:blank#/a/../logout', 'data:text/html,x#/a/../logout', 'file:///x#/a/../logout'])('reads %s too', (address) => {
    expect(addressPaths(new URL(address))).toContain('/logout');
  });
});

describe('hashQueryUrl', () => {
  it('carries the query of the hash, for the rules that read a query', () => {
    expect(hashQueryUrl(at('/#/cart?action=delete'))?.search).toBe('?action=delete');
  });

  it('reads the query behind the hash of an address with no origin', () => {
    expect(hashQueryUrl(new URL('about:blank#/cart?action=delete'))?.search).toBe('?action=delete');
  });

  it.each([['/#/cart'], ['/cart?action=delete'], ['/cart#top?action=delete']])('is undefined for %s', (path) => {
    expect(hashQueryUrl(at(path))).toBeUndefined();
  });
});

describe('keepHashPage', () => {
  it('carries the hash page of the asked address to where the document was sent, as a browser does', () => {
    expect(keepHashPage('http://127.0.0.1:3000/app/', 'http://127.0.0.1:3000/go#/a?x=1')).toBe('http://127.0.0.1:3000/app/#/a?x=1');
  });

  it('keeps the hash page that the redirect itself named', () => {
    expect(keepHashPage('http://127.0.0.1:3000/app#/b', 'http://127.0.0.1:3000/go#/a')).toBe('http://127.0.0.1:3000/app#/b');
  });

  it('adds nothing when the asked address had no hash page', () => {
    expect(keepHashPage('http://127.0.0.1:3000/app#top', 'http://127.0.0.1:3000/go')).toBe('http://127.0.0.1:3000/app');
  });
});

describe('isHashRoute', () => {
  it.each([['/#/a'], ['/app#!/a']])('is true for the route %s', (route) => {
    expect(isHashRoute(route)).toBe(true);
  });

  it.each([['/'], ['/a'], ['/products/[id]']])('is false for the route %s', (route) => {
    expect(isHashRoute(route)).toBe(false);
  });
});

describe('specClaimsRoute', () => {
  it.each([
    ['/about', '/about', true],
    ['/p/[id]', '/p/7', true],
    ['/#/a', '/#/a', true],
    ['/', '/#/a', false],
    ['/#/a', '/', false],
    ['/#/a', '/#/b', false],
    ['/#/a', '/#/a/', true],
    ['/#/a/', '/#/a', true],
    ['/#/', '/', true],
    ['/app#!/', '/app', true],
  ])('says whether a spec of %s claims the route %s', (spec, route, claims) => {
    expect(specClaimsRoute(spec, route)).toBe(claims);
  });
});

describe('the key of the files of a hash page', () => {
  const key = (path: string, route: string) => pageKey(route, at(path).href, 375);

  it('names the hash path and is not the key of the document', () => {
    expect(key('/#/product/1', '/#/product/1')).toMatch(/^product-1-h[0-9a-f]{6}@375$/);
  });

  it('differs for two addresses of one route that differ only inside the hash', () => {
    expect(key('/#/product/1?v=1', '/#/product/1')).not.toBe(key('/#/product/1?v=2', '/#/product/1'));
  });

  it('is not the key of the document path of the same words', () => {
    expect(key('/#/about', '/#/about')).not.toBe(key('/about', '/about'));
  });

  it('stays as it was for a page without a hash page', () => {
    expect(key('/about#team', '/about')).toBe('about@375');
  });
});
