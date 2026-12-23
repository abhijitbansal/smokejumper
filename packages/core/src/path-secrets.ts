/**
 * What `redactText` masks in a path, where no `?name=` announces it: a pair that is percent-encoded or set between
 * slashes, an opaque token after a word that says what it is, a webhook, an email address. It reads the text as it was
 * written and returns the spans to hide (D291). Loaded by `redact.ts` with its extension, as `scripts/eval-url.ts`
 * loads that file with plain Node.
 */
import { hiddenSpan, type Span } from './secret-shapes.ts';

/** What the rules of `redact.ts` know, handed in so that neither file imports the other. */
export interface PairRules {
  isCredentialName(name: string): boolean;
  /** Whether a text holds user info, or a pair with a credential name behind `?`, `&`, `#` or `;`. */
  holdsCredential(text: string): boolean;
  /** Percent-decoded byte by byte: a broken escape stays as it is. */
  decode(text: string): string;
  maxDecodes: number;
}

const SEGMENT = /[^\s"'<>/?#]+/g;
// `name=value` or `name:value` that is a segment of its own, or starts one
const PATH_PAIR = /^([A-Za-z_][A-Za-z0-9_.-]{0,63})([=:])([^&;,)\]}]+)/;
// the line and column of a file in a stack trace (`auth.js:12:5`, `/auth:12`)
const LINE_AND_COLUMN = /^\d+(?::\d+)*$/;
// the words of a segment after which an opaque segment is the secret itself, and a shop's ids are not (`/product/<uuid>`)
const TOKEN_WORDS: ReadonlySet<string> = new Set([
  'reset', 'invite', 'invites', 'invitation', 'invitations', 'verify', 'verification', 'confirm', 'confirmation', 'activate', 'activation',
  'token', 'tokens', 'magic', 'share', 'shared', 'unsubscribe', 'recover', 'recovery',
]);
// an id that may stand between such a word and the token: a number, or up to 8 characters that are no plain word, as in
// `/reset/MQ/<token>/` of Django and `/email/verify/1/<hash>` of Laravel
const SHORT_ID = /^(?:\d+|(?![a-z]+$).{1,8})$/;
// a longer id between them is one only when it is a number in base64, as Django writes the key of a user (`MTIzNDU2Nw`)
const BASE64_ID = /^[A-Za-z0-9_-]{9,27}$/;
const isShortId = (segment: string): boolean =>
  SHORT_ID.test(segment) || (BASE64_ID.test(segment) && /^\d+$/.test(Buffer.from(segment, 'base64url').toString('latin1')));
const WORD_BREAK = /[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/;
// 20 or more characters of hex or base64url, and what may follow them in a sentence or a path parameter; a file name
// (`<hex>.png`) is none
const LONG_RUN = /^([A-Za-z0-9_-]{20,})(?:[;&].*|[.,:!=)\]}|]*)$/;
const HEX = /^[0-9a-f]+$/i;
// the address of an incoming webhook, whose last part is the secret
const WEBHOOK = /\/services\/T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/([A-Za-z0-9]{16,})/g;
// `user:password@host`, as a URL writes user info, the host with or without a dot; `npm:react@latest` names a package.
// No length bound: another rule's mask can shorten a part, and the first pass must see what a second would. It is
// anchored, so it reads a segment once
const USER_INFO = /^([^\s:@]*):\S+@[A-Za-z]/;
const PACKAGE_REGISTRIES: ReadonlySet<string> = new Set(['npm', 'jsr']);
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@((?:[A-Za-z0-9-]{1,63}\.)+([A-Za-z]{2,24}))/g;
// `vue@3.4.21/dist/vue.js`, `logo@2x.png`, `icon@dark.svg`: a version or a file, not an address
const FILE_ENDING = /^(?:avif|bmp|css|gif|html?|ico|jpe?g|js|jsx|json|map|mjs|cjs|mp4|pdf|png|scss|svg|svelte|ts|tsx|txt|vue|webm|webp|woff2?|xml)$/i;
const PIXEL_DENSITY = /^\d+(?:\.\d+)?x\./i;
const VERSION = /^\d+\.\d+\./;
// `snapshots/shop@1440.yml`, `traces/shop@375-flows.zip`: the files of a page pass, named after the route and the width
const PAGE_FILE = /^\d{2,5}(?:-[a-z0-9]+)*\.(?:ya?ml|zip)$/i;
// `tokens:revoke`, `sessions:createNow`: the verb an API names after a colon, in letters only
const VERB = /^[a-z]+(?:[A-Z][a-z]+)*$/;

