// What `plan` and `plan --pack` write of the pages they read: no spec and no route for a path with a credential, no spec
// file that does not parse, and no hidden value in a warning. The commands are real; the one thing replaced is the visit of
// a page in the browser, so these run without one.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSpecs } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runPlan } from '../src/commands/plan';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

/** Path and query of a page of the site, to the links it has. A page that is not here answers 404. */
const site = new Map<string, string[]>();

vi.mock('../src/commands/shared', async (original) => ({
  ...(await original<typeof import('../src/commands/shared')>()),
  launchBrowser: async () => ({ close: async () => undefined }),
  checkReachable: async () => undefined,
}));

vi.mock('../src/commands/page-data', async (original) => ({
  ...(await original<typeof import('../src/commands/page-data')>()),
  visit: async (_browser: unknown, url: string) => {
    const at = new URL(url);
    const links = site.get(`${at.pathname}${at.search}`);
    if (links === undefined) return { status: 404 };
    return { url: at.href, pathname: at.pathname, title: 'A page', ariaSnapshot: '- main', links: links.map((l) => `${at.origin}${l}`) };
  },
}));

const BASE = 'http://shop.test';
const SECRET = 'S3CRETVALUE';

beforeEach(() => site.clear());

async function project() {
  const cwd = await makeTempDir('sj-guards-');
  await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: BASE, framework: 'generic' }));
  return { cwd, specsDir: join(cwd, 'smokejumper', 'specs') };
}

const specsOf = async (cwd: string, specsDir: string) => {
  const loaded = await loadSpecs(specsDir, cwd);
  expect(loaded.errors).toEqual([]);
  return loaded.specs.map((s) => [s.frontmatter.route, s.frontmatter.url]).sort();
};

async function planAll() {
  const { cwd, specsDir } = await project();
  const f = fakeIo(cwd);
  const code = await runPlan([], { all: true, model: false }, f.io);
  return { code, cwd, specsDir, stderr: f.stderr(), stdout: f.stdout() };
}

