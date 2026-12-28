import { fc, it as propIt } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { appendSpecEntries, changedYamlSpecIds, parseSpecsYaml, SpecError, specEntry } from '../src/index';

const word = fc.stringMatching(/^[a-z][a-z0-9-]{0,7}$/);

const FILE = '/r/specs/specs.yaml';
const parse = (text: string) => parseSpecsYaml(text, FILE, '/r');
const TWO =
  '# shop\nabout:\n  route: /about\n  purpose: Who runs the shop.\n  status: approved\nproducts-id:\n  route: /products/[id]\n  url: /products/1\n  purpose: One product.\n  notes: Check the price.\n';

describe('parseSpecsYaml', () => {
  it('returns one spec per entry with its id, file, line and notes as the body', () => {
    const r = parse(TWO);
    expect(r.errors).toEqual([]);
    expect(r.specs.map((s) => [s.id, s.relFile, s.line, s.frontmatter.route, s.frontmatter.status, s.body])).toEqual([
      ['about', 'specs/specs.yaml', 2, '/about', 'approved', ''],
      ['products-id', 'specs/specs.yaml', 6, '/products/[id]', 'draft', 'Check the price.'],
    ]);
  });
  it('records absolute file lines under entry-relative keys', () => {
    expect(parse(TWO).specs[1]?.lines).toMatchObject({ route: 7, url: 8, purpose: 9 });
  });
  it('keeps the lines right for a file with a BOM and CRLF line endings', () => {
    expect(parse(`\uFEFF${TWO.replace(/\n/g, '\r\n')}`).specs[1]?.lines.route).toBe(7);
  });
  it.each([['404'], ['01'], ['a-1']])('takes the id %s as it is written', (id) => {
    expect(parse(`${id}:\n  route: /x\n  purpose: P\n`).specs.map((s) => s.id)).toEqual([id]);
  });
  it.each([['About'], ['a_b'], ['-a'], ['"a b"']])('rejects the id %s and still loads the other entries', (id) => {
    const r = parse(`${id}:\n  route: /x\n  purpose: P\nok:\n  route: /ok\n  purpose: P\n`);
    expect(r.specs.map((s) => s.id)).toEqual(['ok']);
    expect(r.errors.map((e) => [e.line, e.message])).toEqual([[1, expect.stringContaining('must match /^[a-z0-9][a-z0-9-]*$/')]]);
  });
  it('names the line and the accepted keys of an unknown key', () => {
    const r = parse('about:\n  route: /about\n  purpos: X\n');
    expect(r.errors[0]?.message).toBe(
      'specs/specs.yaml:3: unknown key "purpos" in spec "about"; accepted keys: route, url, purpose, summary, criticality, tags, auth, redirectsTo, viewports, colorSchemes, sources, flows, invariants, review, checks, budgets, status, reviewed, notes',
    );
  });
  it('accepts budgets with the same keys and checks as frontmatter, and maps a budget key to its line', () => {
    const r = parse('a:\n  route: /a\n  purpose: P\n  budgets:\n    lcpMs: 2500\n    requests: 80\n');
    expect(r.errors).toEqual([]);
    expect(r.specs[0]?.frontmatter.budgets).toEqual({ lcpMs: 2500, requests: 80 });
    expect(r.specs[0]?.lines['budgets.requests']).toBe(6);
    const bad = parse('a:\n  route: /a\n  purpose: P\n  budgets:\n    lcp: 1\n');
    expect(bad.errors[0]?.message).toBe('specs/specs.yaml:5: unknown key "lcp" in budgets; accepted keys: lcpMs, cls, transferKb, requests');
  });
  it('reports a missing required key on the key line of its entry, naming the spec', () => {
    const r = parse('a:\n  route: /a\n  purpose: A\nb:\n  route: /b\n');
    expect(r.specs.map((s) => s.id)).toEqual(['a']);
    expect(r.errors.map((e) => [e.line, e.message])).toEqual([[4, 'specs/specs.yaml:4: missing required key "purpose" in spec "b"']]);
  });
  it('reports a missing required key of the first entry on its own line when a comment comes first', () => {
    const r = parse('# note\na:\n  route: /a\nb:\n  route: /b\n  purpose: B\n');
    expect(r.errors.map((e) => e.message)).toEqual(['specs/specs.yaml:2: missing required key "purpose" in spec "a"']);
    expect(r.specs.map((s) => s.id)).toEqual(['b']);
  });
  it('reports a dynamic route without url on the route line of its entry', () => {
    const r = parse('a:\n  route: /a\n  purpose: P\nb:\n  route: /b/[id]\n  purpose: P\n');
    expect([r.specs.map((s) => s.id), r.errors[0]?.line, r.errors[0]?.message]).toEqual([
      ['a'],
      5,
      expect.stringContaining('is dynamic: add a "url" key'),
    ]);
  });
  it('warns for a suppression without a reason, on its own line', () => {
    const r = parse('a:\n  route: /a\n  purpose: P\n  checks:\n    console:\n      ignore:\n        - boom\n');
    expect(r.warnings).toEqual([{ file: 'specs/specs.yaml', line: 7, message: expect.stringContaining('has no reason') }]);
  });
  it.each([
    ['', 0],
    ['# nothing yet\n', 0],
  ])('reads %j as no spec and no error', (text, n) => {
    expect([parse(text).specs.length, parse(text).errors]).toEqual([n, []]);
  });
  it.each([
    ['- a\n- b\n', 1, 'a specs file must be a mapping of spec id to spec'],
    ['a:\n  route: [/a\n', 3, 'invalid YAML: Flow sequence in block collection must be sufficiently indented and end with a ]'],
    ['a:\n  route: /a\n  purpose: P\n---\nb:\n  route: /b\n  purpose: Q\n', 4, 'a specs file must be one YAML document'],
    ['a:\n  route: /a\n  route: /b\n  purpose: P\n', 3, 'invalid YAML: Map keys must be unique'],
    ['a: 5\n', 1, 'spec "a" must be a mapping with at least route and purpose'],
    ['a:\n  route: /a\n  purpose: P\n  notes: [x]\n', 4, 'notes: must be a string'],
  ])('reports %j as an error on line %i', (text, line, part) => {
    const r = parse(text);
    expect([r.specs, r.errors[0]?.line]).toEqual([[], line]);
    expect(r.errors[0]?.message).toContain(part);
  });
  it('keeps a byte-order mark that is inside a value, and drops only one at the start', () => {
    const r = parse('a:\n  route: /a\n  purpose: "x\uFEFFy"\n');
    expect([r.errors, r.specs[0]?.frontmatter.purpose]).toEqual([[], 'x\uFEFFy']);
  });
  it('reads a file whose lines end in a lone CR', () => {
    const r = parse('a:\r  route: /a\r  purpose: P\r');
    expect([r.errors, r.specs.map((s) => [s.id, s.frontmatter.route])]).toEqual([[], [['a', '/a']]]);
  });
  it('words a YAML error without the position the library appends to its message', () => {
    expect(parse('a:\n  route: [/a\n').errors[0]?.message).toBe(
      'specs/specs.yaml:3: invalid YAML: Flow sequence in block collection must be sufficiently indented and end with a ]',
    );
  });
  it('lists every accepted key in the error of an entry that is not a mapping', () => {
    expect(parse('a: 5\n').errors[0]?.message).toBe(
      'specs/specs.yaml:1: spec "a" must be a mapping with at least route and purpose; accepted keys: route, url, purpose, summary, criticality, tags, auth, redirectsTo, viewports, colorSchemes, sources, flows, invariants, review, checks, budgets, status, reviewed, notes',
    );
  });
  it('names the notes key as the path of a notes error', () => {
    expect(parse('a:\n  route: /a\n  purpose: P\n  notes: [x]\n').errors[0]?.path).toBe('notes');
  });
  it('returns both entries of an id written twice, for loadSpecs to report', () => {
    expect(parse('a:\n  route: /a\n  purpose: P\na:\n  route: /b\n  purpose: P\n').specs.map((s) => [s.id, s.line])).toEqual([
      ['a', 1],
      ['a', 4],
    ]);
  });
});

