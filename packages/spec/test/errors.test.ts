import { describe, expect, it } from 'vitest';
import { ConfigError, SpecError, parseSpec, serializeSpec, splitNth } from '../src/index';

describe('SpecError and ConfigError', () => {
  it('SpecError puts file and line in the message and keeps them as fields', () => {
    const e = new SpecError('bad key', { file: 'specs/a.md', line: 7, path: 'checks.x' });
    expect(e.message).toBe('specs/a.md:7: bad key');
    expect(e).toMatchObject({ name: 'SpecError', file: 'specs/a.md', line: 7, path: 'checks.x' });
  });
  it('SpecError without a line or path has neither field and no line in the message', () => {
    const e = new SpecError('bad', { file: 'a.md' });
    expect(e.message).toBe('a.md: bad');
    expect(e.line).toBeUndefined();
    expect(e.path).toBeUndefined();
  });
  it('ConfigError is named and an Error', () => {
    const e = new ConfigError('nope');
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('ConfigError');
  });
});

describe('serializeSpec output shape', () => {
  const fm = parseSpec('---\nroute: /x\npurpose: p\n---\n', '/r/x.md', '/r').spec.frontmatter;
  it('writes the frontmatter, a blank line and the trimmed body with one trailing newline', () => {
    expect(serializeSpec(fm, '\n  notes here \n\n').endsWith('---\n\nnotes here\n')).toBe(true);
  });
  it('writes only the frontmatter when the body is blank', () => {
    expect(serializeSpec(fm, '  \n').endsWith('---\n')).toBe(true);
    expect(serializeSpec(fm, '').startsWith('---\nroute: /x\n')).toBe(true);
  });
  it('writes a suppression without a reason as a plain string and one with a reason as a mapping', () => {
    const text = serializeSpec({ ...fm, checks: { console: { ignore: [{ pattern: 'a' }, { pattern: 'b', reason: 'why' }] } } }, '');
    expect(text).toContain('- a\n');
    expect(text).toContain('pattern: b');
    expect(text).toContain('reason: why');
  });
  it('does not wrap a long purpose over several lines', () => {
    const long = 'word '.repeat(60).trim();
    expect(serializeSpec({ ...fm, purpose: long }, '')).toContain(`purpose: ${long}\n`);
  });
});

describe('a step that says which of several it means', () => {
  const read = (step: string): string[] => parseSpec(`---\nroute: /x\npurpose: p\nflows:\n  - id: f\n    steps:\n      - ${step}\n---\n`, '/r/x.md', '/r').spec.frontmatter.flows[0]?.steps ?? [];

  it.each(['Click "Start" (nth 1)', 'Click Start (nth 12).', 'Click "Start" (nth 9999)'])('takes %s', (step) => {
    expect(read(step)).toEqual([step]);
  });

  it.each(['Click "Start" (nth 0)', 'Click "Start" (nth -1)', 'Click "Start" (nth +2)', 'Click "Start" (nth 1.5)', 'Click "Start" (nth 2nd).', 'Click "Start" (nth 10000)', 'Click "Start" (nth 99999999999999999999999)'])(
    'refuses %s, and says what to write',
    (step) => {
      expect(() => read(step)).toThrow('nth is a whole number from 1 to 9999');
    },
  );

  // words in brackets that only begin with "nth" are part of what the step says
  it.each(['Click "Raise" (nth degree)', 'Click "Start" (nth two).', 'Click "Start" (nth )'])('takes %s as it is written', (step) => {
    expect(read(step)).toEqual([step]);
    expect(splitNth(step)).toEqual({ text: step });
  });

  it('reads the number and keeps the full stop, however much white space stands before the bracket', () => {
    expect(splitNth('Click "Start" \t  (nth 2).')).toEqual({ text: 'Click "Start".', nth: 2 });
  });

  it('reads a step with very long white space in a time that grows with its length', () => {
    // a pattern that is tried again at every one of these spaces needs about 20 s; one that is not needs a millisecond
    const step = `Click${' '.repeat(200_000)}Start`;
    const started = performance.now();
    expect(splitNth(step)).toEqual({ text: step });
    expect(performance.now() - started).toBeLessThan(2000);
  });

  const expecting = (expectation: string) => () => parseSpec(`---\nroute: /x\npurpose: p\nflows:\n  - id: f\n    steps: [Click Start]\n    expect: '${expectation}'\n---\n`, '/r/x.md', '/r');

  it.each(['shows "Done" (nth 2)', 'shows "Done" (nth 0).'])('refuses the expectation %s: it takes no nth', (expectation) => {
    expect(expecting(expectation)).toThrow('`expect` takes no (nth N)');
  });

  it.each(['shows "Done (nth 2)"', 'shows the (nth degree) chart'])('takes the expectation %s', (expectation) => {
    expect(expecting(expectation)).not.toThrow();
  });
});
