import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { draftFromPlannerOutput } from '@smokejumper/ai';
import type { DraftSpecResult } from '@smokejumper/ai';
import { DEFAULT_EXCLUDE_QUERY, LEGEND_BEGIN, legendText, loadSpecs, parseSpec, readMarks, serializeSpec } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { atPageAddress, commitSpecsYaml, draftFormat, draftLabel, draftMarks, draftText, readSpecsYaml, SpecsFileChangedError, writeDrafts } from '../src/commands/plan-write';

// `writeDrafts` is shared by `plan` (model drafts) and `plan --ingest` (an agent's drafts): its contract is tested here
// with a temp folder, not through a browser (D38, D228, D230, D247).

const OUTPUT = { purpose: 'The page.', flows: [], invariants: ['It has a heading'] };
const FLOW = { id: 'pick-plan', steps: ['Click Choose Pro'], expect: 'shows "Checkout"' };
const draft = (route: string, url: string) => ({ route, draft: draftFromPlannerOutput({ route, url }, OUTPUT, 'A note.') });
const flowDraft = (route: string) => ({ route, draft: draftFromPlannerOutput({ route, url: `http://h${route}` }, { ...OUTPUT, flows: [FLOW] }, 'A note.') });

async function folder() {
  const root = await makeTempDir('sj-write-');
  return { root, specsDir: join(root, 'smokejumper', 'specs') };
}

const SPECS_FILE = join('smokejumper', 'specs', 'specs.yaml');
const MINE_MD = '---\nroute: /other\npurpose: Written by a person.\nstatus: approved\n---\n\nKeep me.\n';

// A page planned as `/item?id=1` is read with its query, so a run has to load it with its query too. The query is kept in
// `url` but for a parameter that holds a credential (it would be committed with the spec) or that acts (a run would act on every load).
describe('the address a draft keeps (atPageAddress)', () => {
  const written = async (route: string, pageAddress: string, baseURL = 'http://h', excludeQuery: readonly string[] = DEFAULT_EXCLUDE_QUERY) => {
    const { root, specsDir } = await folder();
    const at = atPageAddress(draft(route, pageAddress).draft, pageAddress, excludeQuery);
    await writeDrafts({ specsDir, root, baseURL, drafts: [{ route, draft: at.draft }] });
    const loaded = await loadSpecs(specsDir, root);
    expect(loaded.errors).toEqual([]);
    const spec = loaded.specs[0];
    return { route: spec?.frontmatter.route, url: spec?.frontmatter.url, leftOut: at.queryLeftOut, text: await readFile(join(specsDir, 'specs.yaml'), 'utf8') };
  };

  it.each([
    ['one parameter', '/item', 'http://h/item?id=1', '/item?id=1'],
    ['several, in their order and encoding', '/search', 'http://h/search?q=red%20shoe&page=2', '/search?q=red%20shoe&page=2'],
    ['a value of action that only reads', '/item', 'http://h/item?action=view', '/item?action=view'],
    ['a fragment beside it, which is left out', '/item', 'http://h/item?id=1#reviews', '/item?id=1'],
  ])('keeps a query with %s in url, beside the route', async (_name, route, address, url) => {
    expect(await written(route, address)).toMatchObject({ route, url, leftOut: [] });
  });

  it.each([['http://h/item'], ['http://h/item?'], ['http://h/item#top']])('writes no url for %s', async (address) => {
    expect(await written('/item', address)).toMatchObject({ route: '/item', url: undefined, leftOut: [] });
  });

  // only the parameter with the credential goes: the page still needs the others to show what was read
  it.each([
    ['a credential name', 'token=s3cretvalue', 's3cretvalue'],
    ['a session id', 'sessionid=s3cretvalue', 's3cretvalue'],
    ['a credential inside a harmless parameter', 'next=%2Fa%3Ftoken%3Ds3cretvalue', 's3cretvalue'],
    ['a secret known by its shape', `ref=${'gh' + 'p_' + 'a1B2'.repeat(9)}`, 'a1B2a1B2'],
    ['a value that was masked before', 'token=REDACTED', 'REDACTED'],
    ['a known secret that was masked before', 'ref=REDACTED', 'REDACTED'],
  ])('keeps the other parameters and writes nothing of one with %s into the file', async (_name, parameter, secret) => {
    const result = await written('/item', `http://h/item?id=1&${parameter}&tab=a%20b`);
    expect(result).toMatchObject({ route: '/item', url: '/item?id=1&tab=a%20b', leftOut: ['credential'] });
    expect(result.text).not.toContain(secret);
  });

  it('writes no url when a credential is all the query holds', async () => {
    expect(await written('/item', 'http://h/item?token=s3cretvalue')).toMatchObject({ url: undefined, leftOut: ['credential'] });
  });

  it.each([
    ['a listed name with value', 'http://h/cart?action=delete', undefined],
    ['a listed name beside another parameter', 'http://h/cart?id=1&add-to-cart=5', '/cart?id=1'],
    ['a listed name with [] after it', 'http://h/cart?action%5B%5D=delete&id=1', '/cart?id=1'],
  ])('never writes a parameter that crawl.excludeQuery lists: %s', async (_name, address, url) => {
    expect(await written('/cart', address)).toMatchObject({ route: '/cart', url, leftOut: ['acting'] });
  });

  it('names both reasons when a query holds a credential and a parameter that acts', async () => {
    expect(await written('/cart', 'http://h/cart?token=s3cretvalue&id=1&action=empty')).toMatchObject({ url: '/cart?id=1', leftOut: ['credential', 'acting'] });
  });

  it('follows the list of the config: a name it lists is left out, and [] keeps every query', async () => {
    expect(await written('/cart', 'http://h/cart?do=empty', 'http://h', ['do'])).toMatchObject({ url: undefined, leftOut: ['acting'] });
    expect(await written('/cart', 'http://h/cart?action=delete', 'http://h', [])).toMatchObject({ url: '/cart?action=delete', leftOut: [] });
  });

  it('writes no url at all when the path itself holds a credential', async () => {
    const result = await written('/cart;jsessionid=REDACTED', 'http://h/cart;jsessionid=s3cretvalue?id=1');
    expect(result).toMatchObject({ url: undefined, leftOut: ['credential'] });
    expect(result.text).not.toContain('s3cretvalue');
  });

  it('takes the base path off the url and leaves it on the route', async () => {
    expect(await written('/app/item', 'http://h/app/item?id=1', 'http://h/app')).toMatchObject({ route: '/app/item', url: '/item?id=1' });
  });

  it('gives a dynamic route the path alone when its query is left out, since it needs a url', async () => {
    expect(await written('/products/[id]', 'http://h/products/7?token=s3cretvalue')).toMatchObject({ url: '/products/7', leftOut: ['credential'] });
    expect(await written('/products/[id]', 'http://h/products/7?ref=a')).toMatchObject({ url: '/products/7?ref=a', leftOut: [] });
  });

  it('says in the marks that plan wrote the url', async () => {
    const { text } = await written('/item', 'http://h/item?id=1');
    expect(readMarks(text, 'yaml', 'item').url).toEqual({ source: 'plan' });
  });
});