describe('changedYamlSpecIds', () => {
  const BASE = 'a:\n  route: /a\n  purpose: A\nb:\n  route: /b\n  purpose: B\n';
  it('returns only the id whose entry changed', () =>
    expect(changedYamlSpecIds(BASE, BASE.replace('purpose: B', 'purpose: B2'))).toEqual(['b']));
  it('ignores comments, blank lines, entry order, key order and quoting', () =>
    expect(changedYamlSpecIds(BASE, '# note\nb:\n  purpose: "B"\n  route: /b\n\na:\n  route: /a # home\n  purpose: A\n')).toEqual([]));
  it('returns an added id and never a removed one', () =>
    expect(changedYamlSpecIds(BASE, 'a:\n  route: /a\n  purpose: A\nc:\n  route: /c\n  purpose: C\n')).toEqual(['c']));
  it('returns every id when the base is empty', () => expect(changedYamlSpecIds('', BASE)).toEqual(['a', 'b']));
  it('returns every id when the base is only comments', () => expect(changedYamlSpecIds('# none yet\n', BASE)).toEqual(['a', 'b']));
  it('returns nothing when the head is empty (every entry was removed)', () => expect(changedYamlSpecIds(BASE, '')).toEqual([]));
  it.each([['a: [\n'], ['- a\n'], ['a:\n  route: /a\n---\nb:\n  route: /b\n']])('returns null for the base text %j', (base) =>
    expect(changedYamlSpecIds(base, BASE)).toBeNull(),
  );
  it.each([['a: [\n'], ['- a\n'], ['just text\n']])('returns null for the head text %j', (head) =>
    expect(changedYamlSpecIds(BASE, head)).toBeNull(),
  );
  it('takes an id as written: a numeric-looking id is "01", never 1', () =>
    expect(changedYamlSpecIds('01:\n  route: /a\n  purpose: A\n', '01:\n  route: /a\n  purpose: B\n')).toEqual(['01']));
  it('reads a CRLF file with a BOM as the same file as its LF form', () =>
    expect(changedYamlSpecIds(BASE, `\uFEFF${BASE.replace(/\n/g, '\r\n')}`)).toEqual([]));
  it('counts a byte-order mark inside a value as part of the value', () =>
    expect(changedYamlSpecIds('a:\n  route: /a\n  purpose: "x\uFEFFy"\n', 'a:\n  route: /a\n  purpose: "xy"\n')).toEqual(['a']));
  it('reads a file with lone CR line endings as the same file as its LF form', () =>
    expect(changedYamlSpecIds(BASE, BASE.replace(/\n/g, '\r'))).toEqual([]));
  it('returns null when an id is written twice, in the base or in the head', () => {
    const twice = `${BASE}a:\n  route: /x\n  purpose: X\n`;
    expect([changedYamlSpecIds(twice, BASE), changedYamlSpecIds(BASE, twice)]).toEqual([null, null]);
  });
  it('counts a changed nested value (a list item) as a change of that entry only', () => {
    const base = 'a:\n  route: /a\n  purpose: A\n  sources:\n    - src/a/**\nb:\n  route: /b\n  purpose: B\n';
    expect(changedYamlSpecIds(base, base.replace('src/a/**', 'src/b/**'))).toEqual(['a']);
  });
  it('tells a string from a number: purpose 1 is not purpose "1"', () =>
    expect(changedYamlSpecIds('a:\n  route: /a\n  purpose: "1"\n', 'a:\n  route: /a\n  purpose: 1\n')).toEqual(['a']));
  propIt.prop([fc.uniqueArray(word, { minLength: 1, maxLength: 5 }), fc.stringMatching(/^[A-Za-z0-9 ]{1,12}$/)])(
    'returns [] for the same text and exactly the id whose purpose changed',
    (ids, purpose) => {
      const file = (purposeOf: (id: string) => string) =>
        ids.map((id) => `${id}:\n  route: /${id}\n  purpose: ${JSON.stringify(purposeOf(id))}\n`).join('');
      const same = file((id) => `p ${id}`);
      expect(changedYamlSpecIds(same, same)).toEqual([]);
      const target = ids[0] as string;
      expect(changedYamlSpecIds(same, file((id) => (id === target ? `${purpose}!` : `p ${id}`)))).toEqual([target]);
    },
  );
});

