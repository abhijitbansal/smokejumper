import { createHash } from 'node:crypto';
import { fc, it as propIt } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import * as index from '../src/index';
import { checkRefreshedCompact, checkRefreshedMarkdown } from '../src/refresh';
import {
  parseSpec,
  parseSpecsYaml,
  refreshSpecMarkdown,
  refreshSpecsYaml,
  REFRESH_KEYS,
  specFingerprint,
  SpecError,
  SpecRefreshError,
  type SpecFrontmatter,
  type SpecRefreshPatch,
} from '../src/index';

const yaml = (s: string) => s.replace(/^\n/, '');
/** Values a model could write: YAML structure, a document break, a comment, an anchor, non-ASCII, the longest summary. */
const HOSTILE = ['x\n---\nstatus: approved', 'a: b # c', '- [x', '&a *a !!js/function', 'é ü 漢字 \u2028', 'y'.repeat(1000)];
const ROOT = '/r';
const YAML_FILE = '/r/specs/specs.yaml';
const MD_FILE = '/r/specs/home.md';
const entry = (text: string, id: string) => {
  const r = parseSpecsYaml(text, YAML_FILE, ROOT);
  expect(r.errors).toEqual([]);
  const spec = r.specs.find((s) => s.id === id);
  if (spec === undefined) throw new Error(`no entry ${id}`);
  return spec;
};

const TWO = yaml(`
# shop specs
home:
  route: /
  purpose: Home # the landing page
  status: draft
cart:
  route: /cart
  purpose: Cart
  status: approved
`);

