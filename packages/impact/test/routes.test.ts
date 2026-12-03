import { parseSpec, type Spec } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import { selectSpecsForRoute, servingRoute } from '../src/routes';

function spec(id: string, route: string): Spec {
  const url = route.includes('[') ? `url: ${route.replace(/\[+\.{0,3}([^\]]+)\]+/g, 'x')}\n` : '';
  return parseSpec(`---\nroute: ${route}\n${url}purpose: Test.\nstatus: approved\n---\n`, `/r/specs/${id}.md`, '/r').spec;
}

describe('servingRoute', () => {
  const pages = ['/', '/blog', '/blog/featured', '/blog/[slug]', '/blog/[...rest]', '/[...all]', '/docs/[[...slug]]'];

  it('picks the most specific page route for a path: static, then dynamic, then catch-all, then optional catch-all', () => {
    expect(servingRoute('/blog/featured', pages)).toBe('/blog/featured');
    expect(servingRoute('/blog/hello', pages)).toBe('/blog/[slug]');
    expect(servingRoute('/blog/a/b', pages)).toBe('/blog/[...rest]');
    expect(servingRoute('/shop/x', pages)).toBe('/[...all]');
    expect(servingRoute('/docs', pages)).toBe('/docs/[[...slug]]');
    expect(servingRoute('/', pages)).toBe('/');
  });

  it('returns null when no page route matches', () => {
    expect(servingRoute('/nothing', ['/', '/about'])).toBeNull();
  });
});

describe('selectSpecsForRoute', () => {
  const pages = ['/', '/about', '/blog/featured', '/blog/[...slug]', '/products/[id]'];
  const specs = [
    spec('about', '/about'),
    spec('about-slash', '/about/'),
    spec('blog-slug', '/blog/[...slug]'),
    spec('blog-hello', '/blog/hello'),
    spec('blog-featured', '/blog/featured'),
    spec('product', '/products/[productId]'),
    spec('index', '/'),
  ];
  const ids = (route: string) => selectSpecsForRoute(route, specs, pages).sort();

  it('matches equal routes, ignoring a trailing slash', () => {
    expect(ids('/about')).toEqual(['about', 'about-slash']);
    expect(ids('/')).toEqual(['index']);
  });

  it('matches a spec whose route pattern covers the page route', () => {
    expect(ids('/products/[id]')).toEqual(['product']);
  });

  it('matches a concrete spec route that the page serves, not one a more specific page serves', () => {
    expect(ids('/blog/[...slug]')).toEqual(['blog-hello', 'blog-slug']); // blog-featured is served by its static page
  });

  it('keeps the plain pattern match: a catch-all spec is selected by a page its pattern covers', () => {
    expect(ids('/blog/featured')).toEqual(['blog-featured', 'blog-slug']);
  });
});