const ENTRY = { route: '/contact', purpose: 'Reach "us": now', status: 'draft', notes: 'Drafted by x.' };

describe('appendSpecEntries', () => {
  it('writes a new file as one mapping, keys in the given order', () =>
    expect(appendSpecEntries('', [{ id: 'contact', entry: ENTRY }], 'specs.yaml')).toBe(
      'contact:\n  route: /contact\n  purpose: \'Reach "us": now\'\n  status: draft\n  notes: Drafted by x.\n',
    ));
  it('keeps comments and the order of the existing entries and adds the new ones at the end', () => {
    const before =
      '# shop specs\n\nabout:\n    route: /about   # keep me\n    purpose: Who.\n\n# pricing below\npricing: { route: /pricing, purpose: Plans }\n';
    const after = appendSpecEntries(before, [{ id: 'contact', entry: ENTRY }], 'specs.yaml');
    for (const comment of ['# shop specs', '# keep me', '# pricing below']) expect(after).toContain(comment);
    const [a, b] = [parseSpecsYaml(before, '/r/specs.yaml', '/r'), parseSpecsYaml(after, '/r/specs.yaml', '/r')];
    expect(b.errors).toEqual([]);
    expect(b.specs.map((s) => s.id)).toEqual(['about', 'pricing', 'contact']);
    expect(b.specs.slice(0, 2).map((s) => s.frontmatter)).toEqual(a.specs.map((s) => s.frontmatter));
  });
  it('leaves a file it wrote itself byte-identical before the new entry', () => {
    const first = appendSpecEntries('', [{ id: 'a', entry: ENTRY }], 'specs.yaml');
    expect(appendSpecEntries(first, [{ id: 'b', entry: ENTRY }], 'specs.yaml').startsWith(first)).toBe(true);
  });
  it('reads a CRLF file and keeps every entry', () =>
    expect(
      parseSpecsYaml(
        appendSpecEntries('a:\r\n  route: /a\r\n  purpose: A\r\n', [{ id: 'b', entry: ENTRY }], 'specs.yaml'),
        '/r/s.yaml',
        '/r',
      ).specs.map((s) => s.id),
    ).toEqual(['a', 'b']));
  it('adds to a file that holds only a comment and keeps the comment', () => {
    const after = appendSpecEntries('# my specs\n', [{ id: 'contact', entry: ENTRY }], 'specs.yaml');
    expect(after.startsWith('# my specs\n')).toBe(true);
    expect(parseSpecsYaml(after, '/r/s.yaml', '/r').specs.map((s) => s.id)).toEqual(['contact']);
  });
  it('reads a file with a BOM and keeps every entry', () =>
    expect(
      parseSpecsYaml(
        appendSpecEntries('\uFEFFa:\n  route: /a\n  purpose: A\n', [{ id: 'b', entry: ENTRY }], 'specs.yaml'),
        '/r/s.yaml',
        '/r',
      ).specs.map((s) => s.id),
    ).toEqual(['a', 'b']));
  it('adds several entries in the given order', () =>
    expect(
      parseSpecsYaml(
        appendSpecEntries(
          'a:\n  route: /a\n  purpose: A\n',
          [
            { id: 'z', entry: ENTRY },
            { id: 'b', entry: ENTRY },
          ],
          'specs.yaml',
        ),
        '/r/s.yaml',
        '/r',
      ).specs.map((s) => s.id),
    ).toEqual(['a', 'z', 'b']));
  it('refuses an id that is also given twice in one call', () =>
    expect(() =>
      appendSpecEntries(
        '',
        [
          { id: 'a', entry: ENTRY },
          { id: 'a', entry: ENTRY },
        ],
        'specs.yaml',
      ),
    ).toThrow('spec id "a" is already defined'));
  it.each([
    ['a:\n  route: /a\n', 'a', 'spec id "a" is already defined'],
    ['404:\n  route: /a\n', '404', 'spec id "404" is already defined'],
    ['- a\n', 'b', 'a specs file must be a mapping of spec id to spec'],
    ['a: [\n', 'b', 'not a valid specs file:'],
    ['', 'A b', 'spec id "A b" must match /^[a-z0-9][a-z0-9-]*$/'],
  ])('refuses to add to %j the id %j', (text, id, message) =>
    expect(() => appendSpecEntries(text, [{ id, entry: ENTRY }], 'specs.yaml')).toThrow(message));
  it('words a YAML error without the position the library appends, and with only its first line', () => {
    // toThrow(string) only checks that the message contains it, so compare the whole message
    const message = (() => {
      try {
        appendSpecEntries('a: [\n', [{ id: 'b', entry: ENTRY }], 'specs.yaml');
      } catch (e) {
        return (e as Error).message;
      }
      return undefined;
    })();
    expect(message).toBe('specs.yaml: not a valid specs file: Flow sequence in block collection must be sufficiently indented and end with a ]');
  });
  it.each([
    ['a key written twice inside an entry', 'a:\n  route: /a\n  route: /b\n'],
    ['an id written twice', 'a:\n  route: /a\n  purpose: A\na:\n  route: /b\n  purpose: B\n'],
  ])('refuses a file with %s', (_what, text) =>
    expect(() => appendSpecEntries(text, [{ id: 'b', entry: ENTRY }], 'specs.yaml')).toThrow(
      'specs.yaml: not a valid specs file: Map keys must be unique',
    ));
  it('keeps the keys of the existing entries as ids when they are quoted', () => {
    const after = appendSpecEntries('"a":\n  route: /a\n  purpose: A\n\'b\':\n  route: /b\n  purpose: B\n', [{ id: 'c', entry: ENTRY }], 'specs.yaml');
    const parsed = parseSpecsYaml(after, '/r/specs.yaml', '/r');
    expect([parsed.errors, parsed.specs.map((s) => s.id)]).toEqual([[], ['a', 'b', 'c']]);
  });
  it('adds an id that only a complex key of the file would have collided with', () => {
    const after = appendSpecEntries('[x, y]: 1\n', [{ id: 'undefined', entry: ENTRY }], 'specs.yaml');
    expect(after).toContain('undefined:\n  route: /contact\n');
  });
  it('returns the text itself, byte for byte, when there is nothing to add', () => {
    const text = '# shop\r\nabout:\r\n    route: /about   # keep\r\n    purpose: Who.\r\n';
    expect(appendSpecEntries(text, [], 'specs.yaml')).toBe(text);
  });
  it('writes a long value on one line', () => {
    const purpose = Array.from({ length: 40 }, (_v, i) => `word${i}`).join(' ');
    expect(appendSpecEntries('', [{ id: 'a', entry: { route: '/a', purpose } }], 'specs.yaml')).toBe(`a:\n  route: /a\n  purpose: ${purpose}\n`);
  });
  it('keeps a byte-order mark inside a value of the file', () => {
    const after = appendSpecEntries('a:\n  route: /a\n  purpose: "x\uFEFFy"\n', [{ id: 'b', entry: ENTRY }], 'specs.yaml');
    expect(parseSpecsYaml(after, '/r/specs.yaml', '/r').specs[0]?.frontmatter.purpose).toBe('x\uFEFFy');
  });
  it('reads a file whose lines end in a lone CR and keeps every entry', () => {
    const after = appendSpecEntries('a:\r  route: /a\r  purpose: A\r', [{ id: 'b', entry: ENTRY }], 'specs.yaml');
    expect(parseSpecsYaml(after, '/r/specs.yaml', '/r').specs.map((s) => s.id)).toEqual(['a', 'b']);
  });
  it('names the file in the error', () => {
    try {
      appendSpecEntries('- a\n', [{ id: 'b', entry: ENTRY }], 'specs/specs.yaml');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(SpecError);
      expect((e as SpecError).message).toBe('specs/specs.yaml: a specs file must be a mapping of spec id to spec');
    }
  });
  it('keeps an id that YAML reads as a number as it was written', () => {
    const after = appendSpecEntries(
      '01:\n  route: /a\n  purpose: A\n404:\n  route: /b\n  purpose: B\n',
      [{ id: '500', entry: ENTRY }],
      'specs.yaml',
    );
    const parsed = parseSpecsYaml(after, '/r/specs.yaml', '/r');
    expect([parsed.errors, parsed.specs.map((s) => s.id)]).toEqual([[], ['01', '404', '500']]);
  });
});

