import type { Word } from './types';

/** The longest value a hint puts into a command: a longer one is a placeholder, and the line stays one a person can read. */
const MAX_WORD_CHARS = 300;
/** Characters that need no quoting in any shell, `-` aside (a word may not start with it). */
const PLAIN_WORD = /^[A-Za-z0-9_@%+:,./-]+$/;
/** Control, format (bidi, zero-width, byte order mark), surrogate and unassigned code points, and every space but U+0020. */
const NOT_PRINTABLE = /[\p{C}\p{Z}]/u;

/**
 * A value as one shell word: as it stands when it holds only safe characters, else in single quotes (a shell expands nothing in them,
 * and each `'` inside becomes `'\''`). Null when it cannot be made safe: empty, too long, a leading dash (a program would read it as
 * a flag), or any control, bidi, zero-width, line-separator, lone-surrogate or non-ASCII space character. Nothing is cleaned up: a
 * value that has to be changed to be safe is not the value the person has, so the hint names a placeholder instead.
 */
export function shellWord(value: string): string | null {
  if (value === '' || value.length > MAX_WORD_CHARS || value.startsWith('-')) return null;
  if (NOT_PRINTABLE.test(value.replaceAll(' ', ''))) return null;
  return PLAIN_WORD.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

export const lit = (text: string): Word => ({ lit: text });
/** A value from outside; `placeholder` names what to type when it cannot be put into a command. */
export const ext = (value: string, placeholder: string): Word => ({ ext: value, placeholder });
export const ph = (name: string): Word => ({ ph: name });

function renderWord(word: Word): string {
  if ('lit' in word) return word.lit;
  if ('ph' in word) return `<${word.ph}>`;
  return shellWord(word.ext) ?? `<${word.placeholder}>`;
}

/** `prefix` and the words of a command, as one line to paste. */
export function renderCommand(prefix: string, words: readonly Word[]): string {
  return [prefix, ...words.map(renderWord)].join(' ');
}
