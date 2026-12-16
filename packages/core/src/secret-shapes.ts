/**
 * The secrets the run knows by their shape (D283). They live in `core` so `redactText` can mask them in every string that
 * leaves a run, and the `security` check reports them from the same list. Every pattern starts at a literal prefix behind
 * a lookbehind, so a long hostile run is read once. The patterns are shared global regexes: use them with `replace` or
 * `matchAll` only, never `test` or `exec`, which keep `lastIndex` between calls.
 */

export const REDACTED = 'REDACTED';

export type SecretKind =
  | 'pem-private-key'
  | 'aws-access-key-id'
  | 'github-token'
  | 'stripe-live-secret-key'
  | 'slack-token'
  | 'google-api-key'
  | 'jwt';

export interface SecretShape {
  readonly kind: SecretKind;
  readonly label: string;
  readonly pattern: RegExp;
  /** Whether a page that holds it is a finding. A JWT in a page is often a public one, so it is a URL shape only. */
  readonly inPage: boolean;
}

const PEM_KIND = '(?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY';
const BR = String.raw`<br(?![A-Za-z])[^<>]{0,200}>`;
// a line break written as text: `\n`, `\r`, `\u000a`, `\u000d` or `\x0a`, with the backslashes that JSON inside JSON adds
const WRITTEN_BREAK = String.raw`\\{1,64}(?:[rn]|u000[aAdD]|x0[aAdD])`;
// or as an HTML character reference, or percent-encoded
const ENTITY_BREAK = String.raw`&#(?:1[03]|[xX]0{0,4}[aAdD]);`;
const ENCODED_BREAK = String.raw`%0[aAdD]`;
// a header of a traditional encrypted key. Its value holds no space but after a comma, and ends at a space too (a text
// snapshot puts a whole key on one line), so a run of headers is read one way only
const HEADER_WORD = String.raw`[A-Za-z0-9][A-Za-z0-9-]{0,99}`;
const PEM_HEADER = String.raw`(?:Proc-Type|DEK-Info):[ \t]{0,20}${HEADER_WORD}(?:, ?${HEADER_WORD}){0,4}(?=[\s<\\&%]|$)`;
// a header line alone is documentation, not a key: at least 16 base64 characters must follow it, after line breaks (real,
// written, or `<br>`) and the two headers.
// The text is a page's, so every part of the gap is read one way only, or a run of them could be split in exponentially
// many ways
const PEM_GAP = String.raw`(?:\s|${WRITTEN_BREAK}|${ENTITY_BREAK}|${ENCODED_BREAK}|${BR}|${PEM_HEADER})*`;
const PEM_KEY_STARTS = String.raw`(?=${PEM_GAP}(?:[A-Za-z0-9+/]|\\/){16})`;
// the body stops at a run of five dashes, so the block is one match. Plain characters are one class loop and only a
// dash, a `<br>` or a character reference takes a step of its own, at most 20,000 of them: a key of any length fills no
// backtracking stack.
// `%` is in the class so that a character written as `%2B` does not end the block with the rest of the key unmasked
const PEM_CHARS = String.raw`[A-Za-z0-9+/=%\\\s:,]*`;
const PEM_BODY = String.raw`${PEM_CHARS}(?:(?:-(?!----)|${BR}|${ENTITY_BREAK})${PEM_CHARS}){0,20000}`;
const PEM = new RegExp(`-----BEGIN ${PEM_KIND}-----${PEM_KEY_STARTS}${PEM_BODY}(?:-----END ${PEM_KIND}-----)?`, 'g');

// an escape in front of a secret ends in a letter or a digit: `\n` in JSON text, `"`, `\x22`, an ANSI colour code
const ESCAPE_END = String.raw`\\[bfnrtv]|\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}|\x1b\[[0-9;]{0,20}m`;
/** A match of `shape` that starts after no character of `alphabet`, or right after an escape. */
const shaped = (alphabet: string, shape: string): RegExp => new RegExp(`(?:(?<![${alphabet}])|(?<=${ESCAPE_END}))${shape}`, 'g');

export const SECRET_SHAPES: readonly SecretShape[] = [
  { kind: 'pem-private-key', label: 'PEM private key', pattern: PEM, inPage: true },
  { kind: 'aws-access-key-id', label: 'AWS access key id', pattern: shaped('A-Z0-9', String.raw`(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])`), inPage: true },
  {
    kind: 'github-token',
    label: 'GitHub token',
    pattern: shaped('A-Za-z0-9_', String.raw`(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{82})(?![A-Za-z0-9_])`),
    inPage: true,
  },
  { kind: 'stripe-live-secret-key', label: 'Stripe live secret key', pattern: shaped('A-Za-z0-9_', String.raw`(?:sk|rk)_live_[A-Za-z0-9]{24,}`), inPage: true },
  { kind: 'slack-token', label: 'Slack token', pattern: shaped('A-Za-z0-9-', String.raw`xox[abprs]-[A-Za-z0-9-]{10,}`), inPage: true },
  { kind: 'google-api-key', label: 'Google API key', pattern: shaped('A-Za-z0-9_-', String.raw`AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])`), inPage: true },
  { kind: 'jwt', label: 'JWT', pattern: shaped('A-Za-z0-9_-', String.raw`eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`), inPage: false },
];