describe('specEntry', () => {
  it('leaves out empty lists, an empty checks and empty notes, and always writes status', () =>
    expect(
      specEntry({ route: '/a', purpose: 'P', sources: [], flows: [], invariants: [], checks: {}, status: 'draft' }, ''),
    ).toEqual({ route: '/a', purpose: 'P', status: 'draft' }));
  it('keeps the order of serializeSpec and puts notes last', () =>
    expect(
      Object.keys(
        specEntry(
          {
            route: '/a',
            url: '/a?x=1',
            purpose: 'P',
            auth: 'user',
            viewports: [390],
            sources: ['s'],
            flows: [{ id: 'f', steps: ['go'] }],
            invariants: ['i'],
            checks: { overflow: { ignore: [{ pattern: '.x', reason: 'r' }] } },
            status: 'approved',
          },
          'Notes.',
        ),
      ),
    ).toEqual(['route', 'url', 'purpose', 'auth', 'viewports', 'sources', 'flows', 'invariants', 'checks', 'status', 'notes']));
  it('writes the four D330 keys in SPEC_KEY_ORDER with notes last, and round-trips them through a specs file', () => {
    const frontmatter = {
      route: '/cart',
      purpose: 'Show the cart.',
      summary: 'Lists the cart lines and takes payment.',
      criticality: 'high' as const,
      tags: ['checkout', 'payments'],
      sources: [],
      flows: [],
      invariants: [],
      checks: {},
      status: 'approved' as const,
      reviewed: { at: '2026-12-19', model: 'claude-haiku-5-5' },
    };
    const entry = specEntry(frontmatter, 'Notes.');
    expect(Object.keys(entry)).toEqual(['route', 'purpose', 'summary', 'criticality', 'tags', 'status', 'reviewed', 'notes']);
    const file = '/r/specs.yaml';
    const parsed = parseSpecsYaml(appendSpecEntries('', [{ id: 'cart', entry }], file), file, '/r');
    expect(parsed.errors).toEqual([]);
    expect(parsed.specs[0]?.frontmatter).toEqual(frontmatter);
    expect(parsed.specs[0]?.body).toBe('Notes.');
  });
  it('reads an unquoted reviewed.at of an entry as text, and names the line of a bad date', () => {
    const ok = parse('a:\n  route: /a\n  purpose: P\n  reviewed:\n    at: 2026-12-19\n');
    expect(ok.specs[0]?.frontmatter.reviewed).toEqual({ at: '2026-12-19' });
    const bad = parse('a:\n  route: /a\n  purpose: P\n  reviewed:\n    at: 2026-13-01\n');
    expect(bad.errors.map((e) => [e.line, e.path])).toEqual([[5, 'reviewed.at']]);
    expect(bad.errors[0]?.message).toContain('not a date');
  });
  it('writes a suppression without a reason as its pattern', () =>
    expect(
      specEntry(
        { route: '/a', purpose: 'P', sources: [], flows: [], invariants: [], checks: { overflow: { ignore: [{ pattern: '.x' }] } }, status: 'draft' },
        '',
      ).checks,
    ).toEqual({ overflow: { ignore: ['.x'] } }));
});
