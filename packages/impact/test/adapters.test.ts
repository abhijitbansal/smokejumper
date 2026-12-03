import { describe, expect, it } from 'vitest';
import { createNextjsAppAdapter, genericAdapter, nextjsAppAdapter } from '../src/index';

const classify = (p: string) => nextjsAppAdapter.classify(p);

describe('nextjsAppAdapter.classify', () => {
  it('classifies pages and gives their route', () => {
    expect(classify('app/page.tsx')).toEqual({ kind: 'page', route: '/' });
    expect(classify('app/about/page.tsx')).toEqual({ kind: 'page', route: '/about' });
    expect(classify('app/about/page.js')).toEqual({ kind: 'page', route: '/about' });
    expect(classify('app/docs/page.mdx')).toEqual({ kind: 'page', route: '/docs' });
  });

  it('drops route groups from the route', () => {
    expect(classify('app/(shop)/products/page.tsx')).toEqual({ kind: 'page', route: '/products' });
    expect(classify('app/(shop)/page.tsx')).toEqual({ kind: 'page', route: '/' });
    expect(classify('app/(a)/(b)/deep/page.tsx')).toEqual({ kind: 'page', route: '/deep' });
  });

  it('keeps [id], [...slug] and [[...slug]] segments', () => {
    expect(classify('app/(shop)/products/[id]/page.tsx')).toEqual({ kind: 'page', route: '/products/[id]' });
    expect(classify('app/blog/[...slug]/page.tsx')).toEqual({ kind: 'page', route: '/blog/[...slug]' });
    expect(classify('app/docs/[[...slug]]/page.tsx')).toEqual({ kind: 'page', route: '/docs/[[...slug]]' });
  });

  it('drops parallel slots and resolves intercepting segments to the intercepted route', () => {
    expect(classify('app/dashboard/@analytics/page.tsx')).toEqual({ kind: 'page', route: '/dashboard' });
    expect(classify('app/@modal/(.)photo/[id]/page.tsx')).toEqual({ kind: 'page', route: '/photo/[id]' });
    expect(classify('app/feed/(..)photo/[id]/page.tsx')).toEqual({ kind: 'page', route: '/photo/[id]' });
    expect(classify('app/a/b/(..)(..)photo/page.tsx')).toEqual({ kind: 'page', route: '/photo' });
    expect(classify('app/a/b/(...)photo/page.tsx')).toEqual({ kind: 'page', route: '/photo' });
  });

  it('classifies nested layouts and their siblings as layouts covering their directory', () => {
    expect(classify('app/(shop)/layout.tsx')).toEqual({ kind: 'layout', coversDir: 'app/(shop)' });
    for (const name of ['layout', 'template', 'loading', 'error', 'not-found', 'default', 'forbidden', 'unauthorized']) {
      expect(classify(`app/blog/${name}.tsx`)).toEqual({ kind: 'layout', coversDir: 'app/blog' });
    }
    expect(classify('app/(shop)/products/[id]/loading.js')).toEqual({ kind: 'layout', coversDir: 'app/(shop)/products/[id]' });
  });

  it('a default file in a parallel slot covers the directory that holds the slot', () => {
    expect(classify('app/dashboard/@stats/default.tsx')).toEqual({ kind: 'layout', coversDir: 'app/dashboard' });
    expect(classify('app/@modal/default.tsx')).toEqual({ kind: 'root-layout' });
  });

  it('classifies root-level layout files as root-layout', () => {
    for (const name of ['layout', 'template', 'loading', 'error', 'not-found', 'default', 'global-error', 'forbidden', 'unauthorized']) {
      expect(classify(`app/${name}.tsx`)).toEqual({ kind: 'root-layout' });
    }
    expect(classify('app/blog/global-error.tsx')).toBeNull(); // only special at the root
  });

  it('classifies route handlers as api', () => {
    expect(classify('app/api/cart/route.ts')).toEqual({ kind: 'api', route: '/api/cart' });
    expect(classify('app/(shop)/api/search/route.js')).toEqual({ kind: 'api', route: '/api/search' });
  });

  it('classifies metadata files, code or static', () => {
    expect(classify('app/(shop)/products/opengraph-image.tsx')).toEqual({ kind: 'metadata', route: '/products' });
    for (const file of [
      'app/icon.svg',
      'app/icon1.png',
      'app/apple-icon.png',
      'app/favicon.ico',
      'app/opengraph-image.jpg',
      'app/opengraph-image.alt.txt',
      'app/twitter-image.ts',
      'app/sitemap.ts',
      'app/sitemap.xml',
      'app/robots.txt',
      'app/robots.ts',
      'app/manifest.webmanifest',
      'app/manifest.json',
      'app/manifest.ts',
    ]) {
      expect(classify(file), file).toEqual({ kind: 'metadata', route: '/' });
    }
  });

  it('classifies middleware, proxy and instrumentation at the project root or in src/ as global', () => {
    for (const file of ['middleware.ts', 'src/middleware.js', 'proxy.ts', 'src/proxy.ts', 'instrumentation.ts', 'src/instrumentation.js', 'instrumentation-client.ts']) {
      expect(classify(file), file).toEqual({ kind: 'global' });
    }
    expect(classify('lib/middleware.ts')).toBeNull();
  });

  it('supports src/app', () => {
    expect(classify('src/app/page.tsx')).toEqual({ kind: 'page', route: '/' });
    expect(classify('src/app/layout.tsx')).toEqual({ kind: 'root-layout' });
    expect(classify('src/app/(shop)/layout.tsx')).toEqual({ kind: 'layout', coversDir: 'src/app/(shop)' });
    expect(classify('src/app/products/[id]/page.tsx')).toEqual({ kind: 'page', route: '/products/[id]' });
  });

  it('returns null for everything else', () => {
    for (const file of [
      'lib/format.ts',
      'components/Header.tsx',
      'app/globals.css',
      'app/(shop)/products/ProductList.tsx',
      'app/page.test.tsx',
      'app/page.css',
      'app/_components/page.tsx',
      'app/blog/_drafts/layout.tsx',
      'pages/index.tsx',
      'src/lib/page.tsx',
    ]) {
      expect(classify(file), file).toBeNull();
    }
  });
});

