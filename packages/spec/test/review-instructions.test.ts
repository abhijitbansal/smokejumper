import { describe, expect, it } from 'vitest';
import { ConfigError, instructionTexts, legendText, parseSpec, resolveConfig, serializeSpec, specEntry, SPEC_KEY_ORDER, SpecError } from '../src/index';

/** The words of the error `run` throws; a test fails when it throws nothing or another class. */
function errorOf(run: () => unknown, type: typeof ConfigError | typeof SpecError): string {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(type);
    return (e as Error).message;
  }
  throw new Error('nothing was thrown');
}

const config = (review: unknown) => resolveConfig({ baseURL: 'http://localhost:3000', review }, '/project', '/project/smokejumper.config.yaml');
const configError = (review: unknown): string => errorOf(() => config(review), ConfigError);
const parsed = (text: string) => parseSpec(text, '/project/smokejumper/specs/pricing.md', '/project').spec;
const spec = (review: string) => parsed(`---\nroute: /pricing\npurpose: Plans and prices.\n${review}---\n`);
const specError = (review: string): string => errorOf(() => spec(review), SpecError);

describe('review.instructions of the config', () => {
  it('is an empty list when the config has no review block', () => {
    expect(resolveConfig({ baseURL: 'http://localhost:3000' }, '/project', null).review).toEqual({ instructions: [] });
  });

  it.each([
    ['one text', 'Prices always show the currency', ['Prices always show the currency']],
    ['a list', ['Prices always show the currency', 'Never address the reader informally'], ['Prices always show the currency', 'Never address the reader informally']],
    ['a text of several lines, as one line', 'Prices always show\n  the currency\r\n', ['Prices always show the currency']],
  ])('takes %s', (_name, instructions, expected) => {
    expect(config({ instructions }).review.instructions).toEqual(expected);
  });

  it('takes a text of exactly 300 characters, counted as characters and not as UTF-16 units', () => {
    const text = '€'.repeat(150) + '😀'.repeat(150);
    expect(config({ instructions: [text] }).review.instructions).toEqual([text]);
  });

  it('refuses a text of 301 characters, naming its place, its length and the limit, and does not repeat the text', () => {
    const long = `Z${'a'.repeat(300)}`;
    const message = configError({ instructions: ['short', long] });
    expect(message).toContain('invalid config key "review.instructions.1": 301 characters; at most 300 for one instruction');
    expect(message).not.toContain('Zaaa');
  });

  it('refuses an 11th instruction, saying how many there are and the most there may be', () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `rule ${i}`);
    expect(configError({ instructions: eleven })).toContain('"review.instructions": 11 instructions; at most 10 (join related ones into one)');
    expect(config({ instructions: eleven.slice(0, 10) }).review.instructions).toHaveLength(10);
  });

  it.each([
    ['an empty text', ''],
    ['a text of blanks only', ' \n\t '],
  ])('refuses %s', (_name, text) => {
    expect(configError({ instructions: [text] })).toContain('"review.instructions.0": an instruction must not be empty');
  });

  it.each([
    ['a number', 3],
    ['a map', { rule: 'x' }],
    ['a list that holds a number', ['ok', 3]],
  ])('refuses %s', (_name, instructions) => {
    expect(configError({ instructions })).toContain('a text or a list of texts, in plain words');
  });

  it('refuses a key that is no key of review, naming the one it takes', () => {
    expect(configError({ instruction: 'x' })).toContain('unknown config key "review.instruction"; accepted keys: instructions');
  });
});

describe('the spec key review', () => {
  it('keeps one text or a list as it is written', () => {
    expect(spec('review: Prices always show the currency\n').frontmatter.review).toBe('Prices always show the currency');
    expect(spec('review:\n  - One\n  - Two\n').frontmatter.review).toEqual(['One', 'Two']);
  });

  it('is absent when the spec does not write it', () => {
    expect('review' in spec('').frontmatter).toBe(false);
  });

  it('refuses a text over 300 characters and names the file, the key and the length', () => {
    const message = specError(`review:\n  - ${'a'.repeat(301)}\n`);
    expect(message).toContain('pricing.md');
    expect(message).toContain('review.0: 301 characters; at most 300 for one instruction');
  });

  it('refuses a value that is no text and no list of texts', () => {
    expect(specError('review:\n  currency: true\n')).toContain('review: a text or a list of texts, in plain words');
  });

  it('is written after the invariants and read back the same, as a file and as an entry', () => {
    const { frontmatter } = spec('review:\n  - "Price: always with the currency"\n  - Zwei Wörter\n');
    expect(SPEC_KEY_ORDER.indexOf('review')).toBe(SPEC_KEY_ORDER.indexOf('invariants') + 1);
    expect(parsed(serializeSpec(frontmatter, '')).frontmatter).toEqual(frontmatter);
    expect(specEntry(frontmatter, '').review).toEqual(['Price: always with the currency', 'Zwei Wörter']);
  });

  it('has a line in the legend that says it is the user own words and no refresh changes it', () => {
    const line = legendText().split('\n').find((l) => l.startsWith('# review:'));
    expect(line).toBe('# review: your own wishes for the AI review and the judge. Yours; no refresh changes it.');
  });
});

describe('instructionTexts', () => {
  it.each([
    [undefined, []],
    ['a  b\nc', ['a b c']],
    [['  x  ', 'y'], ['x', 'y']],
  ])('reads %j as %j', (value, expected) => {
    expect(instructionTexts(value)).toEqual(expected);
  });
});