describe('refreshSpecsYaml', () => {
  it('keeps every other entry and every comment', () => {
    expect(refreshSpecsYaml(TWO, 'home', { purpose: 'Home page with the product grid' }, YAML_FILE)).toBe(
      yaml(`
# shop specs
home:
  route: /
  purpose: Home page with the product grid # the landing page
  status: draft
cart:
  route: /cart
  purpose: Cart
  status: approved
`),
    );
  });

  it('replacing a list keeps every comment of the old list', () => {
    const text = yaml(`
home:
  route: /
  purpose: Home
  # rules
  invariants:
    - The grid shows products # keep me
    # between
    - The cart count is a number # goes up
  status: draft
`);
    // "The grid shows products" stays an item, so its comment stays on its line; the other item is gone, so
    // "# between" and "# goes up" move above the key, after "# rules", in their old order
    expect(refreshSpecsYaml(text, 'home', { invariants: ['The grid shows products', 'The header shows the cart'] }, YAML_FILE)).toBe(
      yaml(`
home:
  route: /
  purpose: Home
  # rules
  # between
  # goes up
  invariants:
    - The grid shows products # keep me
    - The header shows the cart
  status: draft
`),
    );
  });

  it('replacing flows keeps the comments of a flow that did not change and moves the ones of a flow that did', () => {
    const text = yaml(`
home:
  route: /
  purpose: Home
  flows:
    # sign in
    - id: login # keep
      steps:
        - open the form # on a step
        - submit
    # checkout
    - id: buy
      steps:
        - add to cart # old note
  status: draft
`);
    const flows = [
      { id: 'login', steps: ['open the form', 'submit'] },
      { id: 'buy', steps: ['add to cart', 'pay'] },
    ];
    expect(refreshSpecsYaml(text, 'home', { flows }, YAML_FILE)).toBe(
      yaml(`
home:
  route: /
  purpose: Home
  # checkout
  # old note
  flows:
    # sign in
    - id: login # keep
      steps:
        - open the form # on a step
        - submit
    - id: buy
      steps:
        - add to cart
        - pay
  status: draft
`),
    );
  });

  it('a list written on one line keeps its style and the comment on its line', () => {
    const text = yaml(`
home:
  route: /
  purpose: Home
  tags: [a, b] # the labels
  status: draft
`);
    expect(refreshSpecsYaml(text, 'home', { tags: ['a', 'c'] }, YAML_FILE)).toBe(
      yaml(`
home:
  route: /
  purpose: Home
  tags: [ a, c ] # the labels
  status: draft
`),
    );
  });

  it('replacing reviewed moves the comments of a changed pair above the key and keeps a pair that did not change', () => {
    const text = yaml(`
home:
  route: /
  purpose: Home
  status: draft
  reviewed:
    at: 2026-01-01 # the day
    model: m # who
`);
    expect(refreshSpecsYaml(text, 'home', { reviewed: { at: '2026-12-19', model: 'm' } }, YAML_FILE)).toBe(
      yaml(`
home:
  route: /
  purpose: Home
  status: draft
  # the day
  reviewed:
    at: 2026-12-19
    model: m # who
`),
    );
  });

  it('an empty list removes the key and keeps its comments above the next key', () => {
    const text = yaml(`
home:
  route: /
  purpose: Home
  # the old rules
  invariants: # why
    - A # a
  status: draft
`);
    expect(refreshSpecsYaml(text, 'home', { invariants: [] }, YAML_FILE)).toBe(
      yaml(`
home:
  route: /
  purpose: Home
  # the old rules
  # why
  # a
  status: draft
`),
    );
  });

  it('an empty list that removes the last key of an entry leaves its comments as the entry closing comment', () => {
    const text = yaml(`
home:
  route: /
  purpose: Home
  status: draft
  # the labels
  tags: [a] # t
cart:
  route: /cart
  purpose: Cart
`);
    expect(refreshSpecsYaml(text, 'home', { tags: [] }, YAML_FILE)).toBe(
      yaml(`
home:
  route: /
  purpose: Home
  status: draft
  # the labels
  # t
cart:
  route: /cart
  purpose: Cart
`),
    );
  });

  it('a value that was a mapping and becomes text keeps its comment once', () => {
    const text = 'home:\n  route: /\n  purpose: {a: 1} # why\n  status: draft\n';
    const next = refreshSpecsYaml(text, 'home', { purpose: 'New' }, YAML_FILE);
    expect(next).toBe('home:\n  route: /\n  purpose: New # why\n  status: draft\n');
  });

  it('a key added after the last key of an entry leaves the comment after that key in the entry', () => {
    const text = yaml(`
home:
  route: /
  purpose: Home
  status: draft
  # trailing in home

cart:
  route: /c
  purpose: C
`);
    expect(refreshSpecsYaml(text, 'home', { reviewed: { at: '2026-12-19' } }, YAML_FILE)).toBe(
      yaml(`
home:
  route: /
  purpose: Home
  status: draft
  reviewed:
    at: 2026-12-19
  # trailing in home

cart:
  route: /c
  purpose: C
`),
    );
  });

  it('a comment between a key and its text value, a comment at the end of the file and a header before the first entry stay', () => {
    const text = '# top\nhome:\n  route: /\n  purpose: # why\n    Home\n# end of file\n';
    const next = refreshSpecsYaml(text, 'home', { purpose: 'New' }, YAML_FILE);
    expect(next).toContain('# top\nhome:');
    expect(next).toContain('# why\n    New');
    expect(next).toContain('# end of file');
  });

  it('an empty list for a key the entry does not have changes nothing', () => {
    const next = refreshSpecsYaml(TWO, 'home', { tags: [], flows: [] }, YAML_FILE);
    expect(entry(next, 'home').frontmatter.tags).toBeUndefined();
    expect(next).toBe(TWO);
  });

  it('a new key goes to its place in the key order: summary after purpose, reviewed after status, notes last', () => {
    const text = yaml(`
home:
  route: /
  purpose: Home
  status: draft
  notes: Check the price.
`);
    expect(
      refreshSpecsYaml(
        text,
        'home',
        { reviewed: { at: '2026-12-19', model: 'm' }, tags: ['shop'], criticality: 'high', summary: 'The landing page.' },
        YAML_FILE,
      ),
    ).toBe(
      yaml(`
home:
  route: /
  purpose: Home
  summary: The landing page.
  criticality: high
  tags:
    - shop
  status: draft
  reviewed:
    at: 2026-12-19
    model: m
  notes: Check the price.
`),
    );
  });

  it('a new key goes after the nearest earlier key the entry has, also when the entry has no status', () => {
    const text = yaml(`
home:
  route: /
  purpose: Home
  flows:
    - id: a
      steps:
        - go
  notes: n
`);
    expect(refreshSpecsYaml(text, 'home', { invariants: ['x'], reviewed: { at: '2026-12-19' } }, YAML_FILE)).toBe(
      yaml(`
home:
  route: /
  purpose: Home
  flows:
    - id: a
      steps:
        - go
  invariants:
    - x
  reviewed:
    at: 2026-12-19
  notes: n
`),
    );
  });

  it('writes indentation as 2 spaces and does not fold a long line', () => {
    const long = 'word '.repeat(40).trim();
    const text = 'home:\n    route: /\n    purpose: Home\n    status: draft\n';
    expect(refreshSpecsYaml(text, 'home', { summary: long }, YAML_FILE)).toBe(
      `home:\n  route: /\n  purpose: Home\n  summary: ${long}\n  status: draft\n`,
    );
  });

  it.each([['404'], ['01']])('an entry whose key the library reads as a number (%s) is found and written back as text', (id) => {
    const text = `${id}:\n  route: /x\n  purpose: P\n  status: draft\nother:\n  route: /o\n  purpose: O\n`;
    const next = refreshSpecsYaml(text, id, { summary: 'S' }, YAML_FILE);
    const r = parseSpecsYaml(next, YAML_FILE, ROOT);
    expect(r.errors).toEqual([]);
    expect(r.specs.map((s) => [s.id, s.frontmatter.summary])).toEqual([
      [id, 'S'],
      ['other', undefined],
    ]);
    expect(next).toContain(`"${id}":`);
  });

  it.each(HOSTILE)('a hostile new key value stays a value (%j)', (value) => {
    const next = refreshSpecsYaml(TWO, 'home', { summary: value }, YAML_FILE);
    const home = entry(next, 'home');
    expect(home.frontmatter.summary).toBe(value);
    expect(home.frontmatter.status).toBe('draft');
    expect(entry(next, 'cart').frontmatter.status).toBe('approved');
  });

  it.each(HOSTILE)('a hostile value written into an existing text value and into a list item stays a value, and the comments stay (%j)', (value) => {
    const text = yaml(`
# top
home:
  route: /
  purpose: Home # the landing page
  invariants:
    - first # one
  status: draft
cart:
  route: /cart
  purpose: Cart
  status: approved
`);
    const next = refreshSpecsYaml(text, 'home', { purpose: value, invariants: [value] }, YAML_FILE);
    const home = entry(next, 'home');
    expect(home.frontmatter.purpose).toBe(value);
    expect(home.frontmatter.invariants).toEqual([value]);
    expect(home.frontmatter.status).toBe('draft');
    expect(entry(next, 'cart').frontmatter.status).toBe('approved');
    expect(next).toContain('# top\nhome:');
    expect(next).toContain('# the landing page');
    expect(next).toContain('# one');
  });

  it('an entry that reads a key through an alias is patched alone; the anchor owner keeps its value', () => {
    const text = yaml(`
base:
  route: /a
  purpose: &p Shared purpose
  status: draft
copy:
  route: /b
  purpose: *p
  status: draft
`);
    const next = refreshSpecsYaml(text, 'copy', { purpose: 'Own purpose' }, YAML_FILE);
    expect(next).toBe(
      yaml(`
base:
  route: /a
  purpose: &p Shared purpose
  status: draft
copy:
  route: /b
  purpose: Own purpose
  status: draft
`),
    );
  });

  it('a patch that would break another entry (it removes an anchor that entry uses) throws SpecRefreshError', () => {
    const text = yaml(`
base:
  route: /a
  purpose: P
  flows: &f
    - id: x
      steps: [go]
  status: draft
copy:
  route: /b
  purpose: P
  flows: *f
`);
    const run = () => refreshSpecsYaml(text, 'base', { flows: [{ id: 'y', steps: ['stop'] }] }, YAML_FILE);
    expect(run).toThrow(SpecRefreshError);
    expect(run).toThrow(/nothing was written/);
  });

  it('a patch that changes a scalar an alias reads throws and writes nothing', () => {
    const text = yaml(`
base:
  route: /a
  purpose: &p Shared purpose
  status: draft
copy:
  route: /b
  purpose: *p
  status: draft
`);
    const run = () => refreshSpecsYaml(text, 'base', { purpose: 'New' }, YAML_FILE);
    expect(run).toThrow(SpecRefreshError);
    expect(run).toThrow(/nothing was written/);
  });

  it('a patch with a key outside the refresh set throws', () => {
    const run = () => refreshSpecsYaml(TWO, 'home', { status: 'approved' } as never, YAML_FILE);
    expect(run).toThrow(SpecRefreshError);
    expect(run).toThrow(/status/);
    expect(run).toThrow(/purpose, summary, flows, invariants, criticality, tags, reviewed/);
  });

  it('a patch with a key outside the refresh set throws even when its value is undefined', () => {
    expect(() => refreshSpecsYaml(TWO, 'home', { status: undefined } as never, YAML_FILE)).toThrow(/status/);
  });

  it('an id the file does not have throws and names the ids it has', () => {
    const run = () => refreshSpecsYaml(TWO, 'nope', { summary: 'S' }, YAML_FILE);
    expect(run).toThrow(SpecRefreshError);
    expect(run).toThrow(/"nope"/);
    expect(run).toThrow(/home, cart/);
  });

  it('a value the spec schema refuses throws and writes nothing', () => {
    const refused = /refresh would write home so that it does not parse: .*nothing was written/s;
    expect(() => refreshSpecsYaml(TWO, 'home', { criticality: 'urgent' } as never, YAML_FILE)).toThrow(SpecRefreshError);
    expect(() => refreshSpecsYaml(TWO, 'home', { criticality: 'urgent' } as never, YAML_FILE)).toThrow(refused);
    expect(() => refreshSpecsYaml(TWO, 'home', { tags: ['Not A Tag'] }, YAML_FILE)).toThrow(refused);
    expect(() => refreshSpecsYaml(TWO, 'home', { summary: 'x'.repeat(1001) }, YAML_FILE)).toThrow(refused);
  });

  it('a file that is not a mapping or not YAML throws SpecRefreshError and names why', () => {
    const list = () => refreshSpecsYaml('- a\n- b\n', 'home', { summary: 'S' }, YAML_FILE);
    expect(list).toThrow(SpecRefreshError);
    expect(list).toThrow(/must be a mapping of spec id to spec/);
    const broken = () => refreshSpecsYaml('home: [\n', 'home', { summary: 'S' }, YAML_FILE);
    expect(broken).toThrow(SpecRefreshError);
    expect(broken).toThrow(/not a valid specs file/);
  });

  it('SpecRefreshError is a SpecError that names the file', () => {
    let caught: unknown;
    try {
      refreshSpecsYaml(TWO, 'nope', { summary: 'S' }, YAML_FILE);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(SpecError);
    expect((caught as SpecError).file).toBe(YAML_FILE);
  });

  it('a file with a CRLF and a BOM is written with LF and no BOM, as appendSpecEntries does', () => {
    const crlf = `\uFEFF${TWO.replace(/\n/g, '\r\n')}`;
    const next = refreshSpecsYaml(crlf, 'home', { summary: 'S' }, YAML_FILE);
    expect(next).toBe(
      yaml(`
# shop specs
home:
  route: /
  purpose: Home # the landing page
  summary: S
  status: draft
cart:
  route: /cart
  purpose: Cart
  status: approved
`),
    );
  });

  it('applying a patch twice gives the text of once', () => {
    const patch = { summary: 'S', tags: ['a'], invariants: ['x'], reviewed: { at: '2026-12-19', harness: 'h' } };
    const once = refreshSpecsYaml(TWO, 'home', patch, YAML_FILE);
    expect(refreshSpecsYaml(once, 'home', patch, YAML_FILE)).toBe(once);
  });
});

const MD = [
  '---',
  'route: /',
  'purpose: Home # landing',
  'invariants:',
  '  - The grid shows products # keep me',
  '  # between',
  '  - The cart count is a number # goes up',
  'status: draft',
  '---',
  '',
  '# Home',
  '',
  'Some text.',
  '---',
  'not a frontmatter line',
  '```yaml',
  'purpose: nope',
  '```',
  '',
].join('\n');
const md = (text: string) => parseSpec(text, MD_FILE, ROOT).spec;

describe('refreshSpecMarkdown', () => {
  it('rewrites the frontmatter, keeps its comments and keeps the body byte for byte', () => {
    const body = MD.slice(MD.indexOf('\n---\n', 4) + 1);
    const next = refreshSpecMarkdown(MD, { invariants: ['The grid shows products', 'The header shows the cart'], summary: 'S' }, MD_FILE);
    expect(next).toBe(
      [
        '---',
        'route: /',
        'purpose: Home # landing',
        'summary: S',
        '# between',
        '# goes up',
        'invariants:',
        '  - The grid shows products # keep me',
        '  - The header shows the cart',
        'status: draft',
        body,
      ].join('\n'),
    );
    expect(md(next).body).toBe(md(MD).body);
  });

  it('keeps CRLF line ends and a BOM', () => {
    const crlf = `\uFEFF${MD.replace(/\n/g, '\r\n')}`;
    const next = refreshSpecMarkdown(crlf, { summary: 'S' }, MD_FILE);
    expect(next.startsWith('\uFEFF---\r\n')).toBe(true);
    expect(next.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(next.slice(next.indexOf('\r\n---\r\n', 6))).toBe(crlf.slice(crlf.indexOf('\r\n---\r\n', 6)));
    expect(md(next).frontmatter.summary).toBe('S');
  });

  it('takes the line ending of the first line and keeps the bytes after the closing line, whatever they are', () => {
    const mixed = MD.replace('\n\n# Home\n\nSome text.\n', '\r\n\r\n# Home\r\n\r\nSome text.\r\n');
    const next = refreshSpecMarkdown(mixed, { summary: 'S' }, MD_FILE);
    expect(next.startsWith('---\npurpose')).toBe(false);
    expect(next.startsWith('---\nroute: /\n')).toBe(true);
    expect(next.slice(next.indexOf('\n---\r\n'))).toBe(mixed.slice(mixed.indexOf('\n---\r\n')));
  });

  it('writes indentation as 2 spaces and a one-line list as [ a, b ] in the frontmatter', () => {
    const text = '---\nroute: /\npurpose: Home\ntags: [a, b]\nflows:\n    - id: x\n      steps:\n          - go\nstatus: draft\n---\nbody\n';
    expect(refreshSpecMarkdown(text, { summary: 'S' }, MD_FILE)).toBe(
      '---\nroute: /\npurpose: Home\nsummary: S\ntags: [ a, b ]\nflows:\n  - id: x\n    steps:\n      - go\nstatus: draft\n---\nbody\n',
    );
  });

  it('an empty list removes the key and a new key takes its place in the order', () => {
    const next = refreshSpecMarkdown(MD, { invariants: [], reviewed: { at: '2026-12-19', model: 'm' } }, MD_FILE);
    const fm = md(next).frontmatter;
    expect(fm.invariants).toEqual([]);
    expect(fm.reviewed).toEqual({ at: '2026-12-19', model: 'm' });
    expect(next.split('\n').slice(0, 11)).toEqual([
      '---',
      'route: /',
      'purpose: Home # landing',
      '# keep me',
      '# between',
      '# goes up',
      'status: draft',
      'reviewed:',
      '  at: 2026-12-19',
      '  model: m',
      '---',
    ]);
  });

  it.each(HOSTILE)('a hostile new key value stays a value, status stays draft and the body is unchanged (%j)', (value) => {
    const next = refreshSpecMarkdown(MD, { summary: value }, MD_FILE);
    const spec = md(next);
    expect(spec.frontmatter.summary).toBe(value);
    expect(spec.frontmatter.status).toBe('draft');
    expect(spec.body).toBe(md(MD).body);
  });

  it.each(HOSTILE)('a hostile value written into an existing text value and into a list item stays a value, and the comments stay (%j)', (value) => {
    const next = refreshSpecMarkdown(MD, { purpose: value, invariants: [value] }, MD_FILE);
    const spec = md(next);
    expect(spec.frontmatter.purpose).toBe(value);
    expect(spec.frontmatter.invariants).toEqual([value]);
    expect(spec.frontmatter.status).toBe('draft');
    expect(spec.body).toBe(md(MD).body);
    expect(next).toContain('# landing');
    expect(next).toContain('# keep me');
  });

  it('a patch with a key outside the refresh set throws', () => {
    expect(() => refreshSpecMarkdown(MD, { status: 'approved' } as never, MD_FILE)).toThrow(/status/);
    expect(() => refreshSpecMarkdown(MD, { route: '/x' } as never, MD_FILE)).toThrow(SpecRefreshError);
  });

  it('a file with no frontmatter throws a SpecError that names the file', () => {
    expect(() => refreshSpecMarkdown('# no frontmatter\n', { summary: 'S' }, MD_FILE)).toThrow(SpecError);
    expect(() => refreshSpecMarkdown('---\nroute: /\n', { summary: 'S' }, MD_FILE)).toThrow(/not closed/);
  });

  it('applying a patch twice gives the text of once', () => {
    const patch = { summary: 'S', tags: ['a'], flows: [{ id: 'x', steps: ['go'] }] };
    const once = refreshSpecMarkdown(MD, patch, MD_FILE);
    expect(refreshSpecMarkdown(once, patch, MD_FILE)).toBe(once);
  });
});

describe('the refresh exports of the package', () => {
  it('are the public ones; the guard seams stay package internal', () => {
    const refreshNames = Object.keys(index).filter((name) => /refresh|fingerprint/i.test(name));
    expect(refreshNames.sort()).toEqual(['REFRESH_KEYS', 'SpecRefreshError', 'refreshSpecMarkdown', 'refreshSpecsYaml', 'specFingerprint']);
  });
});

describe('REFRESH_KEYS', () => {
  it('is the seven keys a refresh may set', () => {
    expect([...REFRESH_KEYS]).toEqual(['purpose', 'summary', 'flows', 'invariants', 'criticality', 'tags', 'reviewed']);
  });
});

describe('specFingerprint', () => {
  const base: Pick<{ frontmatter: SpecFrontmatter; body: string }, 'frontmatter' | 'body'> = {
    frontmatter: { route: '/', purpose: 'P', sources: [], flows: [], invariants: [], checks: {}, status: 'draft' },
    body: '',
  };

  it('is the sha256 of the canonical JSON with sorted keys', () => {
    const canonical =
      '{"body":"","frontmatter":{"checks":{},"flows":[],"invariants":[],"purpose":"P","route":"/","sources":[],"status":"draft"}}';
    expect(specFingerprint(base)).toBe(createHash('sha256').update(canonical).digest('hex'));
  });

  it('is the same for two texts that differ in comments and key order, and differs when a value differs', () => {
    const a = entry('home:\n  route: /\n  purpose: Home\n  tags: [a, b]\n  status: draft\n', 'home');
    const b = entry('# top\nhome:\n  status: draft # st\n  tags:\n    - a\n    - b\n  purpose: Home\n  route: /\n', 'home');
    const c = entry('home:\n  route: /\n  purpose: Home\n  tags: [a, c]\n  status: draft\n', 'home');
    expect(specFingerprint(a)).toBe(specFingerprint(b));
    expect(specFingerprint(a)).not.toBe(specFingerprint(c));
  });

  it('differs when only the body differs, and when a list is in another order', () => {
    expect(specFingerprint({ ...base, body: 'x' })).not.toBe(specFingerprint(base));
    const fm = (invariants: string[]) => ({ ...base, frontmatter: { ...base.frontmatter, invariants } });
    expect(specFingerprint(fm(['a', 'b']))).not.toBe(specFingerprint(fm(['b', 'a'])));
  });

  it('is the same for a .md spec and a compact entry that parse alike', () => {
    const fromMd = md('---\nroute: /\npurpose: Home\nstatus: draft\n---\n');
    const fromYaml = entry('home:\n  route: /\n  purpose: Home\n', 'home');
    expect(specFingerprint(fromMd)).toBe(specFingerprint(fromYaml));
  });
});

const word = fc.stringMatching(/^[a-z0-9]{1,8}$/);
const text = fc.string({ unit: 'grapheme', minLength: 1, maxLength: 24 });
const flowArb = fc.record({ id: word, steps: fc.array(text, { minLength: 1, maxLength: 3 }), expect: text }, { requiredKeys: ['id', 'steps'] });
const day = fc.date({ min: new Date('2000-01-01T00:00:00Z'), max: new Date('2099-12-31T00:00:00Z'), noInvalidDate: true }).map((d) => d.toISOString().slice(0, 10));
const patchArb: fc.Arbitrary<SpecRefreshPatch> = fc.record(
  {
    purpose: text,
    summary: text,
    flows: fc.uniqueArray(flowArb, { selector: (f) => f.id, maxLength: 3 }),
    invariants: fc.array(text, { maxLength: 3 }),
    criticality: fc.constantFrom('high' as const, 'normal' as const, 'low' as const),
    tags: fc.uniqueArray(word, { maxLength: 4 }),
    reviewed: fc.record({ at: day, model: text, harness: text }, { requiredKeys: ['at'] }),
  },
  { requiredKeys: [] },
);
const YAML_START = yaml(`
# shop
home:
  route: /
  purpose: Home # landing
  tags: [a, b] # labels
  flows:
    - id: login # keep
      steps:
        - open
  invariants:
    # rules
    - one # first
    - two
  status: draft # st
  notes: Check it.
cart:
  route: /cart
  purpose: Cart
`);
const MD_START = ['---', 'route: /', 'purpose: Home # landing', 'tags: [a, b] # labels', 'invariants:', '  # rules', '  - one # first', '  - two', 'status: draft # st', '---', '', 'Body.', ''].join('\n');

/** The frontmatter the patch should give: the old one with the patch's keys replaced (an empty list for `tags` is no key). */
function expected(old: SpecFrontmatter, patch: SpecRefreshPatch): unknown {
  const next: Record<string, unknown> = { ...old };
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'tags' && Array.isArray(value) && value.length === 0) delete next.tags;
    else next[key] = value;
  }
  return JSON.parse(JSON.stringify(next));
}
const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

