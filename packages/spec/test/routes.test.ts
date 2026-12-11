import { describe, expect, it } from 'vitest';
import { routeMatches, specFileName } from '../src/index';

describe('routeMatches', () => {
  it('matches dynamic segments', () => {
    expect(routeMatches('/products/[id]', '/products/42')).toBe(true);
    expect(routeMatches('/products/[id]', '/products/42/reviews')).toBe(false);
    expect(routeMatches('/products/[id]', '/products')).toBe(false);
  });
  it('matches catch-all and optional catch-all', () => {
    expect(routeMatches('/docs/[...slug]', '/docs/a/b')).toBe(true);
    expect(routeMatches('/docs/[...slug]', '/docs')).toBe(false);
    expect(routeMatches('/[[...slug]]', '/')).toBe(true);
    expect(routeMatches('/[[...slug]]', '/a/b')).toBe(true);
  });
  it('matches static routes, ignoring query, hash and a trailing slash', () => {
    expect(routeMatches('/cart', '/cart?x=1')).toBe(true);
    expect(routeMatches('/cart', '/cart/')).toBe(true);
    expect(routeMatches('/cart', '/cartx')).toBe(false);
    expect(routeMatches('/', '/')).toBe(true);
    expect(routeMatches('/', '/a')).toBe(false);
  });
  it('ignores route groups', () => {
    expect(routeMatches('/(shop)/cart', '/cart')).toBe(true);
  });
});

describe('specFileName', () => {
  it('derives a stable name', () => {
    expect(specFileName('/', new Set())).toBe('index.md');
    expect(specFileName('/products/[id]', new Set())).toBe('products-id.md');
    expect(specFileName('/docs/[...slug]', new Set())).toBe('docs-slug.md');
    expect(specFileName('/checkout/confirmation', new Set())).toBe('checkout-confirmation.md');
  });
  it('numbers collisions', () => {
    expect(specFileName('/products/[id]', new Set(['products-id.md']))).toBe('products-id-2.md');
    expect(specFileName('/products/[id]', new Set(['products-id.md', 'products-id-2.md']))).toBe(
      'products-id-3.md',
    );
  });
});
