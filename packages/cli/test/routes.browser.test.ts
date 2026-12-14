import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { page, runCli, tempProject } from './helpers';

// `routes --crawl` (D253): the pages the crawl of `plan --all` reaches are crawl routes. A page nothing links to is not
// found, which is why a crawl does not replace the adapter or a route list.

describe('smokejumper routes --crawl', () => {
  let site: TestServer;
  beforeAll(async () => {
    site = await startServer({
      routes: {
        '/': respond.html(page('<a href="/about">About</a>')),
        '/about': respond.html(page('<p>About us</p>')),
        '/hidden': respond.html(page('<p>Nothing links here</p>')),
      },
    });
  });
  afterAll(() => site.close());

  const project = () =>
    tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', framework: 'generic', viewports: [1440] });\n`,
        'smokejumper/specs/specs.yaml': 'about:\n  route: /about\n  purpose: Who runs the shop.\n  status: approved\n',
      },
      { linkCli: true },
    );

  it('adds the linked pages as crawl routes and cannot see an unlinked page', async () => {
    const r = await runCli(['routes', '--crawl', '--json'], { cwd: await project() });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({
      adapterCoverage: 'none',
      routes: [
        { route: '/', sources: ['crawl'], specId: null, dynamic: false },
        { route: '/about', sources: ['crawl', 'spec'], specId: 'about', dynamic: false },
      ],
    });
    expect(JSON.parse(r.stdout).routes).toHaveLength(2);
  });

  it('lists nothing from the crawl without --crawl (control: the same project, no browser)', async () => {
    const r = await runCli(['routes', '--json'], { cwd: await project() });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).routes).toEqual([{ route: '/about', sources: ['spec'], specId: 'about', dynamic: false }]);
  });

  it('exits 2 when the base URL cannot be reached', async () => {
    const r = await runCli(['routes', '--crawl', '--base-url', 'http://127.0.0.1:1'], { cwd: await project() });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('cannot reach');
  });
});

// A crawled path may carry a credential (`;jsessionid=`): `plan --pack` redacts it (D237), so `routes` must too.
describe('smokejumper routes --crawl with a credential in a linked path', () => {
  let site: TestServer;
  beforeAll(async () => {
    site = await startServer({
      routes: {
        '/': respond.html(page('<a href="/cart;jsessionid=SECRET123">Cart</a> <a href="/about">About</a>')),
        '/cart;jsessionid=SECRET123': respond.html(page('<p>Cart</p>')),
        '/about': respond.html(page('<p>About us</p>')),
      },
    });
  });
  afterAll(() => site.close());

  const project = () =>
    tempProject(
      {
        'smokejumper.config.ts': `import { defineConfig } from 'smokejumper';\nexport default defineConfig({ baseURL: '${site.url}', framework: 'generic', viewports: [1440] });\n`,
      },
      { linkCli: true },
    );

  it('redacts the credential in the JSON routes and keeps the plain path (positive control)', async () => {
    const r = await runCli(['routes', '--crawl', '--json'], { cwd: await project() });
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain('SECRET123');
    expect(r.stderr).not.toContain('SECRET123');
    expect(JSON.parse(r.stdout).routes.map((x: { route: string }) => x.route)).toEqual(['/', '/about', '/cart;jsessionid=REDACTED']);
  });

  it('redacts the credential in the table too', async () => {
    const r = await runCli(['routes', '--crawl'], { cwd: await project() });
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain('SECRET123');
    expect(r.stdout).toContain('/cart;jsessionid=REDACTED');
    expect(r.stdout).toContain('/about');
  });
});
