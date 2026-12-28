/** Text of a run or of a page as it is written into Markdown: one line that renders as itself. */

// Backslash escapes make each of these literal in GitHub Markdown: code spans, emphasis,
// strikethrough, links and images, table pipes, math, and the backslash itself.
const MARKDOWN_PUNCTUATION = /[\\`*_~[\]|$]/g;
const CONTROL = /[\u0000-\u001f\u007f]/g;
// With the u flag a valid pair is one code point, so only unpaired halves match.
export const LONE_SURROGATE = /[\uD800-\uDFFF]/gu;
// A zero-width space after the @ keeps GitHub from turning page text into a mention.
const MENTION = /(^|[^\w])@(?=\w)/g;

/** One line of text: newlines and tabs become spaces, control characters and lone surrogates go. */
export function oneLine(value: unknown): string {
  return String(value).replace(/\r\n?|\n|\t/g, ' ').replace(CONTROL, '').replace(LONE_SURROGATE, '');
}

/** One line of text that renders as itself, for a text that is already bounded. */
export function escapeMarkdown(text: string): string {
  return oneLine(text)
    .replace(MARKDOWN_PUNCTUATION, '\\$&')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(MENTION, '$1@\u200B')
    .replace(/:\/\//g, '://\u200B')
    .replace(/www\./gi, (m) => `${m}\u200B`)
    .replace(/#(?=\d)/g, '#\u200B');
}

/**
 * A one-line value inside an inline code span (already `oneLine`d or `clip`ped by the caller): markup is
 * literal there, so no escaping; the fence is one backtick longer than the longest run of
 * backticks in the text, which keeps the text from ending the span. An empty text becomes one space: two bare
 * backticks are an unclosed fence that could pair with a later fence and pull the text between them out of its span.
 */
export function codeSpan(text: string): string {
  if (text === '') return '` `';
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  if (longestRun === 0) return `\`${text}\``;
  const fence = '`'.repeat(longestRun + 1);
  return `${fence} ${text} ${fence}`;
}
