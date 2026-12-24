/**
 * The one place a credential in a URL is removed (D178). `buildReport` runs every string of a report through
 * `redactDeep`, so a finding, a page result, a flow error, a warning and the run's baseURL all pass here, and so
 * does every output rendered from the report (HTML, JUnit, the PR comment); the request log of a page pass uses
 * `redactText` too. Names are kept so a reader can still see which parameter carried a value. A secret that is known
 * by its shape is masked wherever it stands, in a URL or not (D283).
 */
import { createHash } from 'node:crypto';
// with its extension: `scripts/eval-url.ts` loads this file with plain Node, which resolves no extensionless path
import { hidesValue, pathSpans, type PairRules } from './path-secrets.ts';
import {
  applySpans,
  boundedText,
  cutShapeSpans,
  findSecrets,
  hiddenSpan,
  maskShapes,
  notSearched,
  REDACTED,
  shapeSpans,
  wholeHead,
  type Span,
} from './secret-shapes.ts';

export { REDACTED };

/** A query parameter whose value is a credential, by its name (case-insensitive substring: `access_token`, `apiKey`, `X-Amz-Signature`). */
const SENSITIVE_QUERY_NAME = /token|key|secret|sig|code|auth|session|passw|pwd|credential|jwt|bearer|otp|nonce|bypass/i;
// Whole words that only hold a short stem (`key`, `code`, `sig`, `auth`) and name no credential (D435). Every other word
// keeps the substring rule, joined forms included (`apikey`, `sessionid`, `passcode`), so the list is what becomes
// readable and nothing else: when in doubt a word stays off it.
const READABLE_WORDS: ReadonlySet<string> = new Set([
  'author', 'authors',
  'keyword', 'keywords',
  'design', 'designs', 'designer',
  'assign', 'assignee', 'assignment',
  'postcode', 'zipcode',
  'monkey',
]);
// Short credential words that count only as a whole word of a name, so `user_pass` and `authorPin` are masked and `compass`
// and `spin` are not
const SENSITIVE_WORDS: ReadonlySet<string> = new Set(['pass', 'pin', 'pw', 'pat', 'sid', 'csrf', 'hmac', 'ticket']);
// A word of a name: it ends at `-`, `_`, `.`, a bracket, a digit or a change of case
const NAME_WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g;

