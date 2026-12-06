import { describe, expect, it } from 'vitest';
import { urlAssertionHolds } from '../src/url-match';

const ORIGIN = 'http://localhost:3100';
const holds = (path: string, pattern: string, anchored = false, landedOrigin = ORIGIN): boolean =>
  urlAssertionHolds(`${landedOrigin}${path}`, ORIGIN, pattern, anchored);

describe('urlAssertionHolds', () => {
  // [landed path, pattern, "contains" result, anchored ("goes to") result]
  it.each<[string, string, boolean, boolean]>([
    // a pattern of exactly "/" means the path is "/"
    ['/', '/', true, true],
    ['/?utm=1', '/', true, true],
    ['/#top', '/', true, true],
    ['/orders', '/', false, false],
    ['/cart/', '/', false, false],
    // a pattern ends at a segment: "/cart" is /cart and /cart/..., never /cart-error
    ['/cart', '/cart', true, true],
    ['/cart/', '/cart', true, true],
    ['/cart/42', '/cart', true, true],
    ['/cart?x=1', '/cart', true, true],
    ['/cart-error', '/cart', false, false],
    ['/carts', '/cart', false, false],
    ['/checkout/confirmation/9', '/checkout/confirmation', true, true],
    ['/checkout', '/checkout/confirmation', false, false],
    // "contains" may start anywhere in the path; "goes to" starts at its beginning
    ['/shop/cart', '/cart', true, false],
    ['/account/login', '/login', true, false],
    // a match that starts inside the query string is not a match: a login bounce with ?next= must not pass
    ['/login?next=/cart', '/cart', false, false],
    ['/login?next=/cart', '/login', true, true],
    ['/other?next=/cart/42', '/cart', false, false],
    // the search string is part of what is compared
    ['/search?q=sale', '/search?q=sale', true, true],
    ['/search?q=sale&page=2', '/search?q=sale', true, true],
    ['/search?q=salesman', '/search?q=sale', false, false],
    ['/search?q=sale', '/search', true, true],
    ['/search', '/search?q=sale', false, false],
    // a hash is not compared
    ['/cart#reviews', '/cart', true, true],
    ['/cart#reviews', '/cart#reviews', false, false],
    // a pattern that itself ends with a slash
    ['/cart/42', '/cart/', true, true],
    ['/cart', '/cart/', false, false],
  ])('%s against %s: contains %s, goes to %s', (path, pattern, contains, goesTo) => {
    expect(holds(path, pattern)).toBe(contains);
    expect(holds(path, pattern, true)).toBe(goesTo);
  });

  it.each([false, true])('a page on another origin never matches, even with the same path (anchored %s)', (anchored) => {
    expect(holds('/cart', '/cart', anchored, 'http://evil.example')).toBe(false);
    expect(holds('/', '/', anchored, 'http://localhost:3101')).toBe(false);
    expect(holds('/cart', '/cart', anchored, 'https://localhost:3100')).toBe(false);
  });

  it('an unparseable url does not match instead of throwing', () => {
    expect(urlAssertionHolds('not a url', ORIGIN, '/cart')).toBe(false);
  });
});