describe('writeDrafts', () => {
  it('appends a draft without flows to specs.yaml, with status draft and the note as notes', async () => {
    const { root, specsDir } = await folder();
    const written = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [draft('/about', 'http://h/about')] });
    expect(written).toEqual([{ file: SPECS_FILE, route: '/about', id: 'about', format: 'yaml' }]);
    expect(await readdir(specsDir)).toEqual(['specs.yaml']);
    const spec = (await loadSpecs(specsDir, root)).specs[0];
    expect([spec?.id, spec?.frontmatter.route, spec?.frontmatter.status, spec?.frontmatter.invariants, spec?.body]).toEqual([
      'about',
      '/about',
      'draft',
      ['It has a heading'],
      'A note.',
    ]);
  });

  it('writes a draft with flows to its own .md file', async () => {
    const { root, specsDir } = await folder();
    const written = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [flowDraft('/checkout')] });
    expect(written).toEqual([{ file: join('smokejumper', 'specs', 'checkout.md'), route: '/checkout', id: 'checkout', format: 'md' }]);
    expect(await readdir(specsDir)).toEqual(['checkout.md']);
    expect((await loadSpecs(specsDir, root)).specs[0]?.frontmatter.flows).toEqual([FLOW]);
  });

  it('follows format md for a draft without flows and format yaml for a draft with flows', async () => {
    const asMd = await folder();
    await writeDrafts({ ...asMd, baseURL: 'http://h', drafts: [draft('/about', 'http://h/about')], format: 'md' });
    expect(await readdir(asMd.specsDir)).toEqual(['about.md']);

    const asYaml = await folder();
    await writeDrafts({ ...asYaml, baseURL: 'http://h', drafts: [flowDraft('/checkout')], format: 'yaml' });
    expect(await readdir(asYaml.specsDir)).toEqual(['specs.yaml']);
    expect((await loadSpecs(asYaml.specsDir, asYaml.root)).specs[0]?.frontmatter.flows).toEqual([FLOW]);
  });

  it('gives an id that a .md file or a YAML entry already has the suffix -2, and leaves both untouched', async () => {
    const { root, specsDir } = await folder();
    await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [] }); // makes the folder
    const mine = MINE_MD;
    await writeFile(join(specsDir, 'about.md'), mine);
    const yaml = '# by a person\npricing:\n  route: /plans\n  purpose: Plans.\n  status: approved\n';
    await writeFile(join(specsDir, 'specs.yaml'), yaml);

    const written = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [draft('/about', 'http://h/about'), draft('/pricing', 'http://h/pricing')] });

    expect(written.map((w) => w.id)).toEqual(['about-2', 'pricing-2']);
    expect(await readFile(join(specsDir, 'about.md'), 'utf8')).toBe(mine);
    const after = await readFile(join(specsDir, 'specs.yaml'), 'utf8');
    expect(after).toContain('# by a person');
    expect(after.startsWith(`${legendText()}\n\n${yaml}`)).toBe(true); // the legend first, the 0.2 file's own lines byte for byte after it
    expect((await loadSpecs(specsDir, root)).specs.map((s) => s.id)).toEqual(['about', 'pricing', 'about-2', 'pricing-2']);
  });

  it('gives two drafts of one run two ids, in order', async () => {
    const { root, specsDir } = await folder();
    const written = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [draft('/about', 'http://h/about'), draft('/about/', 'http://h/about/')] });
    expect(written.map((w) => w.id)).toEqual(['about', 'about-2']);
    expect((await loadSpecs(specsDir, root)).specs.map((s) => [s.id, s.frontmatter.route])).toEqual([
      ['about', '/about'],
      ['about-2', '/about/'],
    ]);
  });

  it('shares one id space between a .md draft and a YAML draft of one run, and keeps the order of the drafts in the result', async () => {
    const { root, specsDir } = await folder();
    const written = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [flowDraft('/about'), draft('/about/', 'http://h/about/'), flowDraft('/team')] });
    expect(written.map((w) => [w.id, w.format, w.route])).toEqual([
      ['about', 'md', '/about'],
      ['about-2', 'yaml', '/about/'],
      ['team', 'md', '/team'],
    ]);
    expect((await readdir(specsDir)).sort()).toEqual(['about.md', 'specs.yaml', 'team.md']);
  });

  it('names the id from the redacted route, so a credential in a path parameter is not in a key', async () => {
    const { root, specsDir } = await folder();
    const route = '/seen;jsessionid=SECRET123';
    const written = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [draft(route, `http://h${route}`)] });
    expect(written[0]?.id).toBe('seen-jsessionid-redacted');
    expect(written[0]?.route).toBe(route);
    const text = await readFile(join(specsDir, 'specs.yaml'), 'utf8');
    expect(text.split('\n').find((l) => l.startsWith('seen'))).toBe('seen-jsessionid-redacted:');
  });

  it('writes nothing, not even the .md drafts, when specs.yaml cannot take the entries', async () => {
    const { root, specsDir } = await folder();
    await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [] });
    await writeFile(join(specsDir, 'specs.yaml'), '- not a mapping\n');
    await expect(writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [flowDraft('/checkout'), draft('/about', 'http://h/about')] })).rejects.toThrow(
      'a specs file must be a mapping of spec id to spec',
    );
    expect(await readdir(specsDir)).toEqual(['specs.yaml']);
    expect(await readFile(join(specsDir, 'specs.yaml'), 'utf8')).toBe('- not a mapping\n');
  });

  it('saving the same drafts twice adds a second entry only under a new id (D38: never overwrites)', async () => {
    const { root, specsDir } = await folder();
    const first = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [draft('/about', 'http://h/about')] });
    const firstText = await readFile(join(specsDir, 'specs.yaml'), 'utf8');
    const second = await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [draft('/about', 'http://h/about')] });
    const secondText = await readFile(join(specsDir, 'specs.yaml'), 'utf8');
    expect([first.map((w) => w.id), second.map((w) => w.id)]).toEqual([['about'], ['about-2']]);
    expect(secondText.startsWith(firstText)).toBe(true);
    expect(secondText.length).toBeGreaterThan(firstText.length);
    expect(secondText.split(LEGEND_BEGIN)).toHaveLength(2); // the legend is there once
  });

  describe('under a base path (D228 (4), D230)', () => {
    const baseURL = 'https://host.example/app';
    const urlsOf = async (specsDir: string, root: string) => (await loadSpecs(specsDir, root)).specs.map((s) => [s.frontmatter.route, s.frontmatter.url]);

    it('gives a route that carries the base path the url that is left of it, so a run loads the page where it was drafted', async () => {
      const { root, specsDir } = await folder();
      await writeDrafts({ specsDir, root, baseURL, drafts: [draft('/app/about/', 'https://host.example/app/about/')] });
      expect(await urlsOf(specsDir, root)).toEqual([['/app/about/', '/about/']]);
    });

    it('gives a dynamic route the concrete url under the base path, not the base path twice', async () => {
      const { root, specsDir } = await folder();
      await writeDrafts({ specsDir, root, baseURL, drafts: [draft('/app/products/[id]', 'https://host.example/app/products/[id]')] });
      expect(await urlsOf(specsDir, root)).toEqual([['/app/products/[id]', '/products/[id]']]);
    });

    it('gives a dynamic route packed under a base path the concrete url without the base path', async () => {
      const { root, specsDir } = await folder();
      await writeDrafts({ specsDir, root, baseURL, drafts: [draft('/app/products/[id]', 'https://host.example/app/products/7')] });
      const spec = (await loadSpecs(specsDir, root)).specs[0];
      expect([spec?.frontmatter.route, spec?.frontmatter.url]).toEqual(['/app/products/[id]', '/products/7']);
    });

    it('keeps the url of a dynamic route that does not carry the base path (the draft already holds its concrete path)', async () => {
      const { root, specsDir } = await folder();
      await writeDrafts({ specsDir, root, baseURL, drafts: [draft('/products/[id]', 'https://host.example/products/7?x=1')] });
      expect((await loadSpecs(specsDir, root)).specs[0]?.frontmatter.url).toBe('/products/7?x=1');
    });

    it('does not read a route that only shares the first letters of the base path as under it', async () => {
      const { root, specsDir } = await folder();
      await writeDrafts({ specsDir, root, baseURL, drafts: [draft('/apple', 'https://host.example/apple')] });
      expect((await loadSpecs(specsDir, root)).specs[0]?.frontmatter.url).toBeUndefined();
    });

    it('gives a .md draft the same url rule', async () => {
      const { root, specsDir } = await folder();
      await writeDrafts({ specsDir, root, baseURL, drafts: [{ route: '/app/about/', draft: draftFromPlannerOutput({ route: '/app/about/', url: 'https://host.example/app/about/' }, { ...OUTPUT, flows: [FLOW] }, 'N.') }] });
      expect(await readdir(specsDir)).toEqual(['app-about.md']);
      expect(await urlsOf(specsDir, root)).toEqual([['/app/about/', '/about/']]);
    });
  });
});

