import { describe, expect, it } from 'vitest';
import { languageOf, languageSentence, spellingsOf } from '../src/page-variants';

const url = (path: string): string => new URL(path, 'http://127.0.0.1:3000').href;

describe('spellingsOf', () => {
  const all = [url('/x'), url('/x/'), url('/x.html'), url('/x/index.html')];

  it.each(all.map((one) => [one]))('of %s is the other three spellings', (one) => {
    expect(spellingsOf(one).sort()).toEqual(all.filter((other) => other !== one).sort());
  });

  it('keeps the query and the hash page', () => {
    expect(spellingsOf(url('/x?a=1#/p'))).toEqual([url('/x/?a=1#/p'), url('/x.html?a=1#/p'), url('/x/index.html?a=1#/p')]);
  });

  it.each([
    ['/', [url('/index.html')]],
    ['/index.html', [url('/')]],
  ])('of the root %s is the other one', (path, others) => {
    expect(spellingsOf(url(path))).toEqual(others);
  });

  it.each([['/x.htmlfoo'], ['/x-error.html']])('does not make %s a spelling of /x', (path) => {
    expect(spellingsOf(url('/x'))).not.toContain(url(path));
  });
});

describe('languageOf', () => {
  it.each([['hl=de'], ['lang=en-US'], ['locale=pt_BR'], ['language=zh-Hans'], ['lang=zh-Hant-TW'], ['locale=es-419'], ['LANG=FR'], ['lang=fil']])(
    'reads %s as a language',
    (query) => {
      expect(languageOf(url(`/p?${query}`))?.plain).toBe(url('/p'));
    },
  );

  it.each([['lang=js'], ['lang=py'], ['language=python'], ['lang='], ['lang=12'], ['hl=true'], ['lan=de'], ['q=de'], ['lang=en-toolong']])(
    'does not read %s as a language',
    (query) => {
      expect(languageOf(url(`/p?${query}`))).toBeUndefined();
    },
  );

  // each of these is also a programming language or a file type, so a picker of code samples uses it
  const alsoCode = ['as', 'cr', 'cs', 'el', 'gd', 'hy', 'io', 'kv', 'mk', 'ml', 'nb', 'pl', 'ps', 'sc', 'so', 'ss', 'st', 'sv', 'tl', 'ts'];

  it.each(alsoCode)('does not read lang=%s or language=%s as a language', (code) => {
    expect([languageOf(url(`/p?lang=${code}`)), languageOf(url(`/p?language=${code.toUpperCase()}`))]).toEqual([undefined, undefined]);
  });

  it.each(alsoCode)('reads hl=%s and locale=%s as a language', (code) => {
    expect([languageOf(url(`/p?hl=${code}`))?.plain, languageOf(url(`/p?locale=${code}`))?.plain]).toEqual([url('/p'), url('/p')]);
  });

  it.each([['lang=cs-CZ'], ['language=sv_SE'], ['lang=pl-Latn'], ['lang=de'], ['lang=es']])('reads %s as a language', (query) => {
    expect(languageOf(url(`/p?${query}`))?.plain).toBe(url('/p'));
  });

  it('leaves every other parameter as it was written', () => {
    expect(languageOf(url('/p?a=%20x&lang=de&b=1+2'))?.plain).toBe(url('/p?a=%20x&b=1+2'));
  });

  it('gives two addresses that differ only in the value one group', () => {
    expect(languageOf(url('/p?a=1&hl=de'))?.group).toBe(languageOf(url('/p?a=1&hl=fr'))?.group);
  });

  it.each([
    ['another path', '/q?hl=de'],
    ['another parameter value', '/p?a=2&hl=de'],
    ['another language parameter', '/p?a=1&lang=de'],
    ['another hash page', '/p?a=1&hl=de#/x'],
  ])('gives %s another group', (_name, path) => {
    expect(languageOf(url(path))?.group).not.toBe(languageOf(url('/p?a=1&hl=de'))?.group);
  });
});

describe('languageSentence', () => {
  it.each([
    [1, '1 link that differs only in its language parameter (hl, lang, locale or language) was not visited'],
    [12, '12 links that differ only in their language parameter (hl, lang, locale or language) were not visited'],
  ])('counts %i', (count, sentence) => {
    expect(languageSentence(count)).toBe(sentence);
  });
});
