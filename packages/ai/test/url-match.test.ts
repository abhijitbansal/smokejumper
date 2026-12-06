import { describe, expect, it } from 'vitest';
import { urlAssertionHolds } from '../src/url-match';

const ORIGIN = 'http://localhost:3100';
const holds = (path: string, pattern: string, landedOrigin = ORIGIN): boolean => urlAssertionHolds(`${landedOrigin}${path}`, ORIGIN, pattern);

describe('urlAssertionHolds', () => {
  it.each<[string, string, boolean]>([
    // a pattern of exactly "/" means the path is "/"
    ['/', '/', true],
    ['/?utm=1', '/', true],
    ['/#top', '/', true],
    ['/orders', '/', false],
    ['/cart/', '/', false],
    // a pattern ends at a segment: "/cart" is /cart and /cart/..., never /cart-error
    ['/cart', '/cart', true],
    ['/cart/', '/cart', true],
    ['/cart/42', '/cart', true],
    ['/cart?x=1', '/cart', true],
    ['/cart-error', '/cart', false],
    ['/carts', '/cart', false],
    ['/shop/cart', '/cart', true], // contains, as "URL contains" says
    ['/checkout/confirmation/9', '/checkout/confirmation', true],
    ['/checkout', '/checkout/confirmation', false],
    // the search string is part of what is compared
    ['/search?q=sale', '/search?q=sale', true],
    ['/search?q=sale&page=2', '/search?q=sale', true],
    ['/search?q=salesman', '/search?q=sale', false],
    ['/search?q=sale', '/search', true],
    ['/search', '/search?q=sale', false],
    ['/other?next=/cart', '/cart', true], // a pattern in the query is a match too, as "contains" says
    // a hash is not compared
    ['/cart#reviews', '/cart', true],
    ['/cart#reviews', '/cart#reviews', false],
    // a pattern that itself ends with a slash
    ['/cart/42', '/cart/', true],
    ['/cart', '/cart/', false],
  ])('%s against %s is %s', (path, pattern, expected) => {
    expect(holds(path, pattern)).toBe(expected);
  });

  it('a page on another origin never matches, even with the same path', () => {
    expect(holds('/cart', '/cart', 'http://evil.example')).toBe(false);
    expect(holds('/', '/', 'http://localhost:3101')).toBe(false);
    expect(holds('/cart', '/cart', 'https://localhost:3100')).toBe(false);
  });

  it('an unparseable url does not match instead of throwing', () => {
    expect(urlAssertionHolds('not a url', ORIGIN, '/cart')).toBe(false);
  });
});
