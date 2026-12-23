import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseSpec, type ResolvedConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { parseRouteArg, parseRoutesFile, requestCovered, specsCoveringRequest, type PlanSetup } from '../src/commands/plan-pages';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

// The route list of `plan --pack` (D251): `<route>=<path>` for a dynamic route, one route per line in a file. Parsing is
// pure; the flag checks run through the CLI and exit 2 before any browser starts (the config points at a closed port).

describe('parseRouteArg', () => {
  it.each([
    ['/about', { target: '/about' }],
    ['/search?q=a=b', { target: '/search?q=a=b' }],
    ['/deals?token=x', { target: '/deals?token=x' }],
    ['/products/[id]=/products/1', { route: '/products/[id]', target: '/products/1' }],
    ['/docs/[...slug]=/docs/a/b?v=2', { route: '/docs/[...slug]', target: '/docs/a/b?v=2' }],
    ['http://localhost:3000/about', { target: 'http://localhost:3000/about' }],
    ['http://[::1]:3000/about', { target: 'http://[::1]:3000/about' }],
  ])('reads %j', (arg, request) => expect(parseRouteArg(arg)).toEqual(request));

  it('refuses a dynamic route without a path to visit', () =>
    expect(parseRouteArg('/products/[id]')).toEqual({
      error: 'route "/products/[id]" is dynamic: write it as /products/[id]=<path>, with a concrete path to visit (/products/[id]=/products/1)',
    }));

  it('does not read a bracket in the query as a dynamic route (control: the path is static)', () =>
    expect(parseRouteArg('/search?q=[a]')).toEqual({ target: '/search?q=[a]' }));

  it('refuses a dynamic route whose path to visit does not start with /', () =>
    expect(parseRouteArg('/products/[id]=products/1')).toEqual({ error: 'the part after "=" must be a path that starts with "/" (got "products/1")' }));
});

describe('parseRoutesFile', () => {
  it('skips blank lines and comments and accepts a BOM and CRLF', () =>
    expect(parseRoutesFile('﻿# shop\r\n/about\r\n\r\n  /products/[id]=/products/1  \r\n', 'routes.txt')).toEqual({
      requests: [{ target: '/about' }, { route: '/products/[id]', target: '/products/1' }],
    }));

  it('keeps a repeated route once, the first', () => expect(parseRoutesFile('/a\n/b\n/a\n', 'r.txt')).toEqual({ requests: [{ target: '/a' }, { target: '/b' }] }));

  it('keeps a dynamic route once by its route, not by the path it visits', () =>
    expect(parseRoutesFile('/p/[id]=/p/1\n/p/[id]=/p/2\n', 'r.txt')).toEqual({ requests: [{ route: '/p/[id]', target: '/p/1' }] }));

  it('lists every bad line with its number', () =>
    expect(parseRoutesFile('/ok\n/p/[id]\n/q/[x]=nope\n', 'r.txt')).toEqual({
      errors: [expect.stringMatching(/^r\.txt:2: route "\/p\/\[id\]" is dynamic/), expect.stringMatching(/^r\.txt:3: the part after "="/)],
    }));

  it.each([[''], ['# only a comment\n'], ['\n  \n']])('refuses %j', (text) =>
    expect(parseRoutesFile(text, 'r.txt')).toEqual({ errors: ['r.txt has no route: write one route per line'] }),
  );
});

// A draft keeps the query of its page in `url` and not in `route`, so the spec still covers the page, whatever its query.
describe('a spec whose url has a query', () => {
  const spec = parseSpec('---\nroute: /item\nurl: /item?id=1\npurpose: An item.\nstatus: draft\n---\n', '/specs/item.md', '/specs').spec;
  const setup: PlanSetup = { config: {} as ResolvedConfig, baseURL: 'http://shop.test', specsDir: '/specs', specs: [spec] };

  it.each(['/item', '/item?id=1', '/item?id=2', 'http://shop.test/item?tab=a'])('covers %s', (target) => {
    expect(requestCovered(setup, { target })).toBe(true);
    expect(specsCoveringRequest(setup, { target }).map((s) => s.id)).toEqual(['item']);
  });

  it('covers no other page (control)', () => {
    expect(requestCovered(setup, { target: '/items?id=1' })).toBe(false);
  });
});

describe('the route flags of plan exit 2 before any browser run', () => {
  async function project(): Promise<string> {
    const cwd = await makeTempDir('sj-plan-routes-');
    await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' }));
    await writeFile(join(cwd, 'bad.txt'), '/ok\n/p/[id]\n');
    return cwd;
  }

  it.each([
    [['plan', '/a', '/b'], 'plan drafts one route at a time; pass several routes with --pack, or use --all'],
    [['plan', '/a', '--routes-file', 'r.txt'], '--routes-file only applies together with --pack'],
    [['plan', '--pack', '--all', '--routes-file', 'r.txt'], '--routes-file and --all cannot be combined: --all crawls for the routes'],
    [['plan', '--pack', '--routes-file', 'missing.txt'], 'cannot read '],
    [['plan', '--pack', '/products/[id]'], 'route "/products/[id]" is dynamic'],
    [['plan', '--pack', '--routes-file', 'bad.txt'], 'bad.txt:2: route "/p/[id]" is dynamic'],
    [['plan', '--ingest', 'a.json', '--routes-file', 'r.txt'], '--ingest cannot be combined with --routes-file'],
  ])('%j', async (args, message) => {
    const f = fakeIo(await project());
    expect(await runCli(args, f.io)).toBe(2);
    expect(f.stderr()).toContain(message);
  });

  it('a route list that parses goes on past these checks (control: the next error is the unreachable site)', async () => {
    const f = fakeIo(await project());
    await writeFile(join(f.io.cwd, 'good.txt'), '/a\n/p/[id]=/p/1\n');
    await runCli(['plan', '--pack', '/b', '--routes-file', 'good.txt'], f.io);
    for (const text of ['only applies', 'cannot be combined', 'cannot read', 'is dynamic', 'one route at a time']) expect(f.stderr(), text).not.toContain(text);
  });
});