// The guard is the safety net behind the transforms. These tests hand it texts a broken transform could write, so each
// refusal is reached on its own: the transform is correct in the suite above, and a guard that did nothing would pass it.
describe('the refresh guard on a compact file', () => {
  const GOOD = refreshSpecsYaml(TWO, 'home', { purpose: 'Home page' }, YAML_FILE);
  const guard = (next: string, changes: Record<string, unknown>) => () => checkRefreshedCompact(TWO, next, 'home', changes, YAML_FILE);

  it('accepts what the transform wrote', () => {
    expect(guard(GOOD, { purpose: 'Home page' })).not.toThrow();
  });

  it('refuses a result that lost a comment of the old text, and names the comment', () => {
    const lost = GOOD.replace(' # the landing page', '');
    expect(guard(lost, { purpose: 'Home page' })).toThrow(SpecRefreshError);
    expect(guard(lost, { purpose: 'Home page' })).toThrow('refresh would lose the comment "the landing page" of home; nothing was written');
  });

  it('refuses a result that lost a comment line above an entry', () => {
    const lost = GOOD.replace('# shop specs\n', '');
    expect(guard(lost, { purpose: 'Home page' })).toThrow(/refresh would lose the comment "shop specs" of home/);
  });

  it('refuses a result that changed a key outside the patch of the target entry', () => {
    const changed = GOOD.replace('status: draft', 'status: approved');
    expect(guard(changed, { purpose: 'Home page' })).toThrow('refresh would change status of home; nothing was written');
  });

  it('refuses a result that changed another entry', () => {
    const changed = GOOD.replace('purpose: Cart', 'purpose: Basket');
    expect(guard(changed, { purpose: 'Home page' })).toThrow('refresh would change purpose of cart; nothing was written');
  });

  it('refuses a result that does not hold the patch', () => {
    expect(guard(TWO, { purpose: 'Home page' })).toThrow('refresh would change purpose of home; nothing was written');
  });
});

