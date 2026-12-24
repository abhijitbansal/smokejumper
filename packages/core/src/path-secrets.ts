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
const TRIGGER_WORDS = [
  'reset', 'resets', 'invite', 'invites', 'invited', 'invitation', 'invitations', 'verify', 'verification', 'verifications', 'confirm',
  'confirmation', 'confirmations', 'activate', 'activation', 'activations', 'token', 'tokens', 'magic', 'share', 'shares', 'shared',
  'unsubscribe', 'recover', 'recovery', 'recoveries',
];
// what names the action of such a word: it may stand between the word and its token (`/verify/email/<token>`)
const ACTION_WORDS = ['email', 'password', 'accept', 'link', 'team'];
// what an address writes together with such a word, before or behind it: `resetpassword`, `magiclink`, `accountactivation`
const JOINED_WORDS = [...ACTION_WORDS, 'account', 'token'].flatMap((word) => [word, `${word}s`]);
const TOKEN_WORDS: ReadonlySet<string> = new Set([
  ...TRIGGER_WORDS,
  ...TRIGGER_WORDS.flatMap((trigger) => JOINED_WORDS.flatMap((word) => [`${trigger}${word}`, `${word}${trigger}`])),
]);
// an id that may stand between such a word and the token: a number, or up to 8 characters that are no plain word, as in
// `/reset/MQ/<token>/` of Django and `/email/verify/1/<hash>` of Laravel
const SHORT_ID = /^(?:\d+|(?![a-z]+$).{1,8})$/;
// django-allauth: `/password/reset/key/<id>-<token>/`; and `/activate/account/<token>`
const WORDS_BETWEEN: ReadonlySet<string> = new Set(['key', 'account', ...ACTION_WORDS]);
// a longer id between them is one only when it is a number in base64, as Django writes the key of a user (`MTIzNDU2Nw`)
const BASE64_ID = /^[A-Za-z0-9_-]{9,27}$/;
const isShortId = (segment: string): boolean =>
  SHORT_ID.test(segment) || (BASE64_ID.test(segment) && /^\d+$/.test(Buffer.from(segment, 'base64url').toString('latin1')));
