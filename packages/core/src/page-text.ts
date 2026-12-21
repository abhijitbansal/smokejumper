import { redactText } from './redact';

// Characters that a browser draws as nothing, or that change only the order or the form of the text around them: soft hyphen, combining
// grapheme joiner, Hangul fillers, zero-width characters, direction marks, overrides, invisible operators, variation selectors, tags.
const RUN =
  /[\u00ad\u034f\u115f\u1160\u180b-\u180e\u200b-\u200f\u202d\u202e\u2060-\u2064\u3164\ufe00-\ufe0f\ufeff\uffa0\u{e0000}-\u{e01ef}]+/u;
// The three flags that Unicode spells with tag characters: England, Scotland, Wales
const TAG_FLAG = /\u{1f3f4}\u{e0067}\u{e0062}(?:\u{e0065}\u{e006e}\u{e0067}|\u{e0073}\u{e0063}\u{e0074}|\u{e0077}\u{e006c}\u{e0073})\u{e007f}/u;
const FLAG_OR_RUN = new RegExp(`${TAG_FLAG.source}|${RUN.source}`, 'gu');
/** What ordinary text holds: one of them alone, or the form selector and the joiner inside an emoji. */
const ORDINARY_RUN = /^(?:[^\u202d\u202e\u{e0000}-\u{e01ef}]|[\ufe0e\ufe0f]\u200d)$/u;
/** One variant of a Chinese or Japanese character (`U+E0100` and up), as in names. */
const IDEOGRAPH_VARIANT = /^[\u{e0100}-\u{e01ef}]$/u;
const ENDS_IN_IDEOGRAPH = /\p{Script=Han}$/u;
/** How many characters of one hidden run are written out. */
const SHOWN_HIDDEN = 8;

/**
 * `text` with its hidden characters written as `\u{XXXX}` codes. A page can hold text that nobody sees and a model still reads
 * (tag characters, runs of zero-width characters), so a person who opens the saved text must see what the model gets. What ordinary
 * text needs stays: emoji, flags, a joiner in a Persian word, a variant of a Japanese character. Limit: a hidden character that stands
 * alone between two visible ones is left, because real pages are full of them.
 */
export function showHiddenCharacters(text: string): string {
  return text.replace(FLAG_OR_RUN, (run: string, offset: number) => {
    if (run.startsWith('\u{1f3f4}') || ORDINARY_RUN.test(run)) return run;
    if (IDEOGRAPH_VARIANT.test(run) && ENDS_IN_IDEOGRAPH.test(text.slice(Math.max(0, offset - 2), offset))) return run;
    const characters = [...run];
    const codes = characters.slice(0, SHOWN_HIDDEN).map((c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`);
    const more = characters.length - codes.length;
    return `${codes.join('')}${more > 0 ? `[${more} more hidden characters]` : ''}`;
  });
}

/**
 * The page text as a run saves it for a model to read: redacted, hidden characters shown, then cut at `maxChars` with a `[truncated]`
 * mark. The cut comes last: a cut first could split user info before its "@" and leave part of the password (D232).
 */
export function savedPageText(snapshot: string, maxChars: number): string {
  const text = showHiddenCharacters(redactText(snapshot));
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[truncated]` : text;
}
