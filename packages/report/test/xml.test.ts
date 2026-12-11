import { describe, expect, it } from 'vitest';
import { findAll, parseXml } from './xml';

// The JUnit tests trust this parser to reject what a real XML parser rejects, so it is tested
// on both sides: well-formed input gives the exact tree, malformed input throws.
describe('parseXml (test helper)', () => {
  it('parses a declaration, nested elements, both quote styles and every reference form', () => {
    const doc = `<?xml version="1.0" encoding="UTF-8"?>\n<a x="1 &amp; 2" y='&quot;q&apos;'>t &lt;&gt;&#65;&#x42;<b/><c k="v">inner</c>tail</a>\n`;
    expect(parseXml(doc)).toEqual({
      name: 'a',
      attrs: { x: '1 & 2', y: `"q'` },
      text: 't <>ABtail',
      children: [
        { name: 'b', attrs: {}, children: [], text: '' },
        { name: 'c', attrs: { k: 'v' }, children: [], text: 'inner' },
      ],
    });
  });

  it('normalises literal whitespace in attribute values but keeps character references', () => {
    expect(parseXml('<a m="x\ny\tz" n="x&#10;y&#9;z&#13;"/>').attrs).toEqual({ m: 'x y z', n: 'x\ny\tz\r' });
  });

  it('keeps astral characters such as emoji', () => {
    expect(parseXml('<a t="\u{1F600}">\u{1F600}</a>')).toMatchObject({ attrs: { t: '\u{1F600}' }, text: '\u{1F600}' });
  });

  it('findAll returns every descendant with the name, in document order', () => {
    const root = parseXml('<r><s n="1"><c n="a"/></s><s n="2"><c n="b"/><c n="c"/></s></r>');
    expect(findAll(root, 'c').map((c) => c.attrs.n)).toEqual(['a', 'b', 'c']);
    expect(findAll(root, 's').map((s) => s.attrs.n)).toEqual(['1', '2']);
  });

  it.each([
    ['a bare ampersand', '<a>&</a>', /unescaped &/],
    ['an unknown entity', '<a>&nope;</a>', /unescaped &/],
    ['< inside an attribute', '<a b="<"/>', /< in an attribute value/],
    ['a mismatched closing tag', '<a><b></a>', /mismatched <\/a> for <b>/],
    ['an unclosed element', '<a>', /unclosed <a>/],
    ['two root elements', '<a/><b/>', /content after the root element/],
    ['a control character', '<a>\u0001</a>', /invalid XML character U\+0001/],
    ['a lone surrogate', '<a>\uD800</a>', /invalid XML character U\+d800/],
    ['U+FFFE', '<a t="\uFFFE"/>', /invalid XML character U\+fffe/],
    ['a duplicate attribute', '<a b="1" b="2"/>', /duplicate attribute b/],
    ['an unquoted attribute', '<a b=1/>', /expected a quoted attribute value/],
    ['a reference to an invalid character', '<a>&#1;</a>', /character reference to an invalid XML character/],
    ['a comment', '<!-- c --><a/>', /expected a name/],
    ['CDATA', '<a><![CDATA[x]]></a>', /unsupported markup/],
    [']]> in text', '<a>]]></a>', /]]> in character data/],
    ['attributes with no space between them', '<a b="1"c="2"/>', /expected whitespace before an attribute/],
  ])('rejects %s', (_label, xml, message) => {
    expect(() => parseXml(xml)).toThrow(message);
  });
});