/** A part of a segment that reads as a word or a short number: letters of one case or capitalised, digits, `v2`, `3x`. */
const WORD_PART = /^(?:\p{Ll}{1,24}|\p{Lu}{1,24}|\p{Lu}\p{Ll}{0,23}|\d{1,4}|[vV]\d{1,3}|\d{1,3}[xX])?$/u;
/** A run of hex letters that no word is as long as. */
const HEX_LETTERS = /^(?:[a-f]{16,}|[A-F]{16,})$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Whether a decoded segment is words and short numbers between `-` `_` `.` `~`. A UUID never is. */
export function readsAsWords(text: string): boolean {
  return !UUID.test(text) && text.split(/[-_.~]/).every((part) => WORD_PART.test(part) && !HEX_LETTERS.test(part));
}

const mixesClasses = (text: string): boolean => [/[a-z]/, /[A-Z]/, /\d/].filter((kind) => kind.test(text)).length >= 2;

/** Whether `run` reads as a token: a UUID, a long hex, or base64url of mixed classes; a slug of words does not. */
const isOpaque = (run: string): boolean => (HEX.test(run) || mixesClasses(run)) && !readsAsWords(run);

const saysToken = (segment: string): boolean => segment.split(WORD_BREAK).some((word) => TOKEN_WORDS.has(word.toLowerCase()));

/**
 * Whether a segment that follows `before`, which follows `beforeThat`, is the one such a word speaks of. `before` counts as
 * the id between them when it is hidden whole, too: what is written in its place is a short id, and a second pass over
 * the text would else mask more than the first.
 */
export const followsTokenWord = (before: string, beforeThat: string, beforeHidden = false): boolean =>
  saysToken(before) || ((beforeHidden || isShortId(before)) && saysToken(beforeThat));

/** Whether `spans` hide all of a range, those that overlap or touch taken as one (`applySpans`). Ranges are asked in order. */
function hiddenBy(spans: readonly Span[]): (start: number, end: number) => boolean {
  const joined: Array<{ start: number; end: number }> = [];
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    const last = joined.at(-1);
    if (last !== undefined && start <= last.end) last.end = Math.max(last.end, end);
    else joined.push({ start, end });
  }
  let next = 0;
  return (start, end) => {
    while (next < joined.length && (joined[next] as { end: number }).end < end) next += 1;
    const span = joined[next];
    return span !== undefined && span.start <= start;
  };
}

/** The value of a pair that starts `segment`, as offsets into it, when its name is a credential name. */
function pairValue(segment: string, rules: PairRules): [number, number] | null {
  const [whole, name = '', sep = '', value = ''] = PATH_PAIR.exec(segment) ?? [];
  if (whole === undefined || !rules.isCredentialName(name)) return null;
  // `file.ext:12` names a place in a file, not a pair
  if (sep === ':' && (name.includes('.') || LINE_AND_COLUMN.test(value) || VERB.test(value))) return null;
  return [name.length + 1, whole.length];
}

/** `segment` as written and as each round of decoding shows it. */
function readings(segment: string, rules: PairRules): string[] {
  const out = [segment];
  for (let round = 0; round < rules.maxDecodes && segment.includes('%'); round += 1) {
    const next = rules.decode(out[out.length - 1] as string);
    if (next === out[out.length - 1]) break;
    out.push(next);
  }
  return out;
}

