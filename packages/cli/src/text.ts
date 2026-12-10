import { redactText } from '@smokejumper/core';

// A lone high surrogate (no low one after it) or a lone low surrogate (no high one before it)
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
// C0 controls (newline, tab and ESC included) and DEL
const CONTROLS = /[\u0000-\u001f\u007f]+/g;

// `user:password@` with no `scheme://` before it, up to the last `@` of the word (a password may hold `@`):
// - at the start of a word, a URL typed without its scheme (`new URL` reads `ci:` as the scheme). The password may hold a
//   `/` too (`ci:pa/ss@host`); `:` followed by `//` is a scheme and is left to `redactText`. Cost: `localhost:3000/a@b`
//   typed without a scheme reads as user info and loses its first part in the error line.
// - after a `/`, a protocol-relative `//user:password@host`, whose password holds no `/`.
const BARE_USER_INFO = /(?<=^|[\s"'])[^\s/?#@:"'<>]+:(?!\/\/)[^\s?#"'<>]+@|(?<=\/)[^\s/?#@:"'<>]+:[^\s/?#"'<>]+@/g;

/**
 * A URL that a user typed, for an error line: `redactText` (user info after `scheme://`, sensitive query values), then
 * the user info that has no `scheme://` in front of it. A typed value that is rejected may be any of these shapes.
 */
export function redactTyped(text: string): string {
  return redactText(text).replace(BARE_USER_INFO, 'REDACTED@');
}

/** The first line of an error message, or `unknown error` when it has none (`''.split('\n')[0]` is `''`, which `??` keeps). */
export function firstLine(message: string): string {
  return message.split('\n')[0] || 'unknown error';
}

/**
 * One line of text that a terminal or a CI log reads as plain text. A value from a report or a diff may hold a
 * newline followed by `::error::...` (a GitHub Actions workflow command) or an ANSI escape (a spoofed line), so each
 * run of control characters becomes one space and a lone surrogate is dropped. Use it on every untrusted value that
 * is written to stderr.
 */
export function plainLine(text: string): string {
  return text.replace(LONE_SURROGATE, '').replace(CONTROLS, ' ');
}