describe('nextjsAppAdapter.routeOfPage', () => {
  it('gives the route of a page file and null for anything else', () => {
    expect(nextjsAppAdapter.routeOfPage('app/(shop)/cart/page.tsx')).toBe('/cart');
    expect(nextjsAppAdapter.routeOfPage('app/layout.tsx')).toBeNull();
    expect(nextjsAppAdapter.routeOfPage('app/api/cart/route.ts')).toBeNull();
    expect(nextjsAppAdapter.routeOfPage('lib/format.ts')).toBeNull();
  });
});

describe('createNextjsAppAdapter', () => {
  it('only treats the given app directory as the app', () => {
    const src = createNextjsAppAdapter('src/app');
    expect(src.classify('src/app/page.tsx')).toEqual({ kind: 'page', route: '/' });
    expect(src.classify('app/page.tsx')).toBeNull();
    const root = createNextjsAppAdapter('app');
    expect(root.classify('src/app/page.tsx')).toBeNull();
    expect(root.classify('middleware.ts')).toEqual({ kind: 'global' });
    expect(root.name).toBe('nextjs-app');
  });
});

describe('genericAdapter', () => {
  it('classifies nothing', () => {
    expect(genericAdapter.name).toBe('generic');
    expect(genericAdapter.classify('app/page.tsx')).toBeNull();
    expect(genericAdapter.classify('middleware.ts')).toBeNull();
    expect(genericAdapter.routeOfPage('app/page.tsx')).toBeNull();
  });
});