export const SHOWN_CHARS = 4;

export interface SecretHit {
  readonly kind: SecretKind;
  readonly label: string;
  /** `<label> <first 4>…REDACTED`. There is no field that holds the match, so no caller can print it by accident. */
  readonly shown: string;
}

/** The literal start of every shape: text with none of these holds no secret, and most text holds none. */
const MAY_HOLD_SHAPE = /-----BEGIN |AKIA|ASIA|gh[pousr]_|github_pat_|sk_live_|rk_live_|xox[abprs]-|AIza|eyJ/;

const masked = (match: string): string => `${match.slice(0, SHOWN_CHARS)}…${REDACTED}`;

/**
 * Every match in `text`, in order of position. `kinds` narrows the shapes tried. A match whose exact text is also a
 * match in `exempt` is left out (the compare happens in here, so no caller ever holds a matched text).
 */
export function findSecrets(input: string, options: { kinds?: readonly SecretKind[]; exempt?: string } = {}): SecretHit[] {
  const text = boundedText(input).head;
  if (!MAY_HOLD_SHAPE.test(text)) return [];
  const { kinds, exempt = '' } = options;
  const found: Array<SecretHit & { at: number }> = [];
  for (const { kind, label, pattern } of SECRET_SHAPES) {
    if (kinds && !kinds.includes(kind)) continue;
    const skipped = new Set(Array.from(exempt.matchAll(pattern), (m) => m[0]));
    for (const m of text.matchAll(pattern)) {
      if (!skipped.has(m[0])) found.push({ kind, label, shown: `${label} ${masked(m[0])}`, at: m.index });
    }
  }
  return found.sort((a, b) => a.at - b.at).map(({ kind, label, shown }) => ({ kind, label, shown }));
}

/** The most characters of one text that are searched. What lies beyond is cut away, never passed on unsearched. */
export const MAX_SEARCH_CHARS = 8_000_000;
/** Room for the note, so that a text that was cut once is not cut again. */
const NOTE_ROOM = 200;
/** A character that can be part of a secret: a cut is made before a run of them, never inside it. */
const TOKEN_CHAR = /[A-Za-z0-9_.%+/=\\-]/;

export const notSearched = (chars: number): string => `…[${chars} characters not shown: too long to search for secrets]`;

/** The first `max` characters of `text`, less the token that the cut would split (all of it, when it is one token). */
export function wholeTokens(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  while (end > 0 && TOKEN_CHAR.test(text[end - 1] as string)) end -= 1;
  return text.slice(0, end);
}

