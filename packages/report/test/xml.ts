/**
 * A strict, minimal XML 1.0 parser for checking renderJunit's output: an optional declaration,
 * one root element, attributes, character data and the five entity and numeric character
 * references. It throws wherever a conforming parser must (an unescaped `&` or `<`, a character
 * outside the XML Char production, a mismatched or unclosed tag, a second root, a duplicate
 * attribute) and on constructs renderJunit never writes (comments, CDATA, doctype).
 * Attribute values get XML's normalisation: literal tab, CR and LF become spaces, while the
 * references `&#9;`, `&#10;` and `&#13;` keep their characters.
 */
export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** Decoded character data directly inside this element, in document order. */
  text: string;
}

const NAME = /[A-Za-z_:][\w.:-]*/y;
const REFERENCE = /&(?:(lt|gt|amp|quot|apos)|#([0-9]+)|#x([0-9a-fA-F]+));/y;
const INVALID_CHAR = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function isXmlChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

function decode(raw: string): string {
  let out = '';
  let i = 0;
  for (;;) {
    const amp = raw.indexOf('&', i);
    if (amp === -1) return out + raw.slice(i);
    out += raw.slice(i, amp);
    REFERENCE.lastIndex = amp;
    const m = REFERENCE.exec(raw);
    if (!m) throw new Error(`unescaped & in ${JSON.stringify(raw.slice(amp, amp + 12))}`);
    if (m[1] !== undefined) {
      out += ENTITIES[m[1]];
    } else {
      const code = m[2] !== undefined ? Number.parseInt(m[2], 10) : Number.parseInt(m[3] as string, 16);
      if (!isXmlChar(code)) throw new Error(`character reference to an invalid XML character: ${m[0]}`);
      out += String.fromCodePoint(code);
    }
    i = amp + m[0].length;
  }
}

export function parseXml(xml: string): XmlElement {
  const bad = INVALID_CHAR.exec(xml);
  if (bad) throw new Error(`invalid XML character U+${(bad[0].codePointAt(0) as number).toString(16).padStart(4, '0')} at offset ${bad.index}`);
  let pos = 0;
  const fail = (message: string): never => {
    throw new Error(`${message} at offset ${pos}`);
  };
  const skipSpace = (): boolean => {
    const start = pos;
    while (pos < xml.length && ' \t\r\n'.includes(xml[pos] as string)) pos++;
    return pos > start;
  };
  const readName = (): string => {
    NAME.lastIndex = pos;
    const m = NAME.exec(xml);
    if (!m) return fail('expected a name');
    pos += m[0].length;
    return m[0];
  };
  const expect = (literal: string): void => {
    if (!xml.startsWith(literal, pos)) fail(`expected ${JSON.stringify(literal)}`);
    pos += literal.length;
  };

  function parseElement(): XmlElement {
    expect('<');
    const name = readName();
    const attrs: Record<string, string> = {};
    for (;;) {
      const spaced = skipSpace();
      if (xml.startsWith('/>', pos)) {
        pos += 2;
        return { name, attrs, children: [], text: '' };
      }
      if (xml[pos] === '>') {
        pos++;
        break;
      }
      if (!spaced) fail('expected whitespace before an attribute');
      const attr = readName();
      if (Object.hasOwn(attrs, attr)) fail(`duplicate attribute ${attr}`);
      skipSpace();
      expect('=');
      skipSpace();
      const quote = xml[pos];
      if (quote !== '"' && quote !== "'") return fail('expected a quoted attribute value');
      const end = xml.indexOf(quote, pos + 1);
      if (end === -1) return fail('unterminated attribute value');
      const raw = xml.slice(pos + 1, end);
      if (raw.includes('<')) fail('< in an attribute value');
      attrs[attr] = decode(raw.replace(/\r\n|[\t\n\r]/g, ' '));
      pos = end + 1;
    }
    const children: XmlElement[] = [];
    let text = '';
    for (;;) {
      if (pos >= xml.length) fail(`unclosed <${name}>`);
      if (xml.startsWith('</', pos)) {
        pos += 2;
        const closing = readName();
        if (closing !== name) fail(`mismatched </${closing}> for <${name}>`);
        skipSpace();
        expect('>');
        return { name, attrs, children, text };
      }
      if (xml.startsWith('<!', pos) || xml.startsWith('<?', pos)) fail('unsupported markup');
      if (xml[pos] === '<') {
        children.push(parseElement());
        continue;
      }
      const next = xml.indexOf('<', pos);
      if (next === -1) fail(`unclosed <${name}>`);
      const raw = xml.slice(pos, next);
      if (raw.includes(']]>')) fail(']]> in character data');
      text += decode(raw.replace(/\r\n?/g, '\n'));
      pos = next;
    }
  }

  if (xml.startsWith('<?xml')) {
    const end = xml.indexOf('?>');
    if (end === -1) fail('unterminated XML declaration');
    pos = end + 2;
  }
  skipSpace();
  const root = parseElement();
  skipSpace();
  if (pos !== xml.length) fail('content after the root element');
  return root;
}

/** Every element named `name` below `root`, depth first, in document order. */
export function findAll(root: XmlElement, name: string): XmlElement[] {
  const found: XmlElement[] = [];
  const walk = (el: XmlElement) => {
    for (const child of el.children) {
      if (child.name === name) found.push(child);
      walk(child);
    }
  };
  walk(root);
  return found;
}
