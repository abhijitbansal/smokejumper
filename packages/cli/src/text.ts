// A lone high surrogate (no low one after it) or a lone low surrogate (no high one before it)
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
// C0 controls (newline, tab and ESC included) and DEL
const CONTROLS = /[\u0000-\u001f\u007f]+/g;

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