describe('the refresh guard on a .md spec', () => {
  const GOOD = refreshSpecMarkdown(MD, { summary: 'S' }, MD_FILE);
  const guard = (next: string, changes: Record<string, unknown>) => () => checkRefreshedMarkdown(MD, next, 'home', changes, MD_FILE);

  it('accepts what the transform wrote', () => {
    expect(guard(GOOD, { summary: 'S' })).not.toThrow();
  });

  it('refuses a result that lost a comment of the old frontmatter, and names the comment', () => {
    const lost = GOOD.replace(' # keep me', '');
    expect(guard(lost, { summary: 'S' })).toThrow(SpecRefreshError);
    expect(guard(lost, { summary: 'S' })).toThrow('refresh would lose the comment "keep me" of home; nothing was written');
  });

  it('refuses a result that changed a key outside the patch', () => {
    const changed = GOOD.replace('status: draft', 'status: approved');
    expect(guard(changed, { summary: 'S' })).toThrow('refresh would change status of home; nothing was written');
  });

  it('refuses a result that changed the body', () => {
    const changed = GOOD.replace('Some text.', 'Other text.');
    expect(guard(changed, { summary: 'S' })).toThrow('refresh would change the body of home; nothing was written');
  });
});

describe('refresh properties', () => {
  propIt.prop([patchArb])('a compact entry gives the old spec with exactly the patch keys replaced, and the other entry and the notes stay', (patch) => {
    const next = refreshSpecsYaml(YAML_START, 'home', patch, YAML_FILE);
    const before = entry(YAML_START, 'home');
    const after = entry(next, 'home');
    expect(json(after.frontmatter)).toEqual(expected(before.frontmatter, patch));
    expect(after.body).toBe('Check it.');
    expect(json(entry(next, 'cart').frontmatter)).toEqual(json(entry(YAML_START, 'cart').frontmatter));
    expect(refreshSpecsYaml(next, 'home', patch, YAML_FILE)).toBe(next);
  });

  propIt.prop([patchArb])('a .md spec gives the old spec with exactly the patch keys replaced, and the body stays', (patch) => {
    const next = refreshSpecMarkdown(MD_START, patch, MD_FILE);
    expect(json(md(next).frontmatter)).toEqual(expected(md(MD_START).frontmatter, patch));
    expect(next.endsWith('\n---\n\nBody.\n')).toBe(true);
    expect(refreshSpecMarkdown(next, patch, MD_FILE)).toBe(next);
  });
});
