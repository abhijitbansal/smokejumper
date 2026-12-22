import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { writeFiles } from './git-repo';
import { configYaml } from './helpers';

// `smokejumper routes` (D253): lists the routes the CLI can find and the spec that covers each. Everything here runs
// without --crawl, so no browser starts: the config points at a closed port and the command never asks it for a page.

const config = (framework: string) => configYaml({ baseURL: 'http://127.0.0.1:1', framework: framework });
const ABOUT_SPEC = 'about:\n  route: /about\n  purpose: Who runs the shop.\n  status: approved\n';

const NEXT_APP: Record<string, string> = {
  'smokejumper.config.yaml': config('nextjs-app'),
  'app/layout.tsx': 'export default function RootLayout({ children }: { children: unknown }) {\n  return children;\n}\n',
  'app/page.tsx': 'export default function Home() {\n  return null;\n}\n',
  'app/about/page.tsx': 'export default function About() {\n  return null;\n}\n',
  'app/products/[id]/page.tsx': 'export default function Product() {\n  return null;\n}\n',
  'smokejumper/specs/specs.yaml': ABOUT_SPEC,
};

async function routes(files: Record<string, string>, args: string[] = []) {
  const cwd = await makeTempDir('sj-routes-');
  writeFiles(cwd, files);
  const f = fakeIo(cwd);
  const code = await runCli(['routes', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

describe('smokejumper routes', () => {
  it('--json prints the listing of a Next.js app: adapter routes, spec coverage and dynamic routes', async () => {
    const r = await routes(NEXT_APP, ['--json']);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.endsWith('\n')).toBe(true);
    expect(JSON.parse(r.stdout)).toEqual({
      framework: 'nextjs-app',
      adapterCoverage: 'full',
      warnings: [],
      routes: [
        { route: '/', sources: ['adapter'], specId: null, dynamic: false },
        { route: '/about', sources: ['adapter', 'spec'], specId: 'about', dynamic: false },
        { route: '/products/[id]', sources: ['adapter'], specId: null, dynamic: true },
      ],
    });
  });

  it('prints one row per route and the count of routes without a spec', async () => {
    const r = await routes(NEXT_APP);
    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')).toEqual([
      'routes: 3 (2 without a spec); framework nextjs-app; adapter coverage full',
      '  /               adapter        (no spec)',
      '  /about          adapter, spec  about',
      '  /products/[id]  adapter        (no spec)  dynamic',
      '',
    ]);
  });

  it('reports adapterCoverage none for a vite project in JSON and says so on the last line of the table', async () => {
    const files = { 'smokejumper.config.yaml': config('vite'), 'index.html': '<!doctype html>\n', 'smokejumper/specs/specs.yaml': ABOUT_SPEC };
    const json = await routes(files, ['--json']);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ framework: 'vite', adapterCoverage: 'none' });
    const table = await routes(files);
    const lines = table.stdout.split('\n');
    expect(lines[0]).toBe('routes: 1 (0 without a spec); framework vite; adapter coverage none');
    expect(lines.at(-2)).toBe('the vite adapter cannot list routes: read the router source and pass the routes to plan --pack --routes-file <file>');
  });

  it('does not print the adapter line when the adapter covers the routes (control)', async () => {
    const r = await routes(NEXT_APP);
    expect(r.stdout).not.toContain('cannot list routes');
  });

  it('prints a listing warning on stderr as a warning: line', async () => {
    const r = await routes({ ...NEXT_APP, 'pages/old.tsx': 'export default function Old() {\n  return null;\n}\n' });
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('warning: Pages Router files are not listed (1): read their routes from source\n');
  });

  it('exits 2 without a config', async () => {
    const r = await routes({});
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('Create one with: smokejumper init');
  });

  it('exits 2 and lists an invalid spec', async () => {
    const r = await routes({ ...NEXT_APP, 'smokejumper/specs/specs.yaml': 'about:\n  route: /about\n  purpos: X\n' });
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('1 spec file(s) are invalid');
    expect(r.stderr).toContain('specs.yaml:3: unknown key "purpos"');
  });

  it('exits 2 for --base-url without --crawl', async () => {
    const r = await routes(NEXT_APP, ['--base-url', 'http://127.0.0.1:2']);
    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('--base-url only applies together with --crawl');
  });

  it('exits 2 for a --base-url that is not an http(s) URL', async () => {
    const r = await routes(NEXT_APP, ['--crawl', '--base-url', 'ftp://example.com']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--base-url "ftp://example.com" is not an http(s) URL');
  });

  it('exits 2 for an unknown option and lists the accepted ones', async () => {
    const r = await routes(NEXT_APP, ['--bogus']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--json');
    expect(r.stderr).toContain('--crawl');
    expect(r.stderr).toContain('--base-url');
  });
});
