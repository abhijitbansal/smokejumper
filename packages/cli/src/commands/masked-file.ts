/**
 * The mask over a text file of a run folder that is sent on (the copy, the zip). The folder is input (D270): a file may be older than
 * the shape of a secret, edited by hand, or downloaded, so every text goes through `redactText` on the way in, as the report does.
 * JSON stays JSON: it is parsed, every string of it is masked (`redactDeep`) and it is printed in the layout it had, so a clean file
 * of the tool (two spaces, a newline at the end) comes out byte for byte. A text that does not parse is masked as text.
 */
import { MAX_SEARCH_CHARS, redactDeep, redactText } from '@smokejumper/core';

/**
 * The most bytes of a file that the mask takes whole. `redactText` searches `MAX_SEARCH_CHARS` characters and cuts the rest with a note,
 * and a byte is at least a character, so a file of this many bytes or fewer is never cut. A larger one is left out, by name.
 */
export const MAX_MASKED_BYTES = MAX_SEARCH_CHARS;

const isJsonFile = (rel: string): boolean => rel.endsWith('.json');

/** A JSON text printed with its indentation grows to at most this many times its size, and this much more: beyond it is printed compact. */
const MAX_GROWTH = 4;
const GROWTH_SLACK = 4096;
const MAX_INDENT = 8;

/** The indentation of a JSON text: the whitespace in front of its first indented line (a tab, or up to 8 spaces), and none for a compact text. */
function indentOf(text: string): string {
  const lead = /\n([ \t]+)\S/.exec(text)?.[1];
  if (lead === undefined) return '';
  return lead.startsWith('\t') ? '\t' : ' '.repeat(Math.min(lead.length, MAX_INDENT));
}

/** How many characters the indentation of `value` adds: the indent once per level for every line of it, counted without printing it. */
function indentCost(value: unknown, unit: number): number {
  let total = 0;
  const stack: Array<[unknown, number]> = [[value, 0]];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const [node, depth] = next;
    if (node === null || typeof node !== 'object') continue;
    for (const child of Object.values(node)) {
      total += (depth + 1) * unit + 1;
      stack.push([child, depth + 1]);
    }
  }
  return total;
}

/**
 * The text of the file `rel`, masked. A JSON text is parsed, masked and printed in the layout it had (compact stays compact, two or four
 * spaces or a tab stay, a newline at the end stays), so masking a file never grows it much: a layout that would grow it is dropped for
 * the compact one. Never throws: a JSON text that cannot be taken apart (nested too deep) is masked as text.
 */
export function maskedText(rel: string, text: string): string {
  if (!isJsonFile(rel)) return redactText(text);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return redactText(text);
  }
  const indent = indentOf(text);
  const space = text.length + indentCost(value, indent.length) > text.length * MAX_GROWTH + GROWTH_SLACK ? '' : indent;
  try {
    return `${JSON.stringify(redactDeep(value), null, space)}${text.endsWith('\n') ? '\n' : ''}`;
  } catch {
    return redactText(text);
  }
}

/** The bytes of the file `rel`, masked: UTF-8 in, UTF-8 out. */
export const maskedBytes = (rel: string, bytes: Buffer): Buffer => Buffer.from(maskedText(rel, bytes.toString('utf8')));
