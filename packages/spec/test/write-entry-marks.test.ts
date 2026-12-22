import { describe, expect, it, vi } from 'vitest';
import { parseSpecsYaml, readMarks, SpecRefreshError, withLegend, writeEntryMarks, writeMarks, type SpecMarks } from '../src/index';

// `writeEntryMarks` is `writeMarks` for many entries of one compact file at once: the text is parsed, rendered and checked once, not once per
// entry (D385: 200 drafts of `plan --ingest` took about 8 s because each one rewrote and checked the whole file). The oracle is `writeMarks`
// applied entry by entry: the text must come out the same.

// every YAML parse of this file is counted, so that a test can say how many a call made
const parses = vi.hoisted(() => ({ count: 0 }));
vi.mock('yaml', async (importOriginal) => {
  const actual = await importOriginal<typeof import('yaml')>();
  return {
    ...actual,
    parseDocument: ((...args: Parameters<typeof actual.parseDocument>) => {
      parses.count += 1;
      return actual.parseDocument(...args);
    }) as typeof actual.parseDocument,
  };
});

const FILE = '/r/specs/specs.yaml';
const ROOT = '/r';

const entryText = (i: number): string =>
  [
    `e${i}:`,
    `  route: /r${i}`,
    ...(i % 3 === 0 ? ['  # keep me, a comment of the user', `  purpose: What r${i} is for.`] : [`  purpose: What r${i} is for. # from: you`]),
    '  status: draft',
    ...(i % 2 === 0 ? ['  invariants:', '    - It loads', '    - It has a heading'] : []),
    '',
  ].join('\n');

const textOf = (count: number): string => Array.from({ length: count }, (_, i) => entryText(i)).join('');

const marksFor = (i: number): SpecMarks => ({
  route: { source: 'plan' },
  purpose: { source: 'ai', detail: `claude-code, 2026-12-21` },
  status: { source: 'plan' },
  ...(i % 2 === 0 ? { invariants: { source: 'ai' as const, detail: 'claude-code, 2026-12-21' } } : {}),
});

const entriesOf = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `e${i}`, marks: marksFor(i) }));
const oneByOne = (text: string, entries: ReadonlyArray<{ id: string; marks: SpecMarks }>): string =>
  entries.reduce((t, e) => writeMarks(t, 'yaml', e.marks, FILE, e.id), text);

describe('writeEntryMarks', () => {
  it.each([1, 2, 7, 40])('gives the text that writeMarks gives entry by entry, for %i entries', (count) => {
    const text = textOf(count);
    const entries = entriesOf(count);
    expect(writeEntryMarks(text, entries, FILE)).toBe(oneByOne(text, entries));
  });

  it('gives the same text when the file has a legend and an older entry that is not marked', () => {
    const text = withLegend(`old:\n  route: /old\n  purpose: Written by a person.\n  status: approved\n${textOf(5)}`, 'yaml', FILE);
    const entries = entriesOf(5);
    expect(writeEntryMarks(text, entries, FILE)).toBe(oneByOne(text, entries));
    expect(readMarks(writeEntryMarks(text, entries, FILE), 'yaml', 'old')).toEqual({});
  });

  it('writes each entry its own marks, keeps the comments of the user and the specs unchanged', () => {
    const text = textOf(6);
    const out = writeEntryMarks(text, entriesOf(6), FILE);
    for (let i = 0; i < 6; i += 1) {
      expect(readMarks(out, 'yaml', `e${i}`), `e${i}`).toEqual(marksFor(i));
    }
    expect(out).toContain('# keep me, a comment of the user');
    const specs = (t: string) => parseSpecsYaml(t, FILE, ROOT).specs.map((s) => ({ id: s.id, frontmatter: s.frontmatter, body: s.body }));
    expect(specs(out)).toEqual(specs(text));
  });

  // the point of the function: the file is parsed the same number of times for 5 entries as for 80, and far fewer times than entry by entry
  it('parses the file a number of times that does not grow with the number of entries', () => {
    const parsesFor = (count: number): number => {
      const text = textOf(count);
      const before = parses.count;
      writeEntryMarks(text, entriesOf(count), FILE);
      return parses.count - before;
    };
    const small = parsesFor(5);
    expect(small).toBeGreaterThan(0);
    expect(parsesFor(80)).toBe(small);
    const text = textOf(20);
    const before = parses.count;
    oneByOne(text, entriesOf(20));
    expect(parses.count - before, 'control: entry by entry parses once or more per entry').toBeGreaterThan(20);
  });

  it('with nothing to write returns the text as it is', () => {
    const text = textOf(3);
    expect(writeEntryMarks(text, [], FILE)).toBe(text);
    expect(writeEntryMarks(text, [{ id: 'e1', marks: {} }], FILE)).toBe(text);
  });

  it('refuses an entry the file does not have, as writeMarks does, and names the ids it has', () => {
    const text = textOf(2);
    const entries = [...entriesOf(2), { id: 'ghost', marks: marksFor(1) }];
    expect(() => writeEntryMarks(text, entries, FILE)).toThrow(SpecRefreshError);
    expect(() => writeEntryMarks(text, entries, FILE)).toThrow(/spec "ghost" is not in this file; it has: e0, e1/);
    expect(() => oneByOne(text, entries)).toThrow(/spec "ghost" is not in this file; it has: e0, e1/);
  });

  it('refuses a mark on a key the entry does not have, whichever entry it is, and writes nothing', () => {
    const text = textOf(4);
    const entries = entriesOf(4).map((e) => (e.id === 'e3' ? { ...e, marks: { ...e.marks, flows: { source: 'ai' as const } } } : e));
    expect(() => writeEntryMarks(text, entries, FILE)).toThrow(/e3 has no flows; nothing was written/);
  });

  it('refuses a mark on a key a mark cannot stand on', () => {
    expect(() => writeEntryMarks(textOf(1), [{ id: 'e0', marks: { auth: { source: 'you' } } as never }], FILE)).toThrow(/a mark cannot stand on "auth"/);
  });
});
