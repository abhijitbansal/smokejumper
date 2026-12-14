import { describe, expect, it } from 'vitest';
import { parseSpecsYaml } from '../src/index';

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
      'specs/specs.yaml:3: unknown key "purpos" in spec "about"; accepted keys: route, url, purpose, auth, viewports, sources, flows, invariants, checks, status, notes',
    );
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
  it('returns both entries of an id written twice, for loadSpecs to report', () => {
    expect(parse('a:\n  route: /a\n  purpose: P\na:\n  route: /b\n  purpose: P\n').specs.map((s) => [s.id, s.line])).toEqual([
      ['a', 1],
      ['a', 4],
    ]);
  });
});