const holdsPair = (text: string, rules: PairRules): boolean => rules.holdsCredential(text) || text.split('/').some((part) => pairValue(part, rules) !== null);

// Each part between `;` and `&` on its own: a plain pair in one must not excuse an encoded pair in another
const holdsEncodedPair = (written: string, rules: PairRules): boolean =>
  written.split(/[;&]/).some((part) => !holdsPair(part, rules) && readings(part, rules).slice(1).some((text) => holdsPair(text, rules)));

const holdsEmail = (text: string): boolean =>
  text.includes('@') && Array.from(text.matchAll(EMAIL)).some(([, domain = '', ending = '']) => !FILE_ENDING.test(ending) && !PIXEL_DENSITY.test(domain) && !VERSION.test(domain) && !PAGE_FILE.test(domain));

const holdsUserInfo = (text: string): boolean =>
  text.split('/').some((part) => {
    const name = USER_INFO.exec(part)?.[1];
    return name !== undefined && !PACKAGE_REGISTRIES.has(name);
  });

/** The spans of one path segment that starts at `at`; `afterWord` is whether the segments before it say it is a token. */
function segmentSpans(segment: string, at: number, afterWord: boolean, rules: PairRules): Span[] {
  const [written = segment, ...decoded] = readings(segment, rules);
  // only the decoded text shows it: the whole segment goes, and the decoded text is never written out
  const hidden =
    [written, ...decoded].some((text) => holdsEmail(text) || holdsUserInfo(text)) ||
    (!holdsPair(written, rules) && decoded.some((text) => holdsPair(text, rules))) ||
    holdsEncodedPair(written, rules);
  if (hidden) return [hiddenSpan(at, at + segment.length)];
  const spans: Span[] = [];
  const value = pairValue(segment, rules);
  if (value !== null) spans.push(hiddenSpan(at + value[0], at + value[1]));
  const run = afterWord ? LONG_RUN.exec(segment)?.[1] : undefined;
  if (run !== undefined && isOpaque(run)) spans.push(hiddenSpan(at, at + run.length));
  return spans;
}

/** Whether what starts at `at` is a host and a port: it follows `scheme://`, or a `//` that starts an address. */
const isAuthority = (text: string, at: number): boolean => text[at - 2] === '/' && (at < 3 || /[:\s"'(=,]/.test(text[at - 3] as string));

/**
 * The spans of every path segment of `text`: a run that follows a `/`. Read once, left to right. `found` is what the other
 * rules hide in `text`.
 */
export function pathSpans(text: string, rules: PairRules, found: readonly Span[] = []): Span[] {
  if (!text.includes('/')) return [];
  const spans: Span[] = [];
  const isHidden = hiddenBy(found);
  let previous = { end: -1, segment: '', before: '', hidden: false };
  for (const match of text.matchAll(SEGMENT)) {
    const [segment] = match;
    const at = match.index;
    const follows = at === previous.end + 1;
    const before = follows ? previous.segment : '';
    const afterWord = followsTokenWord(before, follows ? previous.before : '', follows && previous.hidden);
    const own = text[at - 1] === '/' && !isAuthority(text, at) ? segmentSpans(segment, at, afterWord, rules) : [];
    spans.push(...own);
    const end = at + segment.length;
    previous = { end, segment, before, hidden: isHidden(at, end) || own.some((span) => span.start <= at && span.end >= end) };
  }
  for (const match of text.matchAll(WEBHOOK)) {
    const secret = match[1] as string;
    const end = match.index + match[0].length;
    spans.push(hiddenSpan(end - secret.length, end));
  }
  return spans;
}

/**
 * Whether a parameter value holds a credential that only these rules see: a pair or user info as it is written, and once
 * it is percent-decoded anything a path is masked for. The value is then masked whole: the decoded text is never written.
 */
export function hidesValue(value: string, rules: PairRules): boolean {
  return readings(value, rules).some((text, round) => holdsUserInfo(text) || holdsPair(text, rules) || (round > 0 && pathSpans(text, rules).length > 0));
}
