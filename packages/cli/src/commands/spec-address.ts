// What of a page's address may go into a spec, which is committed to the user's repo, and into the warnings about it. It
// fails closed: a parameter of a query is kept when it is plain (a simple name no rule calls a credential, personal data,
// an acting or a tracking parameter, and a short value of words and numbers), and nothing here hunts for encodings.
import type { DraftSpecResult } from '@smokejumper/ai';
import { isSensitiveQueryName, REDACTED, redactText } from '@smokejumper/core';
import { hasListedQuery } from '@smokejumper/spec';
import { plainLine } from '../text';

/** Why a parameter is left out with a warning: a credential, a name `crawl.excludeQuery` lists, a name that says personal data, or a text that is not plain. */
export type QueryLeftOut = 'credential' | 'acting' | 'personal' | 'unsure';
type Judgment = QueryLeftOut | 'tracking' | null;

/** Credential names a spec is kept free of beyond those `redactText` masks, each a whole word of a name (or the whole name). */
const CREDENTIAL_WORDS: ReadonlySet<string> = new Set([
  'access', 'assertion', 'confirm', 'confirmation', 'hash', 'invitation', 'invite', 'invitee', 'magic', 'relaystate', 'reset', 'saml', 'samlrequest', 'samlresponse', 'verification', 'verify',
]);
/** Names that say personal data or a secret of a sign-in, each a whole word of a name (or the whole name). */
const PERSONAL_WORDS: ReadonlySet<string> = new Set([
  'account', 'address', 'birth', 'birthdate', 'birthday', 'cell', 'challenge', 'customer', 'dob', 'email', 'emailaddress', 'firstname', 'fullname', 'lastname', 'login', 'mail', 'mobile',
  'passport', 'phone', 'phonenumber', 'ssn', 'state', 'taxid', 'tel', 'telephone', 'user', 'userid', 'username', 'verifier', 'whatsapp', 'zip',
]);
/** Names under which a UUID or a token is what opens a page to whoever has it; `?view=grid` under one is a setting. */
const CAPABILITY_WORDS: ReadonlySet<string> = new Set(['guest', 'link', 'preview', 'public', 'ref', 'share', 'shared', 'view']);
// letters and digits mixed of 6 or more, or 12 or more hex: a value made by a machine rather than chosen as a word
const TOKEN_CHUNK = /^(?:(?=.*\p{L})(?=.*\p{N})[\p{L}\p{N}]{6,}|[0-9a-f]{12,})$/iu;
const CHUNK_BREAK = /[ +,._-]+/;
/** Names that say where a visitor came from: they do not change the page, so they are left out without a word. */
const TRACKING_NAME = /^(?:utm_.*|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|yclid|twclid|ttclid|igshid|mc_cid|mc_eid|_ga|_gl|_hsenc|_hsmi|mkt_tok|li_fat_id|srsltid)$/i;
/** The last word of a name under which a UUID is the id of a thing, not a token. */
const ID_WORDS: ReadonlySet<string> = new Set(['id', 'ids', 'uuid', 'guid']);
const NAME_WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g;

const PLAIN_NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}(?:\[[A-Za-z0-9_-]{0,16}\])?$/;
// letters of any script with their marks, numbers, and the separators of words and numbers: no `= : / @ % + ; ? &`, no
// bracket, brace or quote, so nothing that reads as a pair, a URL, an email address, JSON or an encoded text
const PLAIN_TEXT = /^[\p{L}\p{M}\p{N} ._,-]*$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_WITHIN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
// what follows the `#` of a route that a client-side router reads, as against an anchor or a fragment token
const HASH_ROUTE = /#!?\//;
const MAX_VALUE_CHARS = 64;
// a longer run of each kind reads as a token or a card number rather than a word, an id or a size
const MAX_LETTERS = 24;
const MAX_DIGITS = 14;
const MAX_MIXED = 8;
const MAX_MIXED_WORDS = 2;

/** Whether `text` holds what `redactText` masks, or was masked before. */
export const holdsMasked = (text: string): boolean => redactText(text) !== text || text.includes(REDACTED);

