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

/** The text being read and the offset of the next character; every failure names that offset. */
class Cursor {
  pos = 0;
  constructor(readonly xml: string) {}

  fail(message: string): never {
    throw new Error(`${message} at offset ${this.pos}`);
  }

  skipSpace(): boolean {
    const start = this.pos;
    while (this.pos < this.xml.length && ' \t\r\n'.includes(this.xml[this.pos] as string)) this.pos++;
    return this.pos > start;
  }

  readName(): string {
    NAME.lastIndex = this.pos;
    const m = NAME.exec(this.xml);
    if (!m) return this.fail('expected a name');
    this.pos += m[0].length;
    return m[0];
  }

  expect(literal: string): void {
    if (!this.xml.startsWith(literal, this.pos)) this.fail(`expected ${JSON.stringify(literal)}`);
    this.pos += literal.length;
  }
}

/** One `name="value"` pair, with the attribute-value normalisation of XML, added to `attrs`. */
function readAttribute(cur: Cursor, attrs: Record<string, string>): void {
  const attr = cur.readName();
  if (Object.hasOwn(attrs, attr)) cur.fail(`duplicate attribute ${attr}`);
  cur.skipSpace();
  cur.expect('=');
  cur.skipSpace();
  const quote = cur.xml[cur.pos];
  if (quote !== '"' && quote !== "'") return cur.fail('expected a quoted attribute value');
  const end = cur.xml.indexOf(quote, cur.pos + 1);
  if (end === -1) return cur.fail('unterminated attribute value');
  const raw = cur.xml.slice(cur.pos + 1, end);
  if (raw.includes('<')) cur.fail('< in an attribute value');
  attrs[attr] = decode(raw.replace(/\r\n|[\t\n\r]/g, ' '));
  cur.pos = end + 1;
}

/** The name and attributes of a start tag, up to and including its `>` or `/>`. */
function readStartTag(cur: Cursor): { name: string; attrs: Record<string, string>; selfClosing: boolean } {
  cur.expect('<');
  const name = cur.readName();
  const attrs: Record<string, string> = {};
  for (;;) {
    const spaced = cur.skipSpace();
    if (cur.xml.startsWith('/>', cur.pos)) {
      cur.pos += 2;
      return { name, attrs, selfClosing: true };
    }
    if (cur.xml[cur.pos] === '>') {
      cur.pos++;
      return { name, attrs, selfClosing: false };
    }
    if (!spaced) cur.fail('expected whitespace before an attribute');
    readAttribute(cur, attrs);
  }
}

function readElement(cur: Cursor): XmlElement {
  const { name, attrs, selfClosing } = readStartTag(cur);
  if (selfClosing) return { name, attrs, children: [], text: '' };
  const children: XmlElement[] = [];
  let text = '';
  for (;;) {
    if (cur.pos >= cur.xml.length) cur.fail(`unclosed <${name}>`);
    if (cur.xml.startsWith('</', cur.pos)) {
      cur.pos += 2;
      const closing = cur.readName();
      if (closing !== name) cur.fail(`mismatched </${closing}> for <${name}>`);
      cur.skipSpace();
      cur.expect('>');
      return { name, attrs, children, text };
    }
    if (cur.xml.startsWith('<!', cur.pos) || cur.xml.startsWith('<?', cur.pos)) cur.fail('unsupported markup');
    if (cur.xml[cur.pos] === '<') {
      children.push(readElement(cur));
      continue;
    }
    const next = cur.xml.indexOf('<', cur.pos);
    if (next === -1) cur.fail(`unclosed <${name}>`);
    const raw = cur.xml.slice(cur.pos, next);
    if (raw.includes(']]>')) cur.fail(']]> in character data');
    text += decode(raw.replace(/\r\n?/g, '\n'));
    cur.pos = next;
  }
}

export function parseXml(xml: string): XmlElement {
  const bad = INVALID_CHAR.exec(xml);
  if (bad) throw new Error(`invalid XML character U+${(bad[0].codePointAt(0) as number).toString(16).padStart(4, '0')} at offset ${bad.index}`);
  const cur = new Cursor(xml);
  if (xml.startsWith('<?xml')) {
    const end = xml.indexOf('?>');
    if (end === -1) cur.fail('unterminated XML declaration');
    cur.pos = end + 2;
  }
  cur.skipSpace();
  const root = readElement(cur);
  cur.skipSpace();
  if (cur.pos !== xml.length) cur.fail('content after the root element');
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
