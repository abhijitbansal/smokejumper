import { describe, expect, it } from 'vitest';
import { levelChip, panel } from '../src/html/parts';
import { THEME } from '../src/html/theme';
import { dataValues, textOf } from './helpers';

describe('levelChip', () => {
  it.each([
    ['must', 'Must fix'],
    ['should', 'Should fix'],
    ['look', 'Worth a look'],
    ['ignored', 'Ignored'],
  ] as const)('writes the %s chip with its word, its own icon shape and an icon hidden from a screen reader', (level, word) => {
    const chip = levelChip(level);
    expect(chip.startsWith(`<span data-level="${level}">`)).toBe(true);
    expect(chip).toContain('<svg aria-hidden="true"');
    expect(chip).toContain(`d="${THEME.icons[level]}"`);
    expect(textOf(chip)).toBe(word);
  });
});

describe('panel', () => {
  it('keeps the old note as a span of the heading when given a plain string', () => {
    const html = panel('Gating results', '<p>body</p>', 'Page 1');
    expect(html).toContain('<h2 id="h-gating-results">Gating results <span>Page 1</span></h2>');
    expect(html).not.toContain('data-part="hint"');
  });

  it('writes the hint as a paragraph after the heading, before the body', () => {
    const html = panel('Fix these first', '<p>body</p>', { hint: 'The most urgent things first.' });
    expect(html).toBe(
      '<section aria-labelledby="h-fix-these-first"><h2 id="h-fix-these-first">Fix these first</h2><p data-part="hint">The most urgent things first.</p><p>body</p></section>',
    );
  });

  it('writes the note of the options in the heading and escapes the hint and the note', () => {
    const html = panel('Tips', '', { hint: 'a <b> & "c"', note: '3 <i>' });
    expect(html).toContain('Tips <span>3 &lt;i&gt;</span></h2>');
    expect(html).toContain('<p data-part="hint">a &lt;b&gt; &amp; &quot;c&quot;</p>');
  });

  it('with no title note and no body still writes a closed section', () => {
    expect(panel('Tips', '', { hint: 'h' })).toMatch(/^<section [^>]*><h2 [^>]*>Tips<\/h2><p data-part="hint">h<\/p><\/section>$/);
  });
});

describe('dataValues', () => {
  it('lists the values of one data attribute in page order, and no other', () => {
    const html = '<li data-level="must" data-x="1"><b data-level="look">a</b></li><i data-level="must"></i>';
    expect(dataValues(html, 'level')).toEqual(['must', 'look', 'must']);
    expect(dataValues(html, 'x')).toEqual(['1']);
  });
  it('is empty when the attribute is not on the page', () => {
    expect(dataValues('<p data-other="1">x</p>', 'level')).toEqual([]);
  });
  it('does not match a longer attribute name that ends the same', () => {
    expect(dataValues('<p data-sub-level="a" data-level="b">x</p>', 'level')).toEqual(['b']);
  });
});

describe('textOf', () => {
  it('removes tags, decodes the five entities and collapses spaces', () => {
    expect(textOf('<p>a &lt;b&gt; &amp;  &quot;c&quot; &#39;d&#39;</p>\n<p>e</p>')).toBe('a <b> & "c" \'d\' e');
  });
  it('decodes &amp; last, so &amp;lt; stays the text &lt;', () => {
    expect(textOf('<p>&amp;lt;</p>')).toBe('&lt;');
  });
  it('keeps two blocks apart and two inline tags together', () => {
    expect(textOf('<p>one</p><p>two</p><ul><li>a</li><li>b</li></ul>')).toBe('one two a b');
    expect(textOf('<td>x</td><td>y<br>z</td>')).toBe('x y z');
    expect(textOf('<p><code>/logout</code>, <code>/x</code>.</p>')).toBe('/logout, /x.');
  });
  it('drops an svg with its path, and keeps the words around it', () => {
    expect(textOf('<span><svg aria-hidden="true"><path d="M0 0"/></svg>Must fix</span>')).toBe('Must fix');
  });
});