/** The path of `address`, with the route behind its hash when it has one. */
function pathOf(address: string): string {
  const [beforeHash = '', ...afterHash] = address.split('#');
  const path = HASH_ROUTE.test(address) ? [beforeHash, ...afterHash].join('#') : beforeHash;
  return path.replace(/\?[^#]*/g, '');
}

/** Whether the path of one of `addresses` holds a credential, an email address or a mask: such a page gets no spec. */
export const holdsCredentialPath = (...addresses: string[]): boolean => addresses.some((address) => holdsMasked(pathOf(address)));

export const CREDENTIAL_PATH = 'its path holds a credential or an email address, and a spec holds no such value and no mask';

export const credentialPathLine = (path: string): string => `warning: skipped ${plainLine(redactText(path))}: ${CREDENTIAL_PATH}\n`;

const wordsOf = (name: string): string[] => (name.match(NAME_WORD) ?? []).map((word) => word.toLowerCase());

/** Whether a word of `name`, or the whole name with its separators gone, is one of `words`. */
const namesOneOf = (name: string, words: ReadonlySet<string>): boolean =>
  wordsOf(name).some((word) => words.has(word)) || words.has(name.toLowerCase().replace(/[^a-z]/g, ''));

const isCredentialName = (name: string): boolean => isSensitiveQueryName(name) || namesOneOf(name, CREDENTIAL_WORDS);

/** Whether `value` under `name` opens a page to whoever has it: a UUID or a token under a name such as `share`. */
const isCapability = (name: string, value: string): boolean =>
  namesOneOf(name, CAPABILITY_WORDS) && (UUID_WITHIN.test(value) || value.split(CHUNK_BREAK).some((chunk) => TOKEN_CHUNK.test(chunk)));

/** `text` decoded once as a form writes it, or null when an escape of it is broken. */
function decodedOnce(text: string): string | null {
  try {
    return decodeURIComponent(text.replaceAll('+', ' '));
  } catch {
    return null;
  }
}

function pairOf(parameter: string): [string, string] {
  const at = parameter.indexOf('=');
  return at < 0 ? [parameter, ''] : [parameter.slice(0, at), parameter.slice(at + 1)];
}

/** Whether a word or a number reads as one: not a long run, not letters that change case all the way. */
function isWord(word: string): boolean {
  const length = [...word].length;
  if (/^\p{N}+$/u.test(word)) return length <= MAX_DIGITS;
  if (/^[\p{L}\p{M}]+$/u.test(word)) return length <= MAX_LETTERS && (word.match(/\p{Ll}\p{Lu}/gu)?.length ?? 0) <= 1;
  return length <= MAX_MIXED;
}

const areWords = (words: string[]): boolean => words.every(isWord) && words.filter((word) => /\p{L}/u.test(word) && /\p{N}/u.test(word)).length <= MAX_MIXED_WORDS;

const isPlainName = (name: string): boolean => PLAIN_NAME.test(name) && areWords(name.split(/[._\-[\]]+/).filter(Boolean));

function isPlainValue(value: string, name: string): boolean {
  if (value !== value.trim() || [...value].length > MAX_VALUE_CHARS || !PLAIN_TEXT.test(value) || /^www\./i.test(value)) return false;
  // digits, spaces and hyphens alone, past the longest id: a card or an account number
  if (/^[\d .-]*$/.test(value) && value.replace(/\D/g, '').length > MAX_DIGITS) return false;
  const chunks = value.split(/[ ,]+/).filter(Boolean);
  const isId = ID_WORDS.has(wordsOf(name.replace(/\[.*$/, '')).at(-1) ?? '');
  if (!isId && chunks.some((chunk) => UUID.test(chunk))) return false;
  return areWords(chunks.filter((chunk) => !UUID.test(chunk)).flatMap((chunk) => chunk.split(/[._-]+/).filter(Boolean)));
}

/** Whether `crawl.excludeQuery` lists the parameter `name=value`, spaces around them aside. */
function isActing(name: string, value: string, excludeQuery: readonly string[]): boolean {
  return hasListedQuery(new URL(`http://x/?${new URLSearchParams([[name.trim(), value.trim()]])}`), excludeQuery);
}

/** What one `&` part of a query is. `;` and a second `?` hide neither an acting parameter nor a credential name in it. */
function judge(parameter: string, excludeQuery: readonly string[]): Judgment {
  const pieces = (decodedOnce(parameter) ?? parameter).split(/[;?&]/).map(pairOf);
  if (pieces.some(([name, value]) => isActing(name, value, excludeQuery))) return 'acting';
  const [name, value] = pairOf(parameter).map(decodedOnce) as [string | null, string | null];
  if (name !== null && TRACKING_NAME.test(name)) return 'tracking';
  if (holdsMasked(`?${parameter}`) || pieces.some(([piece, text]) => isCredentialName(piece) || isCapability(piece, text))) return 'credential';
  if (pieces.some(([piece]) => namesOneOf(piece, PERSONAL_WORDS))) return 'personal';
  return name !== null && value !== null && isPlainName(name) && isPlainValue(value, name) ? null : 'unsure';
}

/** The plain parameters of `search`, as the address writes them, and why others are not among them. */
function plainQuery(search: string, excludeQuery: readonly string[]): { query: string; leftOut: QueryLeftOut[] } {
  const judged = search
    .slice(1)
    .split('&')
    .filter((parameter) => parameter !== '')
    .map((parameter) => ({ parameter, why: judge(parameter, excludeQuery) }));
  return {
    query: judged.filter((j) => j.why === null).map((j) => j.parameter).join('&'),
    leftOut: (['credential', 'acting', 'personal', 'unsure'] as const).filter((why) => judged.some((j) => j.why === why)),
  };
}

/**
 * `draft` with the address its page was read at, so that a run loads that page and not the one without its query: `url` is
 * the path of `pageAddress` and the plain parameters of its query. A static route with none has no `url`; a dynamic route,
 * which needs one, has the path alone. The caller has refused a path that holds a credential (`holdsCredentialPath`), and
 * `pageAddress` has the known secrets of the config masked already.
 */
export function atPageAddress(draft: DraftSpecResult, pageAddress: string, excludeQuery: readonly string[]): { draft: DraftSpecResult; queryLeftOut: QueryLeftOut[] } {
  const page = new URL(pageAddress);
  const { query, leftOut } = plainQuery(page.search, excludeQuery);
  if (query === '' && draft.frontmatter.url === undefined) return { draft, queryLeftOut: leftOut };
  const url = query === '' ? page.pathname : `${page.pathname}?${query}`;
  return { draft: { ...draft, frontmatter: { ...draft.frontmatter, url } }, queryLeftOut: leftOut };
}

/** `address` (path and query) as a message may print it: its plain parameters only, a credential of its path masked. */
export function shownAddress(address: string, excludeQuery: readonly string[]): string {
  const at = new URL(`http://x${address}`);
  const { query } = plainQuery(at.search, excludeQuery);
  // the path is masked on its own: the value of a `;sid=` in it would take the query with it
  const path = redactText(at.pathname);
  return query === '' ? path : `${path}?${query}`;
}

/** The warnings of a draft whose `url` lost a parameter of its page's query. They name the route and never the query. */
export function queryLeftOutLines(route: string, leftOut: readonly QueryLeftOut[]): string {
  const which = {
    credential: 'that holds a credential',
    acting: 'that crawl.excludeQuery names',
    personal: 'whose name says it holds personal data',
    unsure: 'that is not a plain word or number, so it could be a credential or personal data',
  };
  return leftOut.map((why) => `warning: the url of the spec of ${plainLine(redactText(route))} leaves out a parameter of its page's query ${which[why]}\n`).join('');
}

/** What a `url` keeps of a query, printed so that a person sees what will be committed; nothing for one with no query. */
export function queryKeptLine(route: string, url: string | undefined): string {
  const at = url?.indexOf('?') ?? -1;
  return url === undefined || at < 0 ? '' : `note: the url of the spec of ${plainLine(redactText(route))} keeps the query ${plainLine(url.slice(at + 1))}\n`;
}
