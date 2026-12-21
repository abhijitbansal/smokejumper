import { describe, expect, it } from 'vitest';
import { parseSpecsYaml, refreshSpecsYaml, SpecError, SpecRefreshError } from '../src/index';
import { entry, HOSTILE, ROOT, TWO, yaml, YAML_FILE } from './refresh-helpers';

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
