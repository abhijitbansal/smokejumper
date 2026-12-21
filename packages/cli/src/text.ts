import { redactText } from '@smokejumper/core';

// A lone high surrogate (no low one after it) or a lone low surrogate (no high one before it)
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
// C0 controls (newline, tab and ESC included), DEL and the C1 controls (U+009B is an 8-bit CSI)
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]+/g;
// The bidi marks (U+200E, U+200F, U+061C), embeddings and overrides (U+202A to U+202E) and isolates (U+2066 to U+2069): they
// reorder what a terminal shows
const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
// U+2028 and U+2029 start a new line in some viewers of a log
const LINE_SEPARATORS = /[\u2028\u2029]/g;

// `user:password@` with no `scheme://` before it, up to the last `@` of the word (a password may hold `@`):
// - at the start of a word, a URL typed without its scheme (`new URL` reads `ci:` as the scheme). The password may hold a
//   `/` too (`ci:pa/ss@host`); `:` followed by `//` is a scheme and is left to `redactText`. Cost: `localhost:3000/a@b`
//   typed without a scheme reads as user info and loses its first part in the error line.
// - after a `/`, a protocol-relative `//user:password@host`, whose password holds no `/`.
const BARE_USER_INFO = /(?<=^|[\s"'])[^\s/?#@:"'<>]+:(?!\/\/)[^\s?#"'<>]+@|(?<=\/)[^\s/?#@:"'<>]+:[^\s/?#"'<>]+@/g;

// A `scheme://` word, up to the first quote, space or angle bracket.
const SCHEME_WORD = /([a-z][a-z0-9+.-]*:\/\/)([^\s"'<>]*)/gi;

function parses(word: string): boolean {
  try {
    new URL(word);
    return true;
  } catch {
    return false;
  }
}

/**
 * `scheme://user:pa/ss@host/x`: a password with `/`, `#` or `?` ends the authority for the URL standard, so `new URL`
 * rejects the word. A rejected typed value is echoed in an error line, so everything up to the last `@` of the word
 * counts as user info. A word that parses is left alone (`https://host/a@b` keeps its `@`).
 * Cost: a rejected URL with an `@` in its path loses the part before it. A password that starts with a number and then
 * a `/` (`ci:123/ss@host`) parses as host and port, and is not seen here.
 */
function redactRejectedUserInfo(text: string): string {
  return text.replace(SCHEME_WORD, (word: string, scheme: string, rest: string) => {
    const lastAt = rest.lastIndexOf('@');
    if (lastAt < 0 || parses(word)) return word;
    return `${scheme}REDACTED@${rest.slice(lastAt + 1)}`;
  });
}

/**
 * A URL that a user typed, for an error line: `redactText` (user info after `scheme://`, sensitive query values), then
 * a rejected `scheme://` word read to its last `@`, then the user info that has no `scheme://` in front of it. A typed
 * value that is rejected may be any of these shapes.
 */
export function redactTyped(text: string): string {
  return redactRejectedUserInfo(redactText(text)).replace(BARE_USER_INFO, 'REDACTED@');
}

export { firstLine } from './first-line';

/**
 * One line of text that a terminal or a CI log reads as plain text. A value from a report or a diff may hold a
 * newline followed by `::error::...` (a GitHub Actions workflow command) or an ANSI escape (a spoofed line), so each
 * run of control characters (C0, DEL and C1) becomes one space, a lone surrogate, a bidi control and a line or paragraph
 * separator are dropped. Use it on every untrusted value that is written to stderr.
 */
export function plainLine(text: string): string {
  return text.replace(LONE_SURROGATE, '').replace(BIDI_CONTROLS, '').replace(LINE_SEPARATORS, '').replace(CONTROLS, ' ');
}

// DEL and the C1 controls: the part of CONTROLS that JSON.stringify does not escape (it escapes U+0000 to U+001F)
const UNESCAPED_CONTROLS = /[\u007f-\u009f]+/g;

// What a terminal acts on and JSON.stringify leaves raw: DEL, the C1 controls and the bidi controls
const RAW_IN_JSON = /[\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const escapedInJson = (text: string): string => text.replace(RAW_IN_JSON, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/**
 * `JSON.stringify(value, null, 2)` in which every DEL, C1 and bidi control is written as its `\uXXXX` escape. JSON.stringify
 * escapes C0 only, so a stored U+009B would reach a terminal as a CSI. The result parses to the same value.
 */
export function jsonText(value: unknown): string {
  return escapedInJson(JSON.stringify(value, null, 2));
}

/** `jsonText` on one line: `JSON.stringify(value)` with the same escapes. */
export const compactJsonText = (value: unknown): string => escapedInJson(JSON.stringify(value));

/**
 * `text` without what a terminal acts on and JSON does not escape: each run of DEL and C1 controls (U+009B is an 8-bit CSI) becomes
 * one space and a bidi control is dropped, as `plainLine` does. A newline, a tab and the other C0 controls stay (a JSON string escapes
 * them) and so does a lone surrogate (JSON escapes it too), so a text is kept as it was where it is safe to write as it is.
 */
export function withoutTerminalControls(text: string): string {
  return text.replace(BIDI_CONTROLS, '').replace(UNESCAPED_CONTROLS, ' ');
}
