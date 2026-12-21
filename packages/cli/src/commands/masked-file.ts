/**
 * The mask over a text file of a run folder that is sent on (the copy, the zip). The folder is input (D270): a file may be older than
 * the shape of a secret, edited by hand, or downloaded, so every text goes through `redactText` on the way in, as the report does.
 * JSON stays JSON: it is parsed, every string of it is masked (`redactDeep`) and it is printed as the run writes its files
 * (two spaces, a newline at the end), so a clean file of the tool comes out byte for byte. A text that does not parse is masked as text.
 */
import { MAX_SEARCH_CHARS, redactDeep, redactText } from '@smokejumper/core';

/**
 * The most bytes of a file that the mask takes whole. `redactText` searches `MAX_SEARCH_CHARS` characters and cuts the rest with a note,
 * and a byte is at least a character, so a file of this many bytes or fewer is never cut. A larger one is left out, by name.
 */
export const MAX_MASKED_BYTES = MAX_SEARCH_CHARS;

const isJsonFile = (rel: string): boolean => rel.endsWith('.json');

/** The text of the file `rel`, masked. Never throws: a JSON text that cannot be taken apart (nested too deep) is masked as text. */
export function maskedText(rel: string, text: string): string {
  if (!isJsonFile(rel)) return redactText(text);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return redactText(text);
  }
  try {
    return `${JSON.stringify(redactDeep(value), null, 2)}\n`;
  } catch {
    return redactText(text);
  }
}

/** The bytes of the file `rel`, masked: UTF-8 in, UTF-8 out. */
export const maskedBytes = (rel: string, bytes: Buffer): Buffer => Buffer.from(maskedText(rel, bytes.toString('utf8')));