const DAY = '2026-12-19';
const CLAUDE = { harness: 'claude-code', model: 'claude-haiku-5-5' };
const skeleton = (route: string): DraftSpecResult => ({
  frontmatter: { route, purpose: 'The page', sources: [], flows: [], invariants: [], checks: {}, status: 'draft' },
  body: 'TODO: describe this page.',
  drafted: 'skeleton',
});
const withKeys = (made: DraftSpecResult, extra: Partial<DraftSpecResult['frontmatter']>): DraftSpecResult => ({ ...made, frontmatter: { ...made.frontmatter, ...extra } });

describe('the legend and the from: marks of a first draft (D351)', () => {
  const AI = `# from: ai (claude-code, ${DAY})`;

  it('a draft a model wrote is written with the legend and a from: ai mark on purpose, flows and invariants', async () => {
    const { root, specsDir } = await folder();
    await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [flowDraft('/checkout')], who: CLAUDE, day: DAY });
    expect(await readFile(join(specsDir, 'checkout.md'), 'utf8')).toBe(
      [
        '---',
        legendText(),
        'route: /checkout # from: plan',
        `purpose: The page. ${AI}`,
        'sources: []',
        'flows:',
        `  ${AI}`,
        '  - id: pick-plan',
        '    steps:',
        '      - Click Choose Pro',
        '    expect: shows "Checkout"',
        'invariants:',
        `  ${AI}`,
        '  - It has a heading',
        'checks: {}',
        'status: draft # from: plan',
        '---',
        '',
        'A note.',
        '',
      ].join('\n'),
    );
  });

  it('a skeleton draft marks its purpose from: plan skeleton and has no from: ai mark', async () => {
    const { root, specsDir } = await folder();
    await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [{ route: '/about', draft: skeleton('/about') }], format: 'md', who: null, day: DAY });
    const text = await readFile(join(specsDir, 'about.md'), 'utf8');
    expect(readMarks(text, 'md')).toEqual({ route: { source: 'plan' }, purpose: { source: 'plan skeleton' }, status: { source: 'plan' } });
    expect(text.replace(legendText(), '')).not.toContain('from: ai'); // the legend itself explains the word
  });

  it('two yaml drafts appended to a specs.yaml of 0.2 give one legend, marks on the two new entries and none on the old one', async () => {
    const { root, specsDir } = await folder();
    await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [], day: DAY }); // makes the folder
    const old = '# by a person\npricing:\n  route: /plans\n  purpose: Plans.\n  status: approved\n';
    await writeFile(join(specsDir, 'specs.yaml'), old);

    await writeDrafts({ specsDir, root, baseURL: 'http://h', drafts: [draft('/about', 'http://h/about'), draft('/team', 'http://h/team')], who: CLAUDE, day: DAY });

    const after = await readFile(join(specsDir, 'specs.yaml'), 'utf8');
    expect(after.split(LEGEND_BEGIN)).toHaveLength(2);
    expect(after.startsWith(`${legendText()}\n\n${old}`)).toBe(true); // the old entry's lines, byte for byte
    expect(readMarks(after, 'yaml', 'pricing')).toEqual({});
    for (const id of ['about', 'team']) {
      expect(readMarks(after, 'yaml', id)).toEqual({
        route: { source: 'plan' },
        purpose: { source: 'ai', detail: `claude-code, ${DAY}` },
        invariants: { source: 'ai', detail: `claude-code, ${DAY}` },
        status: { source: 'plan' },
      });
    }
  });

  it('a draft with its marks parses to the same spec as the draft without them', () => {
    const made = withKeys(flowDraft('/checkout').draft, { url: '/checkout?x=1', sources: ['src/app/checkout/**'], summary: 'Pays.', criticality: 'high', tags: ['billing'] });
    const marked = parseSpec(draftText('http://h', '/checkout', made, CLAUDE, DAY), '/s/checkout.md', '/s').spec;
    const plain = parseSpec(serializeSpec(made.frontmatter, made.body), '/s/checkout.md', '/s').spec;
    expect([marked.frontmatter, marked.body]).toEqual([plain.frontmatter, plain.body]);
    expect(marked.frontmatter.tags).toEqual(['billing']);
  });

  it('a long harness name is cut before the day, so the mark still names the day', () => {
    const text = draftText('http://h', '/checkout', flowDraft('/checkout').draft, { harness: 'h'.repeat(100) }, DAY);
    const detail = readMarks(text, 'md').purpose?.detail ?? '';
    expect([detail.endsWith(`, ${DAY}`), detail.length]).toEqual([true, 50 + `, ${DAY}`.length]);
  });

  it('a hostile name cannot end the comment or start a key', () => {
    const text = draftText('http://h', '/checkout', flowDraft('/checkout').draft, { harness: 'x\nstatus: approved # (y)' }, DAY);
    const spec = parseSpec(text, '/s/checkout.md', '/s').spec;
    expect(spec.frontmatter.status).toBe('draft');
    expect(readMarks(text, 'md').purpose).toEqual({ source: 'ai', detail: `x status: approved y, ${DAY}` });
  });

  describe('draftMarks', () => {
    const full = withKeys(flowDraft('/checkout').draft, { url: '/c', sources: ['a/**'], summary: 'S.', criticality: 'low', tags: ['t1'] });
    const ai = { source: 'ai', detail: `claude-code, ${DAY}` };

    it('marks a model draft: route, url, sources and status by plan, every field the model wrote by ai', () => {
      expect(draftMarks(full, CLAUDE, DAY)).toEqual({
        route: { source: 'plan' },
        url: { source: 'plan' },
        purpose: ai,
        summary: ai,
        criticality: ai,
        tags: ai,
        sources: { source: 'plan' },
        flows: ai,
        invariants: ai,
        status: { source: 'plan' },
      });
    });

    it('leaves out the keys a draft does not have: no url, no sources, empty flows, invariants and tags', () => {
      const bare = withKeys(draft('/a', 'http://h/a').draft, { invariants: [], tags: [] });
      expect(draftMarks(bare, CLAUDE, DAY)).toEqual({ route: { source: 'plan' }, purpose: ai, status: { source: 'plan' } });
    });

    it.each([
      ['the harness when there is one', CLAUDE, `claude-code, ${DAY}`],
      ['the model with no harness', { model: 'claude-haiku-5-5' }, `claude-haiku-5-5, ${DAY}`],
      ['"an agent" with neither', {}, `an agent, ${DAY}`],
      ['"the planner model" with no name given', null, `the planner model, ${DAY}`],
    ])('names %s in the detail', (_name, who, detail) => {
      expect(draftMarks(draft('/a', 'http://h/a').draft, who, DAY).purpose).toEqual({ source: 'ai', detail });
    });

    it('marks the purpose of a skeleton plan skeleton and nothing else ai', () => {
      expect(draftMarks(skeleton('/a'), CLAUDE, DAY)).toEqual({ route: { source: 'plan' }, purpose: { source: 'plan skeleton' }, status: { source: 'plan' } });
    });
  });
});

