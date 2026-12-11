import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { draftFromPlannerOutput } from '@smokejumper/ai';
import { parseSpec } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { writeDrafts } from '../src/commands/plan-write';

// `writeDrafts` is shared by `plan` (model drafts) and `plan --ingest` (an agent's drafts): its contract is tested here
// with a temp folder, not through a browser (D38, D228, D230).

const OUTPUT = { purpose: 'The page.', flows: [], invariants: ['It has a heading'] };
const draft = (route: string, url: string) => ({ route, draft: draftFromPlannerOutput({ route, url }, OUTPUT, 'A note.') });

async function folder() {
  const root = await makeTempDir('sj-write-');
  return { root, specsDir: join(root, 'smokejumper', 'specs') };
}

describe('writeDrafts', () => {
  it('writes to the next free name and leaves the file that was there untouched', async () => {
    const { root, specsDir } = await folder();
    await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [] }); // makes the folder
    const mine = '---\nroute: /other\npurpose: Written by a person.\nstatus: approved\n---\n\nKeep me.\n';
    await writeFile(join(specsDir, 'about.md'), mine);

    const written = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [draft('/about', 'http://h/about')] });

    expect(written).toEqual([{ file: join('smokejumper', 'specs', 'about-2.md'), route: '/about' }]);
    expect(await readFile(join(specsDir, 'about.md'), 'utf8')).toBe(mine);
    const spec = parseSpec(await readFile(join(specsDir, 'about-2.md'), 'utf8'), join(specsDir, 'about-2.md'), root).spec;
    expect([spec.frontmatter.route, spec.frontmatter.status, spec.frontmatter.invariants]).toEqual(['/about', 'draft', ['It has a heading']]);
  });

  it('gives two drafts of one run two names, in order', async () => {
    const { root, specsDir } = await folder();
    const written = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [draft('/about', 'http://h/about'), draft('/about/', 'http://h/about/')] });
    expect(written.map((w) => w.file)).toEqual([join('smokejumper', 'specs', 'about.md'), join('smokejumper', 'specs', 'about-2.md')]);
    expect((await readdir(specsDir)).sort()).toEqual(['about-2.md', 'about.md']);
  });

  it('names the file from the redacted route, so a credential in a path parameter is not in a file name', async () => {
    const { root, specsDir } = await folder();
    const route = '/seen;jsessionid=SECRET123';

    const written = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [draft(route, `http://h${route}`)] });

    expect(written[0]?.file).toBe(join('smokejumper', 'specs', 'seen-jsessionid-redacted.md'));
    expect(await readdir(specsDir)).toEqual(['seen-jsessionid-redacted.md']);
    expect(written[0]?.route).toBe(route);
  });

  describe('under a base path (D228 (4), D230)', () => {
    const baseURL = 'https://host.example/app';

    it('gives a route that carries the base path the url that is left of it, so a run loads the page where it was drafted', async () => {
      const { root, specsDir } = await folder();
      await writeDrafts({ specsDir, root, baseURL, drafts: [draft('/app/about/', 'https://host.example/app/about/')] });
      const spec = parseSpec(await readFile(join(specsDir, 'app-about.md'), 'utf8'), join(specsDir, 'app-about.md'), root).spec;
      expect([spec.frontmatter.route, spec.frontmatter.url]).toEqual(['/app/about/', '/about/']);
    });

    it('gives a dynamic route the concrete url under the base path, not the base path twice', async () => {
      const { root, specsDir } = await folder();
      await writeDrafts({ specsDir, root, baseURL, drafts: [draft('/app/products/[id]', 'https://host.example/app/products/[id]')] });
      const name = (await readdir(specsDir))[0] as string;
      const spec = parseSpec(await readFile(join(specsDir, name), 'utf8'), join(specsDir, name), root).spec;
      expect([spec.frontmatter.route, spec.frontmatter.url]).toEqual(['/app/products/[id]', '/products/[id]']);
    });

    it('keeps the url of a dynamic route that does not carry the base path (the draft already holds its concrete path)', async () => {
      const { root, specsDir } = await folder();
      await writeDrafts({ specsDir, root, baseURL, drafts: [draft('/products/[id]', 'https://host.example/products/7?x=1')] });
      const name = (await readdir(specsDir))[0] as string;
      const spec = parseSpec(await readFile(join(specsDir, name), 'utf8'), join(specsDir, name), root).spec;
      expect(spec.frontmatter.url).toBe('/products/7?x=1');
    });

    it('does not read a route that only shares the first letters of the base path as under it', async () => {
      const { root, specsDir } = await folder();
      await writeDrafts({ specsDir, root, baseURL, drafts: [draft('/apple', 'https://host.example/apple')] });
      const name = (await readdir(specsDir))[0] as string;
      const spec = parseSpec(await readFile(join(specsDir, name), 'utf8'), join(specsDir, name), root).spec;
      expect(spec.frontmatter.url).toBeUndefined();
    });
  });
});
