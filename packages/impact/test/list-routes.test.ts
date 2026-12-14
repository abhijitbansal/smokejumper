import { parseSpec, type Spec } from '@smokejumper/spec';
import { afterAll, describe, expect, it } from 'vitest';
import { listRoutes } from '../src/index';
import { makeTempDir, removeTempDirs, writeFiles } from './helpers';

const X = 'export default function Page() {\n  return null;\n}\n';

const NEXT: Record<string, string> = {
  'app/layout.tsx': X,
  'app/page.tsx': X,
  'app/about/page.tsx': X,
  'app/(shop)/cart/page.tsx': X,
  'app/products/[id]/page.tsx': X,
  'app/api/ping/route.ts': 'export function GET() {\n  return new Response("ok");\n}\n',
  'app/_private/page.tsx': X,
};

function spec(id: string, route: string, url?: string): Spec {
  const urlLine = url === undefined ? '' : `url: ${url}\n`;
  return parseSpec(`---\nroute: ${route}\n${urlLine}purpose: Test.\nstatus: approved\n---\n`, `/r/specs/${id}.md`, '/r').spec;
}

function project(files: Record<string, string>): string {
  const root = makeTempDir('sj-list-routes-');
  writeFiles(root, files);
  return root;
}

afterAll(() => removeTempDirs());