const WORD_BREAK = /[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/;
// what may be one token after such a word: hex and base64url, with `.` `~` `:` `=` or an encoded `=` or `:` inside it,
// and what may follow it in a sentence, or as a parameter in its segment (`;x`, `&x`, `,x`, `@x`, `$`). Each repeat starts
// at a separator, so it backtracks once
const RUN = /^([A-Za-z0-9_~-]*(?:(?:%3[ADad]|[.:](?=[A-Za-z0-9_~%-])|=+(?=[A-Za-z0-9_~%-]))[A-Za-z0-9_~-]*)*)[.,:!=)\]}|]*(?:[;&,@$].*)?$/;
const TOKEN_CHARS = 20;
// a code in groups, as an invite or a recovery code is printed: `M43M-XERT-XFAA`
const CODE_GROUP = /^[A-Z0-9]{3,8}$/;
const CODE_GROUPS = 3;
// three groups of three are how a ticket or a standard is named too (`ERC-721-NFT`, `AWS-EC2-RDS`)
const SHORT_GROUP_CHARS = 3;
const MIXED_SHORT_GROUPS = 2;
const MIXED_GROUP = /[A-Z]\d|\d[A-Z]/;
// numbers that are a name all the same: years, and groups of three digits (`100-200-300-400`)
const PLAIN_NUMBER = /^(?:(?:19|20)\d{2}|\d{3})$/;
// a token of letters alone, in one case or capitalised: one letter longer than the long words of a page's name
// (`electroencephalography`)
const LETTER_TOKEN = /^(?:[a-z]{23,}|[A-Z]{23,}|[A-Z][a-z]{22,})$/;
// a file at the end of a run, perhaps with its line and column: any short ending, as no token ends in one
const FILE_NAME = /\.[A-Za-z0-9]{1,5}(?::\d+)*$/;
// the parts of such a run
const PART_BREAK = /(?:%3[ADad]|[-_.~:])+/;
// letters only, three or more. Beside three of them a short word with a number is a word too (`iphone15`, `2fa`,
// `erc20`): letters of one case or capitalised, and more of them only behind a digit (`v2b`), so that a part which
// changes case, as random base64url does, is none
const PLAIN_WORD = /^(?:\p{Ll}{3,24}|\p{Lu}{3,24}|\p{Lu}\p{Ll}{2,23})$/u;
const PLAIN_WORDS_AROUND = 3;
const NUMBERED_WORD = /^\d{0,4}(?:\p{Ll}+|\p{Lu}\p{Ll}*|\p{Lu}+)?(?:\d{1,4}(?:\p{Ll}{1,3}|\p{Lu}{1,3})?)?$/u;
const SHORT_PART_CHARS = 8;
// the address of a contract on a chain: public
const CONTRACT_ADDRESS = /^0x[0-9a-f]{40}$/i;
const HEX = /^[0-9a-f]+$/i;
// the addresses of webhooks and bots, whose last part is the secret: Slack (incoming and workflow), Teams, Discord, Telegram
const WEBHOOKS: readonly RegExp[] = [
  /\/services\/T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/([A-Za-z0-9]{16,})/g,
  /\/triggers\/T[A-Z0-9]{6,}\/\d{6,}\/([A-Za-z0-9]{16,})/g,
  /\/IncomingWebhook\/([0-9a-f]{32})/gi,
  /\/webhooks\/\d{15,}\/([A-Za-z0-9_-]{30,})/g,
  // the whole segment: the security check shows it so
  /\/(bot\d{5,}:[A-Za-z0-9_-]{30,})/g,
];
// `user:password@host`, as a URL writes user info, the host a name, with or without a dot, or an IP address;
// `npm:react@latest` names a package and `nginx:1.25@sha256:...` an image by its digest.
// No length bound: another rule's mask can shorten a part, and the first pass must see what a second would. It is
// anchored, so it reads a segment once
const USER_INFO = /^([^\s:@]*):\S+@(?!sha\d{1,3}:)(?:[A-Za-z]|\[|\d{1,3}(?:\.\d{1,3}){3})/;
const PACKAGE_REGISTRIES: ReadonlySet<string> = new Set(['npm', 'jsr']);
// the ending keeps the digits behind it, so that `clip@hd.mp3` is read as ending in `mp3`
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@((?:[A-Za-z0-9-]{1,63}\.)+([A-Za-z]{2,24}\d*))/g;
// `vue@3.4.21/dist/vue.js`, `logo@2x.png`, `icon@dark.svg`: a version or a file, not an address. An ending that is also
// a top-level domain (`md`, `zip`, `mov`) is not listed: behind an `@` it is read as one
const FILE_ENDING =
  /^(?:apk|avif|bmp|cjs|css|csv|dmg|docx|eot|flac|gif|hei[cf]|html?|ico|ipa|jpe?g|js|jsx|json|m4[av]|map|mjs|mp[34]|ogg|otf|pdf|png|pptx|scss|svelte|svg|tiff?|ts|tsx|ttf|txt|vue|wasm|wav|webm|webmanifest|webp|woff2?|xlsx|xml|ya?ml)$/i;
// the tag or branch of a package: `lodash@release.next`, `repo@main.branch`
const REF_ENDING = /^(?:alpha|beta|branch|canary|latest|next|nightly|stable)$/i;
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
const isWordPart = (part: string): boolean => WORD_PART.test(part) && !HEX_LETTERS.test(part);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Whether a decoded segment is words and short numbers between `-` `_` `.` `~`. A UUID never is. */
export function readsAsWords(text: string): boolean {
  return !UUID.test(text) && text.split(/[-_.~]/).every(isWordPart);
}

const mixesClasses = (text: string): boolean => [/[a-z]/, /[A-Z]/, /\d/].filter((kind) => kind.test(text)).length >= 2;

/**
 * Whether `run` reads as a token: it holds a UUID, or it is hex or of mixed classes and most of its characters stand in
 * parts that are no words. One unbroken run is one part; a slug such as `iphone15-pro-max-case` is words.
 */
function isOpaque(run: string): boolean {
  if (UUID.test(run)) return true;
  const parts = run.split(PART_BREAK).filter(Boolean);
  const all = parts.join('');
  if (CONTRACT_ADDRESS.test(run) || !(HEX.test(all) || mixesClasses(all))) return false;
  const amongWords = parts.filter((part) => PLAIN_WORD.test(part)).length >= PLAIN_WORDS_AROUND;
  const odd = parts.filter((part) => !isWordPart(part) && !(amongWords && part.length <= SHORT_PART_CHARS && NUMBERED_WORD.test(part)));
  return odd.join('').length * 2 > all.length;
}

/**
 * Three or more groups of one length, of capitals and digits with a digit among them, not all of them years or numbers of
 * three digits. Of exactly three groups of three, two have to mix letters and digits.
 */
function isGroupedCode(run: string): boolean {
  const groups = run.split('-');
  const size = groups[0]?.length;
  if (groups.length < CODE_GROUPS || !/\d/.test(run) || groups.every((group) => PLAIN_NUMBER.test(group))) return false;
  if (!groups.every((group) => CODE_GROUP.test(group) && group.length === size)) return false;
  return size !== SHORT_GROUP_CHARS || groups.length > CODE_GROUPS || groups.filter((group) => MIXED_GROUP.test(group)).length >= MIXED_SHORT_GROUPS;
}

/** Whether what follows a trigger word is its token. An `=` sets parts apart here, as in `category=electronics`. */
const isTokenRun = (run: string): boolean =>
  isGroupedCode(run) || LETTER_TOKEN.test(run) || (run.length >= TOKEN_CHARS && isOpaque(run.replaceAll('=', '-')));

/** Whether `run`, or the segment with what follows the run, names a file: `…@2x.png`, `…,w_300.jpg` of an image service. */
const namesFile = (run: string, segment: string): boolean =>
  FILE_NAME.test(run) || (/^[,@$]/.test(segment.slice(run.length)) && FILE_NAME.test(segment));

/** Whether a value behind `name:` reads as a token: `Key:Value_store` of a wiki and `key:c-major` do not. */
const isTokenValue = (value: string): boolean => value.length > SHORT_PART_CHARS && isOpaque(value);

const saysToken = (segment: string): boolean => segment.split(WORD_BREAK).some((word) => TOKEN_WORDS.has(word.toLowerCase()));

/**
 * Whether a segment that follows `before`, which follows `beforeThat`, is the one such a word speaks of. `before` counts as
 * the id between them when it is hidden whole, too: what is written in its place is a short id, and a second pass over
 * the text would else mask more than the first.
 */
export const followsTokenWord = (before: string, beforeThat: string, beforeHidden = false): boolean =>
  saysToken(before) || ((beforeHidden || WORDS_BETWEEN.has(before) || isShortId(before)) && saysToken(beforeThat));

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
  // `file.ext:12` names a place in a file, not a pair; behind a `:` only what reads as a token is one
  if (sep === ':' && (name.includes('.') || LINE_AND_COLUMN.test(value) || VERB.test(value) || !isTokenValue(value))) return null;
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

/** Whether a match of `EMAIL` is an address: not a file or a package, and not a social name (`@jane@mastodon.social`). */
function isAddress(match: RegExpExecArray): boolean {
  const [, domain = '', ending = ''] = match;
  if (match.input[match.index - 1] === '@' || FILE_ENDING.test(ending) || REF_ENDING.test(ending)) return false;
  return !PIXEL_DENSITY.test(domain) && !VERSION.test(domain) && !PAGE_FILE.test(domain);
}

const holdsEmail = (text: string): boolean => text.includes('@') && Array.from(text.matchAll(EMAIL)).some(isAddress);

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
  // `token=<token>` keeps its name, which the pair rule leaves standing; a name as long as a token is a part of one
  const namedByPair = value !== null && segment[value[0] - 1] === '=' && value[0] <= TOKEN_CHARS;
  const run = afterWord && !namedByPair ? RUN.exec(segment)?.[1] : undefined;
  if (run !== undefined && !namesFile(run, segment) && isTokenRun(run)) spans.push(hiddenSpan(at, at + run.length));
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
  for (const webhook of WEBHOOKS) {
    for (const match of text.matchAll(webhook)) {
      const secret = match[1] as string;
      const end = match.index + match[0].length;
      spans.push(hiddenSpan(end - secret.length, end));
    }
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