describe('plan', () => {
  it.each([
    ['a session id in a matrix parameter', `/i;jsessionid=${SECRET}`, '/i;jsessionid=REDACTED'],
    ['a credential pair in a matrix parameter, with a query beside it', `/seen;sid=${SECRET}?id=1`, '/seen;sid=REDACTED'],
  ])('drafts no spec for a page whose path holds %s, and says so once (F3)', async (_name, address, shown) => {
    site.set('/', [address, '/about']);
    site.set('/about', []);
    site.set(address, []);

    const r = await planAll();

    expect(r.code).toBe(0);
    expect(await specsOf(r.cwd, r.specsDir)).toEqual([
      ['/', undefined],
      ['/about', undefined],
    ]);
    const warnings = r.stderr.split('\n').filter((line) => line.startsWith('warning: '));
    expect(warnings).toEqual([`warning: skipped ${shown}: its path holds a credential or an email address, and a spec holds no such value and no mask`]);
    expect(`${r.stderr}${r.stdout}${await readFile(join(r.specsDir, 'specs.yaml'), 'utf8')}`).not.toContain(SECRET);
  });

  it.each([
    ['a UUID after a word that says what it is', '/reset/123e4567-e89b-42d3-a456-426614174000', '/reset/REDACTED', '123e4567'],
    ['an email address', '/users/jane@example.test', '/users/REDACTED', 'jane'],
    ['an encoded session id', '/cart%3Bjsessionid=abc123def', '/REDACTED', 'abc123def'],
  ])('drafts no spec for a page whose path holds %s', async (_name, address, shown, value) => {
    site.set('/', [address]);
    site.set(address, []);

    const r = await planAll();

    expect((await specsOf(r.cwd, r.specsDir)).map(([route]) => route)).toEqual(['/']);
    expect(r.stderr).toContain(`warning: skipped ${shown}: its path holds a credential or an email address, and a spec holds no such value and no mask\n`);
    expect(`${r.stderr}${r.stdout}${await readFile(join(r.specsDir, 'specs.yaml'), 'utf8')}`).not.toContain(value);
  });

  // a known limit: a word, or a short value, after `/reset/token/` does not read as a token, so this is drafted
  it('drafts a page whose path holds a short plain segment after such a word', async () => {
    site.set('/', ['/reset/token/plainsegment']);
    site.set('/reset/token/plainsegment', []);

    const r = await planAll();

    expect((await specsOf(r.cwd, r.specsDir)).map(([route]) => route)).toEqual(['/', '/reset/token/plainsegment']);
  });

  it('writes the plain parameters of a query and none of the others', async () => {
    site.set('/', [`/item?id=1&data=token%3D${SECRET}`]);
    site.set(`/item?id=1&data=token%3D${SECRET}`, []);

    const r = await planAll();

    expect(await specsOf(r.cwd, r.specsDir)).toEqual([
      ['/', undefined],
      ['/item', '/item?id=1'],
    ]);
    expect(r.stderr).toContain("warning: the url of the spec of /item leaves out a parameter of its page's query that is not a plain word or number, so it could be a credential or personal data\n");
    expect(r.stderr).toContain('note: the url of the spec of /item keeps the query id=1\n');
    expect(`${r.stderr}${r.stdout}${await readFile(join(r.specsDir, 'specs.yaml'), 'utf8')}`).not.toContain(SECRET);
  });

  // the reviewer's four spellings of a secret that the config holds
  it.each([
    ['percent-encoded', 'p%40ss%20word%2Fknown-secret'],
    ['with + for its space', 'p%40ss+word%2Fknown-secret'],
    ['with lower-case escapes', 'p%40ss%20word%2fknown-secret'],
    ['partly raw', 'p@ss%20word/known-secret'],
  ])('writes no parameter that holds a configured secret %s', async (_name, spelling) => {
    const { cwd, specsDir } = await project();
    await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: BASE, framework: 'generic', http: { headers: { 'x-api-key': 'p@ss word/known-secret' } } }));
    const address = `/item?id=1&ref=${spelling}`;
    site.set(address, []);

    const code = await runPlan([address], { model: false }, fakeIo(cwd).io);

    expect(code).toBe(0);
    expect(await specsOf(cwd, specsDir)).toEqual([['/item', '/item?id=1']]);
  });

  // a `\` of a path is a `/` to the URL parser, so none reaches a route
  it('drafts a page whose address has a backslash in its path under the path the browser reads', async () => {
    const { cwd, specsDir } = await project();
    site.set('/a/b', []);

    await runPlan(['/a\\b'], { model: false }, fakeIo(cwd).io);

    expect(await specsOf(cwd, specsDir)).toEqual([['/a/b', undefined]]);
  });

  it('writes no spec that does not parse, and drafts the other pages (F11)', async () => {
    site.set('/', ['//double', '/about']);
    site.set('//double', []);
    site.set('/about', []);

    const r = await planAll();

    expect(r.code).toBe(0);
    expect(await specsOf(r.cwd, r.specsDir)).toEqual([
      ['/', undefined],
      ['/about', undefined],
    ]);
    expect(r.stderr).toMatch(/^warning: skipped \/\/double: the spec file would not parse: .*route must not start with "\/\/".*$/m);
    expect(r.stderr).toContain('plan: drafted 2 specs (skeletons)\n');
  });

  it('takes the address without a query when the crawl saw the page both ways, the first link with one (F12)', async () => {
    site.set('/', ['/list?sort=price', '/more']);
    site.set('/list?sort=price', []);
    site.set('/more', ['/list']);
    site.set('/list', []);

    const r = await planAll();

    expect(await specsOf(r.cwd, r.specsDir)).toEqual([
      ['/', undefined],
      ['/list', undefined],
      ['/more', undefined],
    ]);
  });

  it('says which query each url keeps, and nothing for a url with none', async () => {
    site.set('/', ['/list?sort=price&page=2', '/about']);
    site.set('/list?sort=price&page=2', []);
    site.set('/about', []);

    const r = await planAll();

    expect(r.stderr.split('\n').filter((line) => line.startsWith('note: '))).toEqual(['note: the url of the spec of /list keeps the query sort=price&page=2']);
  });

  it('says of a parameter that could be personal data that its name does', async () => {
    site.set('/', ['/item?id=1&phone=4155551212']);
    site.set('/item?id=1&phone=4155551212', []);

    const r = await planAll();

    expect(r.stderr).toContain("warning: the url of the spec of /item leaves out a parameter of its page's query whose name says it holds personal data\n");
    expect(`${r.stderr}${r.stdout}`).not.toContain('4155551212');
  });

  it('keeps the query of a page that the crawl saw only with one (control)', async () => {
    site.set('/', ['/list?sort=price']);
    site.set('/list?sort=price', []);

    const r = await planAll();

    expect(await specsOf(r.cwd, r.specsDir)).toEqual([
      ['/', undefined],
      ['/list', '/list?sort=price'],
    ]);
  });
});

describe('plan --pack', () => {
  async function pack(targets: string[]) {
    const { cwd } = await project();
    const f = fakeIo(cwd);
    const code = await runPlan(targets, { pack: true }, f.io);
    const runs = join(cwd, '.smokejumper', 'runs');
    const id = (await readdir(runs)).find((n) => n !== 'latest.txt') as string;
    const read = async (name: string) => readFile(join(runs, id, 'plan', name), 'utf8');
    const routes = (JSON.parse(await read('pack.json')) as { routes: Array<{ route: string }> }).routes.map((r) => r.route);
    return { code, routes, stderr: f.stderr(), files: `${await read('pack.json')}${await read('pack.md')}` };
  }

  it('packs no page whose path holds a credential, and says so once (F3)', async () => {
    site.set(`/i;jsessionid=${SECRET}`, []);
    site.set('/about', []);

    const r = await pack([`/i;jsessionid=${SECRET}`, '/about']);

    expect(r.code).toBe(0);
    expect(r.routes).toEqual(['/about']);
    expect(r.stderr).toBe('warning: skipped /i;jsessionid=REDACTED: its path holds a credential or an email address, and a spec holds no such value and no mask\nplan --pack: packed 1 route\n');
    expect(r.files).not.toContain(SECRET);
  });

  it('says once that other addresses differ only in a part it does not show (F13)', async () => {
    const addresses = [`/item?data=token%3D${SECRET}a`, `/item?data=token%3D${SECRET}b`, `/item?data=token%3D${SECRET}c`];
    for (const address of addresses) site.set(address, []);

    const r = await pack(addresses);

    // a known limit: the pack files mask what `redactText` masks and no more, so they hold this address as it is written
    expect(r.files).toContain(`token%3D${SECRET}a`);
    expect(r.stderr).toBe(
      'warning: skipped another address of /item: one spec for each route, and /item is planned from /item; the two differ only in a part that is not shown\nplan --pack: packed 1 route\n',
    );
  });
});
