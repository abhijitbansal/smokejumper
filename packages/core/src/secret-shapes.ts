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
const BR = '<br ?/?>';
// a header line alone is documentation, not a key: at least 16 base64 characters must follow it, after line breaks (real,
// written as `\n`, or `<br>`) and the two header lines of a traditional encrypted key.
// The text is a page's, so every part of the gap is read one way only: a header line must run to a line break (its value
// is one bounded class that holds the spaces too), or a run of them could be split in exponentially many ways
const PEM_GAP = String.raw`(?:\s|\\[rn]|${BR}|(?:Proc-Type|DEK-Info):[A-Za-z0-9, -]{0,100}(?=[\r\n<\\]|$))*`;
const PEM_KEY_STARTS = String.raw`(?=${PEM_GAP}(?:[A-Za-z0-9+/]|\\/){16})`;
// the body stops at a run of five dashes, so the block is one match. Plain characters are one class loop and only a
// dash or a `<br>` takes a step of its own, at most 20,000 of them: a key of any length fills no backtracking stack
const PEM_CHARS = String.raw`[A-Za-z0-9+/=\\\s:,]*`;
const PEM_BODY = String.raw`${PEM_CHARS}(?:(?:-(?!----)|${BR})${PEM_CHARS}){0,20000}`;
const PEM = new RegExp(`-----BEGIN ${PEM_KIND}-----${PEM_KEY_STARTS}${PEM_BODY}(?:-----END ${PEM_KIND}-----)?`, 'g');

export const SECRET_SHAPES: readonly SecretShape[] = [
  { kind: 'pem-private-key', label: 'PEM private key', pattern: PEM, inPage: true },
  { kind: 'aws-access-key-id', label: 'AWS access key id', pattern: /(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/g, inPage: true },
  {
    kind: 'github-token',
    label: 'GitHub token',
    pattern: /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{82})(?![A-Za-z0-9_])/g,
    inPage: true,
  },
  { kind: 'stripe-live-secret-key', label: 'Stripe live secret key', pattern: /(?<![A-Za-z0-9_])(?:sk|rk)_live_[A-Za-z0-9]{24,}/g, inPage: true },
  { kind: 'slack-token', label: 'Slack token', pattern: /(?<![A-Za-z0-9-])xox[abprs]-[A-Za-z0-9-]{10,}/g, inPage: true },
  { kind: 'google-api-key', label: 'Google API key', pattern: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g, inPage: true },
  { kind: 'jwt', label: 'JWT', pattern: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, inPage: false },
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

/** The part of `text` that is searched, and the note that stands for the rest (empty when nothing is cut). */
export function boundedText(text: string): { head: string; note: string } {
  if (text.length <= MAX_SEARCH_CHARS) return { head: text, note: '' };
  let end = MAX_SEARCH_CHARS - NOTE_ROOM;
  while (end > 0 && TOKEN_CHAR.test(text[end - 1] as string)) end -= 1;
  return { head: text.slice(0, end), note: notSearched(text.length - end) };
}

/** `maskSecrets` for a text that is already bounded. */
export function maskShapes(text: string): string {
  if (!MAY_HOLD_SHAPE.test(text)) return text;
  return SECRET_SHAPES.reduce((out, { pattern }) => out.replace(pattern, masked), text);
}

/**
 * `text` with every match of every shape replaced by `<first 4>…REDACTED`. Linear in the text, and at most
 * `MAX_SEARCH_CHARS` of it are kept. Idempotent.
 */
export function maskSecrets(text: string): string {
  const { head, note } = boundedText(text);
  return `${maskShapes(head)}${note}`;
}