describe('draftFormat and draftLabel', () => {
  it('picks md for a draft with flows and yaml for one without, unless a format is given', () => {
    const plain = draft('/a', 'http://h/a').draft;
    const flows = flowDraft('/a').draft;
    expect([draftFormat(plain), draftFormat(flows), draftFormat(plain, 'md'), draftFormat(flows, 'yaml')]).toEqual(['yaml', 'md', 'md', 'yaml']);
  });

  it('labels a .md draft by its file and a YAML draft by its id in the file', () => {
    expect(draftLabel({ file: 'x/contact.md', route: '/contact', id: 'contact', format: 'md' })).toBe('x/contact.md');
    expect(draftLabel({ file: 'x/specs.yaml', route: '/pricing', id: 'pricing', format: 'yaml' })).toBe('pricing in x/specs.yaml');
  });
});

describe('commitSpecsYaml', () => {
  async function setup() {
    const dir = await makeTempDir('sj-commit-');
    return { dir, file: join(dir, 'specs.yaml') };
  }

  it('replaces the file when it still holds what was read, and leaves no temp file', async () => {
    const { dir, file } = await setup();
    await writeFile(file, 'a: 1\n');
    await commitSpecsYaml(await readSpecsYaml(file), 'b: 2\n');
    expect([await readFile(file, 'utf8'), await readdir(dir)]).toEqual(['b: 2\n', ['specs.yaml']]);
  });

  it('creates the file when it did not exist at the read', async () => {
    const { dir, file } = await setup();
    const snapshot = await readSpecsYaml(file);
    expect([snapshot.text, snapshot.sha256]).toEqual([null, null]);
    await commitSpecsYaml(snapshot, 'b: 2\n');
    expect([await readFile(file, 'utf8'), await readdir(dir)]).toEqual(['b: 2\n', ['specs.yaml']]);
  });

  it('throws SpecsFileChangedError and writes nothing when the file changed after the read', async () => {
    const { dir, file } = await setup();
    await writeFile(file, 'a: 1\n');
    const snapshot = await readSpecsYaml(file);
    await writeFile(file, 'a: 1\nother: 2\n'); // another process
    const failure = await commitSpecsYaml(snapshot, 'b: 2\n').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(SpecsFileChangedError);
    expect((failure as Error).message).toBe(`${file} changed while smokejumper was writing to it; nothing was written. Run the command again.`);
    expect([await readFile(file, 'utf8'), await readdir(dir)]).toEqual(['a: 1\nother: 2\n', ['specs.yaml']]);
  });

  it('throws when the file was absent at the read and exists at the commit', async () => {
    const { dir, file } = await setup();
    const snapshot = await readSpecsYaml(file);
    await writeFile(file, 'other: 2\n');
    await expect(commitSpecsYaml(snapshot, 'b: 2\n')).rejects.toBeInstanceOf(SpecsFileChangedError);
    expect([await readFile(file, 'utf8'), await readdir(dir)]).toEqual(['other: 2\n', ['specs.yaml']]);
  });

  it('throws when the file existed at the read and is gone at the commit', async () => {
    const { dir, file } = await setup();
    await writeFile(file, 'a: 1\n');
    const snapshot = await readSpecsYaml(file);
    const { rm } = await import('node:fs/promises');
    await rm(file);
    await expect(commitSpecsYaml(snapshot, 'b: 2\n')).rejects.toBeInstanceOf(SpecsFileChangedError);
    expect(await readdir(dir)).toEqual([]);
  });
});
