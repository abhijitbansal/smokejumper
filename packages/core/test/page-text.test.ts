import { describe, expect, it } from 'vitest';
import { savedPageText, showHiddenCharacters } from '../src/index';

/** Text as the tag characters U+E0020 to U+E007E, which no browser draws and a model can read. */
const smuggled = (text: string): string => [...text].map((c) => String.fromCodePoint(0xe0000 + c.codePointAt(0)!)).join('');

describe('showHiddenCharacters', () => {
  it.each([
    { name: 'tag characters', text: `Hi${smuggled('go')}!`, expected: 'Hi\\u{E0067}\\u{E006F}!' },
    { name: 'a run of zero-width characters', text: 'a\u200b\u200c\u200bb', expected: 'a\\u{200B}\\u{200C}\\u{200B}b' },
    { name: 'a text direction override', text: 'invoice\u202Efdp.exe', expected: 'invoice\\u{202E}fdp.exe' },
    { name: 'a run of variation selectors after one letter', text: 'a\ufe01\ufe02\u{e0101}', expected: 'a\\u{FE01}\\u{FE02}\\u{E0101}' },
    { name: 'a variation selector of the second block after a Latin letter', text: 'a\u{e0105}b', expected: 'a\\u{E0105}b' },
    { name: 'tag characters after a flag that is not one of the three', text: `\u{1f3f4}${smuggled('go')}`, expected: '\u{1f3f4}\\u{E0067}\\u{E006F}' },
  ])('writes $name as codes', ({ text, expected }) => {
    expect(showHiddenCharacters(text)).toBe(expected);
  });

  it.each([
    { name: 'plain text with line breaks and tabs', text: '- heading "Prices"\n\t- text: 5 €' },
    { name: 'an emoji with a variation selector and a joiner', text: '❤\ufe0f\u200d🔥 👩\u200d👩\u200d👧' },
    { name: 'the flag of Scotland', text: `\u{1f3f4}${smuggled('gbsct')}\u{e007f}` },
    { name: 'a Persian word with a non-joiner', text: 'می\u200cخواهم' },
    { name: 'a Japanese name with a variant of its first letter', text: '葛\u{e0100}城' },
    { name: 'one zero-width space or soft hyphen inside a long word', text: 'super\u200bcali\u00adfragi' },
    { name: 'the isolates that translation libraries put around a value', text: 'Hello \u2068Ana\u2069' },
  ])('leaves $name alone', ({ text }) => {
    expect(showHiddenCharacters(text)).toBe(text);
  });

  it('shortens a long hidden text, so that it cannot fill the page text', () => {
    expect(showHiddenCharacters(`a${smuggled('x'.repeat(1000))}b`)).toBe(`a${'\\u{E0078}'.repeat(8)}[992 more hidden characters]b`);
  });
});

describe('savedPageText', () => {
  it('shows hidden characters and masks a credential', () => {
    const text = savedPageText(`- link "https://ana:hunter2secret@shop.test/a"${smuggled('go')}`, 1000);

    expect(text).toContain('\\u{E0067}\\u{E006F}');
    expect(text).not.toContain('hunter2secret');
  });

  it('cuts after both, with a mark, and keeps a text of exactly the limit whole', () => {
    expect(savedPageText('abcdef', 5)).toBe('abcde\n[truncated]');
    expect(savedPageText('abcde', 5)).toBe('abcde');
  });
});
