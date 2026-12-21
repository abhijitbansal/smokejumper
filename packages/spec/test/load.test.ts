import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, open, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';
import { ConfigError, listSpecIds, loadSpecs } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

describe('loadSpecs', () => {
  it('collects specs, errors and warnings, and ignores non-markdown files', async () => {
    const root = await makeTempDir('sj-specs-');
    const dir = join(root, 'specs');
    await mkdir(dir);
    await writeFile(join(dir, 'a.md'), '---\nroute: /a\npurpose: A\nchecks:\n  console:\n    ignore: [foo]\n---\n');
    await writeFile(join(dir, 'b.md'), '---\nroute: /b\n---\n');
    await writeFile(join(dir, 'notes.txt'), 'x');
    const r = await loadSpecs(dir, root);
    expect(r.specs.map((s) => s.id)).toEqual(['a']);
    expect(r.specs[0]?.relFile).toBe('specs/a.md');
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]?.file).toBe('specs/b.md');
    expect(r.warnings).toHaveLength(1);
  });

  describe('duplicate targets', () => {
    const write = async (files: Record<string, string>) => {
      const root = await makeTempDir('sj-specs-dup-');
      const dir = join(root, 'specs');
      await mkdir(dir);
      for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), body);
      return { root, dir };
    };

    it('duplicate route and url across specs is a config error', async () => {
      const { root, dir } = await write({
        'a.md': '---\nroute: /products/[id]\nurl: /products/1\npurpose: A\n---\n',
        'b.md': '---\nroute: /products/[id]\nurl: /products/1\npurpose: B\n---\n',
      });
      const err = await loadSpecs(dir, root).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).message).toContain('specs/a.md');
      expect((err as ConfigError).message).toContain('specs/b.md');
      expect((err as ConfigError).message).toContain('/products/[id]');
    });

    it('two specs with the same route and no url are a duplicate too', async () => {
      const { root, dir } = await write({
        'a.md': '---\nroute: /checkout\npurpose: A\n---\n',
        'b.md': '---\nroute: /checkout\nurl: /checkout\npurpose: B\n---\n',
      });
      await expect(loadSpecs(dir, root)).rejects.toThrow(ConfigError);
    });

    // D210: one page written two ways is one target (they would share a fingerprint and test the page twice)
    it.each([
      ['a trailing slash', '/checkout', 'url: /checkout/\n'],
      ['reordered query parameters', '/search', 'url: /search?b=2&a=1\n', 'url: /search?a=1&b=2\n'],
      ['a fragment', '/p', 'url: /p#x\n'],
      ['a trailing slash before the query', '/list', 'url: /list/?page=2\n', 'url: /list?page=2\n'],
      ['an empty query', '/q', 'url: /q?\n'],
    ])('refuses two specs that differ only by %s, naming both files', async (_what, route, urlB, urlA = '') => {
      const { root, dir } = await write({
        'a.md': `---\nroute: ${route}\n${urlA}purpose: A\n---\n`,
        'b.md': `---\nroute: ${route}\n${urlB}purpose: B\n---\n`,
      });
      const err = await loadSpecs(dir, root).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).message).toContain('specs/a.md');
      expect((err as ConfigError).message).toContain('specs/b.md');
      expect((err as ConfigError).message).toContain(`route ${route}`);
    });

    it.each([
      ['different query values', '/search', 'url: /search?a=1\n', 'url: /search?a=2\n'],
      ['a different path that starts the same', '/checkout', '', 'url: /checkout-2\n'],
      ['paths that differ only in letter case', '/Cart', 'url: /Cart\n', 'url: /cart\n'],
      ['the root and a path under it', '/', '', 'url: /home\n'],
      ['a different query key', '/search', 'url: /search?a=1\n', 'url: /search?b=1\n'],
    ])('allows two specs with %s', async (_what, route, urlA, urlB) => {
      const { root, dir } = await write({
        'a.md': `---\nroute: ${route}\n${urlA}purpose: A\n---\n`,
        'b.md': `---\nroute: ${route}\n${urlB}purpose: B\n---\n`,
      });
      const r = await loadSpecs(dir, root);
      expect(r.specs.map((s) => s.relFile)).toEqual(['specs/a.md', 'specs/b.md']);
      expect(r.errors).toEqual([]);
    });

    it.each([
      ['an empty pair after a query', '/search', 'url: /search?a=1&\n', 'url: /search?a=1\n'],
      ['several trailing slashes', '/p', 'url: /p//\n'],
    ])('refuses two specs that differ only by %s', async (_what, route, urlB, urlA = '') => {
      const { root, dir } = await write({
        'a.md': `---\nroute: ${route}\n${urlA}purpose: A\n---\n`,
        'b.md': `---\nroute: ${route}\n${urlB}purpose: B\n---\n`,
      });
      await expect(loadSpecs(dir, root)).rejects.toThrow(ConfigError);
    });

    it.each([
      ['query pairs written the other way round', '/search', 'url: /search?a=b\n', 'url: /search?b=a\n'],
      ['two pairs and one pair that reads like both joined', '/search', 'url: /search?a=1&b=2\n', 'url: /search?a=1b=2\n'],
    ])('allows two specs with %s', async (_what, route, urlA, urlB) => {
      const { root, dir } = await write({
        'a.md': `---\nroute: ${route}\n${urlA}purpose: A\n---\n`,
        'b.md': `---\nroute: ${route}\n${urlB}purpose: B\n---\n`,
      });
      const r = await loadSpecs(dir, root);
      expect(r.specs.map((s) => s.relFile)).toEqual(['specs/a.md', 'specs/b.md']);
    });

    it('allows two routes at one explicit url: their fingerprints differ, so the findings do not merge', async () => {
      const { root, dir } = await write({
        'a.md': '---\nroute: /products/[id]\nurl: /products/1\npurpose: A\n---\n',
        'b.md': '---\nroute: /items/[id]\nurl: /products/1\npurpose: B\n---\n',
      });
      const r = await loadSpecs(dir, root);
      expect(r.specs.map((s) => s.relFile)).toEqual(['specs/a.md', 'specs/b.md']);
    });

    it('refuses the root with and without an empty query (the root keeps its slash)', async () => {
      const { root, dir } = await write({
        'a.md': '---\nroute: /\npurpose: A\n---\n',
        'b.md': '---\nroute: /\nurl: /?\npurpose: B\n---\n',
      });
      await expect(loadSpecs(dir, root)).rejects.toThrow(ConfigError);
    });

    it('the same route with different urls is allowed', async () => {
      const { root, dir } = await write({
        'a.md': '---\nroute: /products/[id]\nurl: /products/1\npurpose: A\n---\n',
        'b.md': '---\nroute: /products/[id]\nurl: /products/2\npurpose: B\n---\n',
      });
      const r = await loadSpecs(dir, root);
      expect(r.specs.map((s) => s.relFile)).toEqual(['specs/a.md', 'specs/b.md']);
      expect(r.errors).toEqual([]);
    });
  });

  describe('YAML spec files', () => {
    const write = async (files: Record<string, string>) => {
      const root = await makeTempDir('sj-specs-yaml-');
      const dir = join(root, 'specs');
      await mkdir(dir);
      for (const [name, body] of Object.entries(files)) await writeFile(join(dir, name), body);
      return { root, dir };
    };
    const entry = (id: string, route = `/${id}`) => `${id}:\n  route: ${route}\n  purpose: P\n`;
    const fail = (dir: string, root: string) =>
      loadSpecs(dir, root).then(
        () => undefined,
        (e: unknown) => e,
      );

    it('reads .md, .yaml and .yml files in file-name order, YAML entries in document order', async () => {
      const { root, dir } = await write({
        'a.md': '---\nroute: /a\npurpose: A\n---\n',
        'b.yaml': entry('y') + entry('x'),
        'c.yml': entry('z'),
        'd.txt': 'ignored',
      });
      const r = await loadSpecs(dir, root);
      expect(r.errors).toEqual([]);
      expect(r.specs.map((s) => [s.id, s.relFile])).toEqual([
        ['a', 'specs/a.md'],
        ['y', 'specs/b.yaml'],
        ['x', 'specs/b.yaml'],
        ['z', 'specs/c.yml'],
      ]);
    });

    it('throws a ConfigError naming both places of an id defined in a .md file and a YAML file', async () => {
      const { root, dir } = await write({
        'about.md': '---\nroute: /about\npurpose: A\n---\n',
        'specs.yaml': entry('other') + 'x:\n  route: /x\n  purpose: P\n' + entry('about', '/about-us'),
      });
      const err = await fail(dir, root);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).message).toBe(
        'spec id "about" is defined twice: specs/about.md and specs/specs.yaml:7; rename one of them',
      );
    });

    it('throws a ConfigError naming both lines of an id written twice in one YAML file', async () => {
      const { root, dir } = await write({ 'specs.yaml': entry('a') + entry('a', '/b') });
      const err = await fail(dir, root);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).message).toBe(
        'spec id "a" is defined twice: specs/specs.yaml:1 and specs/specs.yaml:4; rename one of them',
      );
    });

    it('reports the id twice before it reports the same target twice', async () => {
      const { root, dir } = await write({ 'specs.yaml': entry('a') + entry('a') });
      expect(((await fail(dir, root)) as ConfigError).message).toContain('is defined twice');
    });

    it('names the lines of two YAML entries that target the same page', async () => {
      const { root, dir } = await write({ 'specs.yaml': entry('a') + entry('b', '/a') });
      const err = await fail(dir, root);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).message).toBe(
        'specs/specs.yaml:1 and specs/specs.yaml:4 both target route /a at /a; give one of them a different url or remove it',
      );
    });

    it('keeps a .md file whose stem is not a YAML id (About_Us.md)', async () => {
      const { root, dir } = await write({ 'About_Us.md': '---\nroute: /about\npurpose: A\n---\n' });
      const r = await loadSpecs(dir, root);
      expect(r.specs.map((s) => s.id)).toEqual(['About_Us']);
      expect(r.errors).toEqual([]);
    });

    it('reads a file named like x.yaml.md as a markdown spec, not as YAML', async () => {
      const { root, dir } = await write({ 'notes.yaml.md': '---\nroute: /n\npurpose: N\n---\n' });
      const r = await loadSpecs(dir, root);
      expect([r.errors, r.specs.map((s) => [s.id, s.relFile])]).toEqual([[], [['notes.yaml', 'specs/notes.yaml.md']]]);
    });

    it('returns the warnings of a YAML file', async () => {
      const { root, dir } = await write({
        'specs.yaml': 'a:\n  route: /a\n  purpose: P\n  checks:\n    console:\n      ignore:\n        - boom\n',
      });
      const r = await loadSpecs(dir, root);
      expect(r.warnings.map((w) => [w.file, w.line])).toEqual([['specs/specs.yaml', 7]]);
    });

    it('collects the errors and warnings of a YAML file and loads its other entries', async () => {
      const { root, dir } = await write({ 'specs.yaml': 'Bad:\n  route: /x\n  purpose: P\n' + entry('ok') });
      const r = await loadSpecs(dir, root);
      expect(r.specs.map((s) => s.id)).toEqual(['ok']);
      expect(r.errors.map((e) => [e.file, e.line])).toEqual([['specs/specs.yaml', 1]]);
    });
  });

  describe('a spec entry that is not an ordinary file', () => {
    const SPEC = '---\nroute: /a\npurpose: A\nstatus: approved\n---\n';
    /** `specs/` with one good spec beside whatever `add` puts there. */
    async function beside(add: (dir: string) => Promise<unknown>) {
      const root = await makeTempDir('sj-specs-odd-');
      const dir = join(root, 'specs');
      await mkdir(dir);
      await writeFile(join(dir, 'good.md'), SPEC);
      await add(dir);
      return { root, dir };
    }

    it.skipIf(process.platform === 'win32').each(['x.md', 'x.yaml'])('refuses a pipe named %s at once, and loads the others', { timeout: 5000 }, async (name) => {
      const { root, dir } = await beside((d) => promisify(execFile)('mkfifo', [join(d, name)]));
      // a read that waits on a pipe holds a thread until someone opens the other end
      onTestFinished(() => open(join(dir, name), constants.O_WRONLY | constants.O_NONBLOCK).then((h) => h.close(), () => undefined));

      const r = await loadSpecs(dir, root);

      expect(r.errors.map((e) => e.message)).toEqual([`specs/${name}: is not a regular file, so it was not read`]);
      expect(r.specs.map((s) => s.id)).toEqual(['good']);
      expect([...(await listSpecIds(dir))].sort()).toEqual(name === 'x.md' ? ['good', 'x'] : ['good']);
    });

    it('refuses a file over 5 MiB, and reads one of exactly that size', async () => {
      const limit = 5 * 1024 * 1024;
      const sized = (bytes: number) => `${SPEC}${'x'.repeat(bytes - SPEC.length)}`;
      const { root, dir } = await beside(async (d) => {
        await writeFile(join(d, 'big.md'), sized(limit + 1).replace('route: /a', 'route: /b'));
        await writeFile(join(d, 'full.md'), sized(limit).replace('route: /a', 'route: /f'));
      });

      const r = await loadSpecs(dir, root);

      expect(r.errors.map((e) => e.message)).toEqual(['specs/big.md: is larger than 5 MiB, so it was not read']);
      expect(r.specs.map((s) => s.id)).toEqual(['full', 'good']);
    });

    it.skipIf(process.platform === 'win32')('reads a link to an ordinary file', async () => {
      const { root, dir } = await beside(async (d) => {
        await writeFile(join(d, '..', 'shared.txt'), SPEC.replace('route: /a', 'route: /linked'));
        await symlink(join(d, '..', 'shared.txt'), join(d, 'linked.md'));
      });

      const r = await loadSpecs(dir, root);

      expect(r.specs.map((s) => [s.id, s.frontmatter.route])).toEqual([['good', '/a'], ['linked', '/linked']]);
    });
  });

  it('returns nothing for a missing directory', async () => {
    const r = await loadSpecs(join(tmpdir(), 'sj-does-not-exist'), tmpdir());
    expect(r).toEqual({ specs: [], errors: [], warnings: [] });
  });

  it('throws for a specs path that is a file, not an empty result', async () => {
    const root = await makeTempDir('sj-specs-file-');
    await writeFile(join(root, 'specs'), 'x');
    await expect(loadSpecs(join(root, 'specs'), root)).rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  it('throws when a spec file cannot be read, instead of listing it as a spec error', async () => {
    const root = await makeTempDir('sj-specs-eisdir-');
    const dir = join(root, 'specs');
    await mkdir(join(dir, 'folder.md'), { recursive: true });
    await expect(loadSpecs(dir, root)).rejects.toMatchObject({ code: 'EISDIR' });
  });
});

