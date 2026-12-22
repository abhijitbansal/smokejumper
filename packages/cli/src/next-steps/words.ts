import type { Word } from './types';

/** The longest value a hint puts into a command: a longer one is a placeholder, and the line stays one a person can read. */
const MAX_WORD_CHARS = 300;
/** Characters that need no quoting in sh, bash, zsh, fish and PowerShell. A `,` is PowerShell's array operator and a leading `@` its splat, so neither is plain. */
const PLAIN_WORD = /^[A-Za-z0-9_+:./-][A-Za-z0-9_@+:./-]*$/;
/** What cmd.exe takes as one word with no quoting: the plain characters that no other shell reads differently, and no `%`, `@` or `,`. */
const WINDOWS_WORD = /^[A-Za-z0-9_+:./-]+$/;
/**
 * A character that no way of writing a word makes safe in all of sh, bash, zsh, fish, PowerShell and cmd: a quote of any kind (the
 * ASCII ones, a backtick, and U+2018 to U+201F, which PowerShell reads as quotes), a backslash (an escape in fish, a path separator
 * in cmd), `%` (cmd expands it), `!` (history expansion), `^` (cmd's escape) and `&` (a command separator in cmd and PowerShell).
 */
const NEVER_IN_A_HINT = /['"`\\%!^&\u2018-\u201F]/;
/** Control, format (bidi, zero-width, byte order mark), surrogate and unassigned code points, and every space but U+0020. */
const NOT_PRINTABLE = /[\p{C}\p{Z}]/u;

/**
 * A value as one shell word: as it stands when it holds only plain characters, else in single quotes (a POSIX shell and PowerShell
 * expand nothing in them). On Windows only a plain word, with no quoting at all: cmd.exe has no quote that is safe. Null when it
 * cannot be made safe: empty, too long, a leading dash (a program would read it as a flag), a character of `NEVER_IN_A_HINT`, or any
 * control, bidi, zero-width, line-separator, lone-surrogate or non-ASCII space character. Nothing is cleaned up: a value that has to
 * be changed to be safe is not the value the person has, so the hint names a placeholder instead.
 */
export function shellWord(value: string, platform?: NodeJS.Platform): string | null {
  if (value === '' || value.length > MAX_WORD_CHARS || value.startsWith('-')) return null;
  if (NOT_PRINTABLE.test(value.replaceAll(' ', '')) || NEVER_IN_A_HINT.test(value)) return null;
  if (platform === 'win32') return WINDOWS_WORD.test(value) ? value : null;
  return PLAIN_WORD.test(value) ? value : `'${value}'`;
}

export const lit = (text: string): Word => ({ lit: text });
/** A value from outside; `placeholder` names what to type when it cannot be put into a command. */
export const ext = (value: string, placeholder: string): Word => ({ ext: value, placeholder });
export const ph = (name: string): Word => ({ ph: name });

/**
 * What a hint may print of an address: the origin and the path, never user info, a query or a fragment (each may be a password or a
 * token). An address with user info and no query loses the user info; one with a query or a fragment is a placeholder. A value that
 * is not an http(s) address is returned as it is.
 */
function shownAddress(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return value;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return value;
  if (value.includes('?') || value.includes('#')) return null;
  return url.username === '' && url.password === '' ? value : `${url.origin}${url.pathname}`;
}

function renderWord(word: Word, platform: NodeJS.Platform | undefined): string {
  if ('lit' in word) return word.lit;
  if ('ph' in word) return `<${word.ph}>`;
  const shown = shownAddress(word.ext);
  return (shown === null ? null : shellWord(shown, platform)) ?? `<${word.placeholder}>`;
}

/** `prefix` and the words of a command, as one line to paste. */
export function renderCommand(prefix: string, words: readonly Word[], platform?: NodeJS.Platform): string {
  return [prefix, ...words.map((word) => renderWord(word, platform))].join(' ');
}