// What ends the user info of a URL: the authority stops at one of these (see `USER_INFO` in `redact.ts`)
const AUTHORITY_END = /[\s/?#"'<>]/;
const SCHEME_CHAR = /[A-Za-z0-9+.-]/;

/**
 * The first `max` characters of `text`, less the token the cut would split, and less the whole URL it would split: a
 * password may hold characters that end a token (`!`), and without its `@` the start of it is not known to be one. A URL is
 * split when no character that ends its authority stands between its `://` and the cut. Only the last `://` can be one, and
 * a text with no whitespace (a minified script) keeps all that stands before it.
 */
export function wholeHead(text: string, max: number): string {
  const head = wholeTokens(text, max);
  if (text.length <= max) return head;
  const slashes = head.lastIndexOf('://');
  if (slashes < 0 || AUTHORITY_END.test(head.slice(slashes + 3))) return head;
  let start = slashes;
  while (start > 0 && SCHEME_CHAR.test(head[start - 1] as string)) start -= 1;
  return head.slice(0, start);
}

/** The part of `text` that is searched, and the note that stands for the rest (empty when nothing is cut). */
export function boundedText(text: string): { head: string; note: string } {
  if (text.length <= MAX_SEARCH_CHARS) return { head: text, note: '' };
  const head = wholeHead(text, MAX_SEARCH_CHARS - NOTE_ROOM);
  return { head, note: notSearched(text.length - head.length) };
}

/**
 * A stretch of a text and what stands in its place. Every redaction rule finds its spans on the original text; nothing
 * reads another rule's output (D291), so the order of the rules cannot matter.
 */
export interface Span {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** The text is the bare `REDACTED`: it wins over a shape's `<first 4>…REDACTED` where two spans start together. */
  readonly hides: boolean;
}

/** A span that stands for the whole of its match. */
export const hiddenSpan = (start: number, end: number): Span => ({ start, end, text: REDACTED, hides: true });
const shownSpan = (start: number, match: string): Span => ({ start, end: start + match.length, text: masked(match), hides: false });

/**
 * `text` with its spans replaced. Spans that overlap or touch are one span: it runs from the first start to the last end
 * and is replaced by what the span that starts first says (a tie goes to the one that hides). So a secret that another
 * secret overlaps is masked together with it, and nothing of either is left in between.
 */
export function applySpans(text: string, spans: readonly Span[]): string {
  if (spans.length === 0) return text;
  const ordered = [...spans].sort((a, b) => a.start - b.start || Number(b.hides) - Number(a.hides));
  let out = '';
  let copied = 0;
  let current = ordered[0] as Span;
  let end = current.end;
  const flush = (): void => {
    out += text.slice(copied, current.start) + current.text;
    copied = end;
  };
  for (const span of ordered.slice(1)) {
    if (span.start <= end) {
      end = Math.max(end, span.end);
      continue;
    }
    flush();
    current = span;
    end = span.end;
  }
  flush();
  return out + text.slice(copied);
}

/** The spans of every secret known by its shape in `text` (a private key included), all found on `text` as it stands. */
export function shapeSpans(text: string): Span[] {
  if (!MAY_HOLD_SHAPE.test(text)) return [];
  return SECRET_SHAPES.flatMap(({ pattern }) => Array.from(text.matchAll(pattern), (m) => shownSpan(m.index, m[0])));
}

// A secret cut by a library ends in `...` (axe) or `…` (Playwright's element previews), but not the `…` that a mask itself
// writes. What stands between its prefix and the cut is one run of the characters that any shape holds.
const CUT_RUN = /[A-Za-z0-9_.-]+/g;
const CUT_PREFIX = /gh[pousr]_|github_pat_|sk_live_|rk_live_|xox[abprs]-|AIza|AKIA|ASIA|eyJ/g;
const DOTS = /\.{3,}/g;
/**
 * How many characters after its prefix a cut token can have: the longest length of the shape. A token of an AWS key id,
 * a Google key or a short prefix is longer than the shape in only one case, a token with more characters stuck to it,
 * and the old bound of 64 covered that, so it stays. A Stripe key, a Slack token and a JWT have no longest length.
 */
function cutReach(prefix: string): number {
  if (prefix === 'github_pat_') return 82;
  if (prefix.startsWith('gh')) return 255;
  if (prefix === 'AIza' || prefix === 'AKIA' || prefix === 'ASIA') return 64;
  return Number.POSITIVE_INFINITY;
}

/** The index of the last of `starts` that is at or before `limit`, or -1. */
function lastAtOrBefore(starts: readonly number[], limit: number): number {
  let low = 0;
  let high = starts.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((starts[mid] as number) <= limit) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}

/** The spans of one run of shape characters (`word`, at `at` in the text) that a known prefix starts and a cut ends. */
function cutSpansOfRun(word: string, at: number, endsInEllipsis: boolean): Span[] {
  const dotStarts: number[] = [];
  const dotEnds: number[] = [];
  for (const m of word.matchAll(DOTS)) {
    dotStarts.push(m.index);
    dotEnds.push(m.index + m[0].length);
  }
  const spans: Span[] = [];
  let spent = 0;
  for (const m of word.matchAll(CUT_PREFIX)) {
    if (m.index < spent) continue;
    const first = m.index + m[0].length;
    const last = first + cutReach(m[0]);
    // the cut is the end of the run when `…` follows it, else the last `...` that stands within reach (greedy, as a
    // longer secret is more of it masked)
    let cut = endsInEllipsis && word.length <= last ? word.length : -1;
    if (cut < 0) {
      const dots = lastAtOrBefore(dotStarts, last);
      if (dots >= 0) cut = Math.min(last, (dotEnds[dots] as number) - 3);
    }
    if (cut < first) continue;
    spans.push(shownSpan(at + m.index, word.slice(m.index, cut)));
    spent = cut;
  }
  return spans;
}

/**
 * The spans of a secret that a library already cut short (axe cuts an attribute value to 20 characters and adds `...`,
 * Playwright cuts an element preview at 500 characters with `…`): the start of a secret has no shape left, so a known
 * prefix in front of the cut is masked from its fifth character to the cut, whatever the length of what stands between
 * (up to the longest length of the shape; Playwright's cut can fall anywhere in a token). Each run of shape characters
 * is read once and each prefix in it once, so the work is linear.
 */
export function cutShapeSpans(text: string): Span[] {
  if (!MAY_HOLD_SHAPE.test(text)) return [];
  const spans: Span[] = [];
  for (const run of text.matchAll(CUT_RUN)) {
    const word = run[0];
    const end = run.index + word.length;
    const endsInEllipsis = text[end] === '…' && !text.startsWith(REDACTED, end + 1);
    if (!endsInEllipsis && !word.includes('...')) continue;
    for (const span of cutSpansOfRun(word, run.index, endsInEllipsis)) spans.push(span);
  }
  return spans;
}

/** `text` with a secret cut short by a library masked on its prefix (see `cutShapeSpans`). */
export function maskCutShapes(text: string): string {
  return applySpans(text, cutShapeSpans(text));
}

/** `maskSecrets` for a text that is already bounded. */
export function maskShapes(text: string): string {
  return applySpans(text, shapeSpans(text));
}

/**
 * `text` with every match of every shape replaced by `<first 4>…REDACTED`. Linear in the text, and at most
 * `MAX_SEARCH_CHARS` of it are kept. Idempotent.
 */
export function maskSecrets(text: string): string {
  const { head, note } = boundedText(text);
  return `${maskShapes(head)}${note}`;
}