describe('listSpecIds', () => {
  it('returns the stems of .md files and the keys of YAML files, invalid specs included', async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, 'a.md'), '---\nroute: /a\npurpose: A\n---\n');
    await writeFile(join(dir, 'broken.md'), '---\nroute: /b\n---\n');
    await writeFile(join(dir, 'specs.yaml'), 'b:\n  route: /b\n  purpose: B\nc: 5\n01:\n  route: /d\n');
    await writeFile(join(dir, 'other.yml'), 'e:\n  route: /e\n  purpose: E\n');
    await writeFile(join(dir, 'notes.txt'), 'x');
    expect([...(await listSpecIds(dir))].sort()).toEqual(['01', 'a', 'b', 'broken', 'c', 'e']);
  });
  it('skips a YAML file that is not a mapping and still lists the other files', async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, 'a.md'), '---\nroute: /a\npurpose: A\n---\n');
    await writeFile(join(dir, 'bad.yaml'), 'x: [\n');
    await writeFile(join(dir, 'list.yaml'), '- x\n');
    expect([...(await listSpecIds(dir))]).toEqual(['a']);
  });
  it('returns an empty set for a folder that does not exist', async () => {
    expect((await listSpecIds(join(tmpdir(), 'sj-does-not-exist'))).size).toBe(0);
  });
  it('throws for a specs path that is a file, not an empty set', async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, 'specs'), 'x');
    await expect(listSpecIds(join(dir, 'specs'))).rejects.toMatchObject({ code: 'ENOTDIR' });
  });
  it('takes the stem of a .md file by removing only the final .md', async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, 'x.md-notes.md'), '---\nroute: /x\npurpose: X\n---\n');
    expect([...(await listSpecIds(dir))]).toEqual(['x.md-notes']);
  });
  it('takes a byte-order mark inside an id as part of it, and reads lone CR line endings', async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, 'a.yaml'), 'x\uFEFFy:\n  route: /a\n');
    await writeFile(join(dir, 'b.yaml'), 'p:\r  route: /p\r  purpose: P\rq:\r  route: /q\r');
    expect([...(await listSpecIds(dir))].sort()).toEqual(['p', 'q', 'x\uFEFFy']);
  });
  it('drops a byte-order mark at the start of a YAML file before it reads the ids', async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, 'specs.yaml'), '﻿a:\n  route: /a\n  purpose: A\n');
    expect([...(await listSpecIds(dir))]).toEqual(['a']);
  });
  it('lists an id written twice in a YAML file once', async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, 'specs.yaml'), 'a:\n  route: /a\n  purpose: A\na:\n  route: /b\n  purpose: B\n');
    expect([...(await listSpecIds(dir))]).toEqual(['a']);
  });
});
