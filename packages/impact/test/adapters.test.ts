import { describe, expect, it } from 'vitest';
import { astroAdapter, createNextjsAppAdapter, genericAdapter, nextjsAppAdapter, viteAdapter } from '../src/index';

const classify = (p: string) => nextjsAppAdapter.classify(p);

describe('nextjsAppAdapter.classify', () => {
  it('classifies pages and gives their route', () => {
    expect(classify('app/page.tsx')).toEqual({ kind: 'page', route: '/' });
    expect(classify('app/about/page.tsx')).toEqual({ kind: 'page', route: '/about' });
    expect(classify('app/about/page.js')).toEqual({ kind: 'page', route: '/about' });
    expect(classify('app/docs/page.mdx')).toEqual({ kind: 'page', route: '/docs' });
    expect(classify('app/docs/page.md')).toEqual({ kind: 'page', route: '/docs' });
    expect(classify('src/app/guide/page.md')).toEqual({ kind: 'page', route: '/guide' });
  });

  it('does not take a Markdown file that is not named page, or a layout in Markdown, for a route', () => {
    expect(classify('app/docs/README.md')).toBeNull();
    expect(classify('app/docs/layout.md')).toBeNull();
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
      'src/lib/page.tsx',
      'components/pages/Tabs.tsx',
      'pages/styles.css',
    ]) {
      expect(classify(file), file).toBeNull();
    }
  });

  it('classifies a Pages Router file as unroutable, because the adapter cannot map it to a route', () => {
    for (const file of ['pages/index.tsx', 'pages/legacy.js', 'src/pages/about.ts', 'pages/blog/[slug].jsx', 'pages/api/hello.ts', 'pages/_app.tsx', 'pages/docs.mdx', 'pages/notes.md', 'src/pages/guide.md']) {
      expect(classify(file), file).toEqual({ kind: 'unroutable' });
    }
    expect(nextjsAppAdapter.routeOfPage('pages/index.tsx')).toBeNull();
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

describe('astroAdapter', () => {
  const astro = (p: string) => astroAdapter.classify(p);

  it('maps .astro, .md and .mdx files under src/pages to routes', () => {
    expect(astro('src/pages/about.astro')).toEqual({ kind: 'page', route: '/about' });
    expect(astro('src/pages/about.md')).toEqual({ kind: 'page', route: '/about' });
    expect(astro('src/pages/docs/intro.mdx')).toEqual({ kind: 'page', route: '/docs/intro' });
  });

  it('maps index files to their directory', () => {
    expect(astro('src/pages/index.astro')).toEqual({ kind: 'page', route: '/' });
    expect(astro('src/pages/blog/index.md')).toEqual({ kind: 'page', route: '/blog' });
  });

  it('keeps [slug] and [...slug] segments, in a file name or a directory', () => {
    expect(astro('src/pages/blog/[slug].astro')).toEqual({ kind: 'page', route: '/blog/[slug]' });
    expect(astro('src/pages/docs/[...path].md')).toEqual({ kind: 'page', route: '/docs/[...path]' });
    expect(astro('src/pages/[lang]/about.astro')).toEqual({ kind: 'page', route: '/[lang]/about' });
    expect(astro('src/pages/[lang]/index.astro')).toEqual({ kind: 'page', route: '/[lang]' });
  });

  it('does not route a file or folder starting with an underscore', () => {
    expect(astro('src/pages/_draft.md')).toBeNull();
    expect(astro('src/pages/_parts/footer.astro')).toBeNull();
  });

  it('returns null for what is not a page file', () => {
    for (const file of ['src/components/Card.astro', 'src/layouts/Base.astro', 'pages/about.astro', 'src/pages/about.css', 'src/pages/about.ts', 'src/pages/README.txt', 'astro.config.mjs']) {
      expect(astro(file), file).toBeNull();
    }
  });

  it('routeOfPage gives the route of a page file and null for anything else', () => {
    expect(astroAdapter.routeOfPage('src/pages/blog/[slug].md')).toBe('/blog/[slug]');
    expect(astroAdapter.routeOfPage('src/components/Card.astro')).toBeNull();
    expect(astroAdapter.name).toBe('astro');
  });
});

describe('viteAdapter', () => {
  it('classifies index.html and src/main.* as global and nothing else', () => {
    for (const file of ['index.html', 'src/main.tsx', 'src/main.ts', 'src/main.jsx', 'src/main.js']) {
      expect(viteAdapter.classify(file), file).toEqual({ kind: 'global' });
    }
    for (const file of ['src/App.tsx', 'public/index.html', 'src/lib/main.ts', 'src/main/util.ts', 'vite.config.ts']) {
      expect(viteAdapter.classify(file), file).toBeNull();
    }
    expect(viteAdapter.routeOfPage('src/main.tsx')).toBeNull();
    expect(viteAdapter.name).toBe('vite');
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