// A separator, a name, `=`, a value.
// Separator: `&amp;` (tried ahead of a plain `&`), `?`, `&`, `#` (an OAuth implicit-flow redirect carries its token after
// it), or `;` only when a plausible parameter name follows it up to the `=` (`;jsessionid=...`; never a base64 run, which
// holds `,`, `+` or `/`).
// Name: no `[` or `]` outside a `[sub]` suffix (`user[password]`; a suffix holds no `[`, `=` or separator, so the scan of
// one never passes the next separator; the last one may stay unclosed, `?token[=abc`), so a CSS selector such as `#login[data-token="x"]` is not a pair. A suffix counts
// only after `?`, `&` or `&amp;` (see `isSensitivePair`).
// Value: ends at `&`, `#`, whitespace, `"`, `<` or `>`; a run of `) ] '` (with `, . ;` among them) ends it only when the
// char after the whole run is whitespace, `"`, `<`, `>`, `&`, `#`, `}`, `(` or the end of the text, so `ab)cd` is one value
// and the `)` of `(see /a?token=abc)` is kept. The run is read once, as one unit (a lookahead captured and matched again
// is atomic), so a long run costs linear time, not quadratic. Plain characters are one class loop, so a long value fills
// no backtracking stack.
const SEPARATOR = String.raw`&amp;|[?&#]|;(?=[A-Za-z0-9_.~%-]+=)`;
const NAME = String.raw`[^=&#?;\s"'<>)[\]]+(?:\[[^[\]=&#?;\s"'<>]*\]?)*`;
const PLAIN_VALUE = String.raw`[^&#\s"'<>)\]]*`;
const VALUE = String.raw`${PLAIN_VALUE}(?:(?=(?<run>[)\]'][)\]',.;]*))\k<run>(?![\s"<>&#}(]|$)${PLAIN_VALUE})*`;
const QUERY_PAIR = new RegExp(`(${SEPARATOR})(${NAME})=(${VALUE})`, 'g');
// The same without a value: finds the names in a decoded value
const PAIR_NAME = new RegExp(`(${SEPARATOR})(${NAME})=`, 'g');
// Text with none of these cannot hold a pair or user info
const MAY_HOLD_SECRET = /[?&@#;]/;
// `scheme://user:password@host`: the user info runs to the last `@` of the authority (a password may hold `@`:
// `ci:p@ss@host`), and holds no `/`, `?`, `#` or whitespace, which end the authority. The scheme is a whole run of scheme
// characters (`a.a.a.https://`), and a match starts only at the start of a run, so a run such as `a.a.a.` that never
// reaches `://` is read once, not again from every letter in it.
const USER_INFO = /(?<![a-z0-9+.-])([a-z0-9+.-]+:\/\/)([^\s/?#"'<>]+)@/gi;
const HAS_USER_INFO = new RegExp(USER_INFO.source, 'i');
// A value is decoded at most this many times before it is searched (`%252F` is a `%2F` that is a `/`)
const MAX_DECODES = 3;

function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** Whether a query parameter name is a credential name (the list `redactText` uses), decoded first. */
export function isSensitiveQueryName(name: string): boolean {
  const written = decoded(name);
  if (written.match(NAME_WORD)?.some((word) => SENSITIVE_WORDS.has(word.toLowerCase()))) return true;
  const rest = written.replace(NAME_WORD, (word) => (READABLE_WORDS.has(word.toLowerCase()) ? ' ' : word));
  return SENSITIVE_QUERY_NAME.test(rest);
}

/** A name with a sensitive word in it, decoded, bracket suffix included; a suffix after `#` (a selector) does not count. */
function isSensitivePair(sep: string, name: string): boolean {
  if (sep === '#' && name.includes('[')) return false;
  return isSensitiveQueryName(name);
}

/** Whether `text` holds user info or a pair with a sensitive name. A scan, not a rewrite: it never recurses. */
function holdsCredential(text: string): boolean {
  if (!MAY_HOLD_SECRET.test(text)) return false;
  if (HAS_USER_INFO.test(text)) return true;
  for (const m of text.matchAll(PAIR_NAME)) {
    if (isSensitivePair(m[1] ?? '', m[2] ?? '')) return true;
  }
  return false;
}

/** A harmless name can carry a URL with a credential in it, encoded once or more (`?next=%2Fa%3Ftoken%3Dabc`). */
function valueHoldsCredential(value: string): boolean {
  let text = value;
  for (let round = 0; round <= MAX_DECODES; round += 1) {
    if (holdsCredential(text)) return true;
    const next = decoded(text);
    if (next === text) return false;
    text = next;
  }
  return false;
}

/** The user info of every URL, and the value of every pair with a sensitive name or a credential inside it. */
function urlPartSpans(text: string): Span[] {
  if (!MAY_HOLD_SECRET.test(text)) return [];
  const spans: Span[] = [];
  for (const m of text.matchAll(USER_INFO)) {
    const start = m.index + (m[1] as string).length;
    spans.push(hiddenSpan(start, start + (m[2] as string).length));
  }
  for (const m of text.matchAll(QUERY_PAIR)) {
    const [, sep = '', name = '', value = ''] = m;
    if (!isSensitivePair(sep, name) && !valueHoldsCredential(value)) continue;
    const start = m.index + sep.length + name.length + 1;
    spans.push(hiddenSpan(start, start + value.length));
  }
  return spans;
}

// What one path segment or one parameter value can be: it ends at a delimiter of a URL or of the text around it. Read
// once, left to right, so the work is linear
const URL_PART = /[^\s"'<>/?#&=;]+/g;
// A private key is the one shape that holds `/`, `+` and `=`, which a browser leaves raw in a URL: it is looked for in
// the wider piece between the delimiters that end a query value
const URL_VALUE = /[^\s"'<>?#&;]+/g;
// a parameter name before that value; a key starts with `-`, so an `=` of its own is never read as the end of a name
const VALUE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.[\]-]{0,63}=/;
const ENCODED_BYTE = /%([0-9a-f]{2})/gi;
// Byte by byte, never throwing: every secret shape is ASCII, and one byte that is no UTF-8 must not hide the rest
const percentDecoded = (text: string): string => text.replace(ENCODED_BYTE, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
const formDecoded = (text: string): string => percentDecoded(text.replaceAll('+', ' '));
const holdsKey = (text: string): boolean => findSecrets(text, { kinds: ['pem-private-key'] }).length > 0;

/** Whether `holds` is true of `part` once it is decoded, 1 to `MAX_DECODES` times. */
function decodesTo(part: string, decode: (text: string) => string, holds: (text: string) => boolean): boolean {
  let text = part;
  for (let round = 0; round < MAX_DECODES; round += 1) {
    const next = decode(text);
    if (next === text) return false;
    if (holds(next)) return true;
    text = next;
  }
  return false;
}

/**
 * Whether decoding `part` shows more of a secret than masking it as it is written would hide: a secret that only the
 * decoded text holds, or one whose encoded tail the mask of its plain start would leave behind.
 */
function hidesShape(part: string): boolean {
  let masked = maskShapes(part);
  let text = part;
  for (let round = 0; round < MAX_DECODES; round += 1) {
    const next = formDecoded(text);
    if (next === text) return false;
    // what the mask of the written text would read as, once decoded
    masked = formDecoded(masked);
    if (maskShapes(next) !== masked) return true;
    text = next;
  }
  return false;
}

/** A piece that hides a secret behind percent-encoding is replaced whole: the decoded text is never written out. */
function encodedSecretSpans(text: string): Span[] {
  if (!text.includes('%')) return [];
  const spans: Span[] = [];
  for (const m of text.matchAll(URL_VALUE)) {
    const run = m[0];
    if (!run.includes('%')) continue;
    const name = VALUE_NAME.exec(run)?.[0] ?? '';
    const value = run.slice(name.length);
    // a `+` is a space in a form body and a plus in a URL a browser wrote
    if (decodesTo(value, percentDecoded, holdsKey) || decodesTo(value, formDecoded, holdsKey)) {
      spans.push(hiddenSpan(m.index + name.length, m.index + run.length));
    }
  }
  for (const m of text.matchAll(URL_PART)) {
    if (m[0].includes('%') && hidesShape(m[0])) spans.push(hiddenSpan(m.index, m.index + m[0].length));
  }
  return spans;
}

/**
 * The text with the user info of every URL in it, the value of every sensitive query parameter, and the whole value of a
 * parameter that carries such a URL or parameter inside it (percent-encoded up to 3 times) replaced by `REDACTED`, in a
 * full URL (`https://host/a?token=x`) and in a bare path (`/a?token=x`) alike. A pair starts at `?`, `&`, `&amp;`, `#` (a
 * fragment) or a `;` before a plain name (`;jsessionid=x`); a name may end in `[sub]` after `?` or `&`. Then every secret
 * known by its shape is masked (`maskSecrets`), and a path segment or value that is such a secret only once it is
 * percent-decoded (up to 3 times) is replaced whole. Other text is returned as it is, and the work is linear in the
 * text. Idempotent for almost every text, not for all: `?token=https://u:p&:@.#-9` gives `?token=REDACTED@.#-9`, and a
 * second pass gives `?token=REDACTED#-9`. A caller that needs a fixed point (`capText`, `redactAndCut`) masks its result
 * once more, which holds for the texts its tests sweep, not for every text.
 *
 * It never throws and never lets unsearched text through: a text past `MAX_SEARCH_CHARS` is cut and says so, and one
 * that still overruns the pattern engine is replaced whole.
 */
export function redactText(text: string): string {
  return masked(text, (head, found) => [...pathSpans(head, PATH_RULES, found), ...valueSpans(head)]);
}

/**
 * `redactText` without the rules for a path (`path-secrets.ts`): what tells one finding, request or ignore entry from
 * another. A finding's fingerprint is made from such a text, so a wider mask of the path would move it off its baseline
 * entry and fold two addresses into one. Nothing made with this is written to a file or a screen as it is.
 */
export function redactForIdentity(text: string): string {
  return masked(text, () => []);
}

const PATH_RULES: PairRules = { isCredentialName: isSensitiveQueryName, holdsCredential, decode: percentDecoded, maxDecodes: MAX_DECODES };

/** The values of parameters that `hidesValue` finds a credential in, under whatever name. */
function valueSpans(text: string): Span[] {
  if (!MAY_HOLD_SECRET.test(text)) return [];
  const spans: Span[] = [];
  for (const m of text.matchAll(QUERY_PAIR)) {
    const [, sep = '', name = '', value = ''] = m;
    if (!hidesValue(value, PATH_RULES)) continue;
    const start = m.index + sep.length + name.length + 1;
    spans.push(hiddenSpan(start, start + value.length));
  }
  return spans;
}

function masked(text: string, more: (head: string, found: readonly Span[]) => Span[]): string {
  const { head, note } = boundedText(text);
  try {
    // every rule reads `head` as it was written, none reads what another rule wrote (D291)
    const spans = [...shapeSpans(head), ...cutShapeSpans(head), ...urlPartSpans(head), ...encodedSecretSpans(head)];
    return `${applySpans(head, [...spans, ...more(head, spans)])}${note}`;
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    return notSearched(text.length);
  }
}

/** The most characters of a text that is searched before it is cut to what is shown. */
const MAX_CHARS_BEFORE_CUT = 100_000;

const MASK_TAIL = `…${REDACTED}`;
/** `SHOWN_CHARS` characters of a secret, then the tail: how long a mask is before its tail. */
const MASK_HEAD = 4;

/**
 * Where to cut `safe` at `at`: before the mask (`ghp_…REDACTED`) that the cut would split, so that the text never ends in a known
 * prefix and half a mask, which a later `redactText` would read as a cut secret and mask again.
 */
function outsideMask(safe: string, at: number): number {
  const tail = safe.lastIndexOf(MASK_TAIL, at + MASK_HEAD - 1);
  if (tail < MASK_HEAD) return at;
  const start = tail - MASK_HEAD;
  return start < at && at < tail + MASK_TAIL.length ? start : at;
}

/**
 * The first `shown` characters of `text` with its secrets masked, and `...` when more follows. The mask comes first: a
 * secret across the cut has no shape any more and would be printed.
 */
export function redactAndCut(text: string, shown: number): string {
  const head = wholeHead(text, MAX_CHARS_BEFORE_CUT);
  const safe = redactText(head);
  // the cut can leave a known prefix right before the `...`, which reads as a cut secret: mask the result again, so that a later
  // `redactText` of it changes nothing
  return safe.length > shown || head.length < text.length ? redactText(`${safe.slice(0, outsideMask(safe, shown))}...`) : safe;
}

/**
 * `text` cut to its first `max` characters, saying how many were left out; the short hash of what is cut keeps two cut
 * values apart. The text is redacted first and cut second (D291): a secret across a cut has no shape any more, so a place that
 * shortens a name, a host, a path or a preview calls this, or redacts before it cuts (`redactAndCut`). A text
 * within `max` is redacted too, so a name that is a secret is masked whether it is cut or not.
 */
export function capText(text: string, max: number, mask: (text: string) => string = redactText): string {
  const safe = mask(text);
  if (safe.length <= max) return safe;
  const mark = createHash('sha256').update(safe).digest('hex').slice(0, 8);
  const noteFor = (cut: number): string => `…[+${safe.length - cut} characters #${mark}]`;
  // the cut can leave a known prefix right before the `…` of the note, which reads as a cut secret: mask the result again, so
  // that a later `redactText` of it changes nothing (the mask adds 11 characters to a cut after a prefix, and nothing otherwise)
  let cut = outsideMask(safe, max);
  for (let retreat = 0; ; retreat += 1) {
    const out = mask(`${safe.slice(0, cut)}${noteFor(cut)}`);
    if (out.endsWith(noteFor(cut)) || cut === 0) return out;
    // the note stands right after the value of a sensitive parameter (`?token=REDACTED…[+9`) and was read as part of it: cut
    // before that parameter. A few steps back, else before everything: the cost of a search is bounded
    cut = retreat < MAX_NOTE_RETREATS ? beforeLastPair(safe, cut) : 0;
  }
}

/** How many times `capText` steps back before a pair to keep its note, before it gives up and shows only the note. */
const MAX_NOTE_RETREATS = 3;
/** What can start or end a pair of a query or a part of text: the cut moves to just after the one before it. */
const CUT_BREAKS = /[?&#;\s]/;

/** The position just after the last separator before `at - 1`, or 0: always less than `at`. */
function beforeLastPair(text: string, at: number): number {
  for (let i = at - 2; i >= 0; i -= 1) {
    if (CUT_BREAKS.test(text[i] as string)) return i + 1;
  }
  return 0;
}

/** A copy of `value` with `change` applied to every string in it (object keys are kept as they are). */
function mapStrings<T>(value: T, change: (text: string) => string): T {
  if (typeof value === 'string') return change(value) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => mapStrings(item, change)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, change)])) as T;
  }
  return value;
}

/** A copy of `value` with `change` applied to every string in it, so that a value is changed before the text of the whole is written. */
export const scrubDeep = <T>(value: T, change: (text: string) => string): T => mapStrings(value, change);

/** A copy of `value` with `redactText` applied to every string in it. */
export function redactDeep<T>(value: T): T {
  return mapStrings(value, redactText);
}

/** A copy of `value` with `capText` applied to every string over `max` characters (a shorter one is not cut, so it is left to its own redaction). */
/** The most characters of a string a report keeps. */
export const MAX_REPORT_STRING_CHARS = 10_000;

export function capDeep<T>(value: T, max: number): T {
  return mapStrings(value, (text) => (text.length <= max ? text : capText(text, max)));
}
