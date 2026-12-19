import { escapeHtml } from '../escape';

/**
 * The characters of JSON text that can end or confuse a `<script>` element, and what is written instead. The two line
 * separators are built from their code points: written as themselves they are line breaks in a regular expression.
 */
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);
const ESCAPES: ReadonlyMap<string, string> = new Map([
  ['<', '\\u003c'],
  ['>', '\\u003e'],
  ['&', '\\u0026'],
  [LINE_SEPARATOR, '\\u2028'],
  [PARAGRAPH_SEPARATOR, '\\u2029'],
]);
const NEEDS_ESCAPE = new RegExp(`[${[...ESCAPES.keys()].join('')}]`, 'g');

/** JSON text for a <script type="application/json"> element: `<`, `>`, `&`, U+2028 and U+2029 are written as \u escapes, so no value can end the element. */
export function embedJson(value: unknown): string {
  // JSON.stringify gives undefined for a value JSON cannot hold (undefined, a function); the block holds null then
  const text = JSON.stringify(value) ?? 'null';
  return text.replace(NEEDS_ESCAPE, (character) => ESCAPES.get(character)!);
}

/** `<script type="application/json" id="${id}">${embedJson(value)}</script>` */
export function dataBlock(id: string, value: unknown): string {
  return `<script type="application/json" id="${escapeHtml(id)}">${embedJson(value)}</script>`;
}