describe('listRoutes', () => {
  it('lists the App Router pages with the spec that covers each', () => {
    const projectRoot = project(NEXT);
    const specs = [spec('about', '/about'), spec('product', '/products/[id]', '/products/1'), spec('legacy', '/legacy')];

    expect(listRoutes({ projectRoot, framework: 'nextjs-app', specs })).toEqual({
      framework: 'nextjs-app',
      adapterCoverage: 'full',
      warnings: [],
      routes: [
        { route: '/', sources: ['adapter'], specId: null, dynamic: false },
        { route: '/about', sources: ['adapter', 'spec'], specId: 'about', dynamic: false },
        { route: '/cart', sources: ['adapter'], specId: null, dynamic: false },
        { route: '/legacy', sources: ['spec'], specId: 'legacy', dynamic: false },
        { route: '/products/[id]', sources: ['adapter', 'spec'], specId: 'product', dynamic: true },
      ],
    });
  });

  it('attaches a spec with a concrete route to the dynamic page that serves it', () => {
    const projectRoot = project(NEXT);

    const { routes } = listRoutes({ projectRoot, framework: 'nextjs-app', specs: [spec('seven', '/products/7')] });

    expect(routes.find((r) => r.route === '/products/[id]')).toEqual({
      route: '/products/[id]',
      sources: ['adapter', 'spec'],
      specId: 'seven',
      dynamic: true,
    });
    expect(routes.map((r) => r.route)).not.toContain('/products/7');
  });

  it('joins a crawled path to the page route that serves it and adds a row for one no page serves', () => {
    const projectRoot = project(NEXT);

    const { routes } = listRoutes({ projectRoot, framework: 'nextjs-app', specs: [], crawled: ['/products/1', '/promo', '/about'] });

    expect(routes).toEqual([
      { route: '/', sources: ['adapter'], specId: null, dynamic: false },
      { route: '/about', sources: ['adapter', 'crawl'], specId: null, dynamic: false },
      { route: '/cart', sources: ['adapter'], specId: null, dynamic: false },
      { route: '/products/[id]', sources: ['adapter', 'crawl'], specId: null, dynamic: true },
      { route: '/promo', sources: ['crawl'], specId: null, dynamic: false },
    ]);
  });

  it('lists the sources of a row in the order adapter, crawl, spec', () => {
    const projectRoot = project(NEXT);

    const { routes } = listRoutes({ projectRoot, framework: 'nextjs-app', specs: [spec('about', '/about')], crawled: ['/about'] });

    expect(routes.find((r) => r.route === '/about')?.sources).toEqual(['adapter', 'crawl', 'spec']);
  });

  it('prefixes a Next.js basePath', () => {
    const projectRoot = project({ ...NEXT, 'next.config.mjs': "export default { basePath: '/docs' };\n" });

    const { adapterCoverage, routes, warnings } = listRoutes({
      projectRoot,
      framework: 'nextjs-app',
      specs: [spec('about', '/docs/about')],
      crawled: ['/docs/products/3', '/about'],
    });

    expect(adapterCoverage).toBe('full');
    expect(warnings).toEqual([]);
    expect(routes).toEqual([
      { route: '/about', sources: ['crawl'], specId: null, dynamic: false },
      { route: '/docs', sources: ['adapter'], specId: null, dynamic: false },
      { route: '/docs/about', sources: ['adapter', 'spec'], specId: 'about', dynamic: false },
      { route: '/docs/cart', sources: ['adapter'], specId: null, dynamic: false },
      { route: '/docs/products/[id]', sources: ['adapter', 'crawl'], specId: null, dynamic: true },
    ]);
  });

  it('lists the routes without the prefix and says so when the basePath cannot be read', () => {
    const projectRoot = project({ ...NEXT, 'next.config.mjs': 'export default { basePath: process.env.BASE_PATH };\n' });

    const r = listRoutes({ projectRoot, framework: 'nextjs-app', specs: [] });

    expect(r.adapterCoverage).toBe('partial');
    expect(r.warnings).toEqual(['next.config.mjs: basePath cannot be read as a string literal, so routes are listed without it']);
    expect(r.routes.map((x) => x.route)).toEqual(['/', '/about', '/cart', '/products/[id]']);
  });

  it('reports partial coverage and a warning when Pages Router files sit next to the App Router', () => {
    const projectRoot = project({ ...NEXT, 'pages/old.tsx': X });

    const r = listRoutes({ projectRoot, framework: 'nextjs-app', specs: [] });

    expect(r.adapterCoverage).toBe('partial');
    expect(r.warnings).toEqual(['Pages Router files are not listed (1): read their routes from source']);
    expect(r.routes.map((x) => x.route)).toEqual(['/', '/about', '/cart', '/products/[id]']);
  });

  it('lists Astro pages', () => {
    const projectRoot = project({
      'src/pages/index.astro': '---\n---\n<h1>Home</h1>\n',
      'src/pages/blog/[slug].astro': '---\n---\n<h1>Post</h1>\n',
      'src/pages/_draft.astro': '---\n---\n<h1>Draft</h1>\n',
    });

    const r = listRoutes({ projectRoot, framework: 'astro', specs: [] });

    expect(r).toEqual({
      framework: 'astro',
      adapterCoverage: 'full',
      warnings: [],
      routes: [
        { route: '/', sources: ['adapter'], specId: null, dynamic: false },
        { route: '/blog/[slug]', sources: ['adapter'], specId: null, dynamic: true },
      ],
    });
  });

  it.each([['vite'], ['generic']])('reports coverage none for %s and lists only spec and crawl routes', (framework) => {
    const projectRoot = project({ 'src/main.ts': 'export {};\n' });

    const r = listRoutes({ projectRoot, framework, specs: [spec('about', '/about')], crawled: ['/'] });

    expect([r.adapterCoverage, r.routes.map((x) => [x.route, x.sources])]).toEqual([
      'none',
      [
        ['/', ['crawl']],
        ['/about', ['spec']],
      ],
    ]);
  });

  it('joins a spec with a route pattern to a crawl-only row it matches', () => {
    const projectRoot = project({ 'src/main.ts': 'export {};\n' });

    const { routes } = listRoutes({
      projectRoot,
      framework: 'vite',
      specs: [spec('product', '/products/[id]', '/products/1')],
      crawled: ['/products/1'],
    });

    expect(routes).toEqual([{ route: '/products/1', sources: ['crawl', 'spec'], specId: 'product', dynamic: false }]);
  });

  it('keeps the first spec in id order as the row spec and ignores a trailing slash', () => {
    const projectRoot = project(NEXT);

    const { routes } = listRoutes({ projectRoot, framework: 'nextjs-app', specs: [spec('b-about', '/about/'), spec('a-about', '/about')] });

    expect(routes.find((r) => r.route === '/about')).toEqual({ route: '/about', sources: ['adapter', 'spec'], specId: 'a-about', dynamic: false });
    expect(routes).toHaveLength(4);
  });

  it('returns no route for an empty project with no spec', () => {
    const projectRoot = project({});

    expect(listRoutes({ projectRoot, framework: 'nextjs-app', specs: [] }).routes).toEqual([]);
  });

  it('throws for an unknown framework, naming the accepted ones', () => {
    const projectRoot = project(NEXT);

    expect(() => listRoutes({ projectRoot, framework: 'nextjs', specs: [] })).toThrow('unknown framework "nextjs"; accepted:');
  });
});
