import { parseSpec, type Spec } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import { prefixBasePath, selectSpecsForRoute, servingRoute, stripBasePath } from '../src/routes';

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

describe('servingRoute precedence is independent of the order of the page routes', () => {
  it.each([
    [['/a/[...x]', '/a/[[...x]]'], '/a/b', '/a/[...x]'],
    [['/a/[[...x]]', '/a/[...x]'], '/a/b', '/a/[...x]'],
    [['/[...rest]', '/[id]'], '/z', '/[id]'],
    [['/[id]', '/[...rest]'], '/z', '/[id]'],
    [['/[id]/edit', '/[id]/[tab]'], '/9/edit', '/[id]/edit'],
    [['/[id]/[tab]', '/[id]/edit'], '/9/edit', '/[id]/edit'],
    [['/(shop)/cart', '/[...all]'], '/cart', '/(shop)/cart'],
    [['/[...all]', '/(shop)/cart'], '/cart', '/(shop)/cart'],
    [['/docs/[[...slug]]', '/docs'], '/docs', '/docs'],
    [['/docs', '/docs/[[...slug]]'], '/docs', '/docs'],
  ])('%j serves %s from %s', (pages, path, expected) => {
    expect(servingRoute(path, pages)).toBe(expected);
  });
});

describe('selectSpecsForRoute under a basePath', () => {
  const pages = ['/', '/about', '/blog/[...slug]', '/products/[id]'];
  const specs = [
    spec('home', '/docs'),
    spec('home-slash', '/docs/'),
    spec('about', '/docs/about'),
    spec('blog-hello', '/docs/blog/hello'),
    spec('product', '/docs/products/[productId]'),
    spec('outside', '/other/about'),
    spec('lookalike', '/docsify'),
  ];
  const ids = (route: string) => selectSpecsForRoute(route, specs, pages, '/docs').sort();

  it('strips the basePath from a spec route before matching a page route', () => {
    expect(ids('/about')).toEqual(['about']);
    expect(ids('/products/[id]')).toEqual(['product']);
    expect(ids('/blog/[...slug]')).toEqual(['blog-hello']);
  });

  it('matches the home page by the bare basePath, with or without a trailing slash', () => {
    expect(ids('/')).toEqual(['home', 'home-slash']);
  });

  it('leaves a spec route outside the basePath alone, so a lookalike prefix is not stripped', () => {
    expect(selectSpecsForRoute('/other/about', specs, ['/other/about'], '/docs')).toEqual(['outside']);
    expect(selectSpecsForRoute('/ify', specs, ['/ify'], '/docs')).toEqual([]);
    expect(selectSpecsForRoute('/docsify', specs, ['/docsify'], '/docs')).toEqual(['lookalike']);
  });

  it('does not match an unprefixed page route to a prefixed spec when no basePath is given (control)', () => {
    expect(selectSpecsForRoute('/about', specs, pages)).toEqual([]);
  });
});

describe('prefixBasePath', () => {
  it.each<[string, string, string, string]>([
    ['a page route under a basePath', '/about', '/docs', '/docs/about'],
    ['the home route, which becomes the bare basePath', '/', '/docs', '/docs'],
    ['a dynamic route', '/products/[id]', '/docs', '/docs/products/[id]'],
    ['no basePath leaves the route alone', '/about', '', '/about'],
    ['no basePath leaves the home route alone', '/', '', '/'],
  ])('%s', (_name, route, basePath, expected) => {
    expect(prefixBasePath(route, basePath)).toBe(expected);
  });

  it('is the inverse of stripBasePath for a route under the basePath', () => {
    for (const route of ['/', '/about', '/a/b']) expect(stripBasePath(prefixBasePath(route, '/docs'), '/docs')).toBe(route);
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
