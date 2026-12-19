// What Chrome replies, checked before it is kept (D300). A program on the port that speaks enough CDP to be taken for Chrome
// chooses every byte, and a parsed reply can take far more memory than its bytes: the values of a message are counted
// before it is parsed, and only entries and cookies of the shape and number a Chrome gives are kept.
import type { StorageState } from '@smokejumper/core';

/**
 * The most commas and opening brackets and braces one message may hold outside its texts, which bounds the values it
 * parses to. A profile with a full cookie jar and 20,000 localStorage entries an origin gave 60,146 at most.
 */
export const MAX_MESSAGE_VALUES = 500_000;
/** A full jar of Chrome holds about 3,300 cookies, partitioned ones beside it. */
export const MAX_COOKIES = 20_000;
/** The most of the name, value, domain or path of a kept cookie; Chrome stops a name and value at 4,096 bytes. */
export const MAX_COOKIE_CHARS = 8_192;
/** The most localStorage entries of one origin. */
export const MAX_STORAGE_ENTRIES = 100_000;
/** The most of one name or value of localStorage; Chrome's quota for all of an origin is about 5 million characters. */
export const MAX_STORAGE_CHARS = 8 * 1024 * 1024;
/**
 * The most bytes one read keeps, over all origins and cookies together, counted as the state file writes them (D301): each
 * text as JSON.stringify writes it, escapes included, in UTF-8, and ENTRY_OVERHEAD_BYTES for each entry and cookie. The
 * large synthetic profile (five origins at Chrome's quota, 100,230 entries, and 550 cookies of 4,000 characters) holds
 * 28,251,140 characters, about 34.7 million counted so, if its text has no escape. Text of 3-byte characters counts 3 times.
 */
export const MAX_KEPT_BYTES = 64_000_000;
/**
 * What each entry and each cookie costs besides its texts: the keys, quotes and indent of its JSON. An empty entry takes 65
 * bytes of the file (measured by a review); a cookie, with its fixed fields, 182 to 272, of which this counts only 64. So the
 * cap bounds the counted strings, not the file.
 */
export const ENTRY_OVERHEAD_BYTES = 64;

const QUOTE = 0x22;
const COMMA = 0x2c;
const OPEN_BRACKET = 0x5b;
const BACKSLASH = 0x5c;
const OPEN_BRACE = 0x7b;

/**
 * Whether the JSON `text` holds more than MAX_MESSAGE_VALUES separators, told before it is parsed and without a copy of
 * it. Texts are stepped over, so an entry that holds JSON counts as one value. For text that is no JSON the answer may
 * be either, and the parser stops at the first fault, so it builds no more than was counted.
 */
export function hasTooManyValues(text: string): boolean {
  let left = MAX_MESSAGE_VALUES;
  let isInText = false;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (isInText) {
      if (code === BACKSLASH) index += 1;
      else if (code === QUOTE) isInText = false;
    } else if (code === QUOTE) isInText = true;
    else if ((code === COMMA || code === OPEN_BRACKET || code === OPEN_BRACE) && (left -= 1) < 0) return true;
  }
  return false;
}

const BACKSPACE = 0x08;
const TAB = 0x09;
const LINE_FEED = 0x0a;
const FORM_FEED = 0x0c;
const CARRIAGE_RETURN = 0x0d;
const FIRST_PRINTABLE = 0x20;
const FIRST_TWO_BYTE = 0x80;
const FIRST_THREE_BYTE = 0x800;
const FIRST_HIGH_SURROGATE = 0xd800;
const FIRST_LOW_SURROGATE = 0xdc00;
const AFTER_SURROGATES = 0xe000;
/** `\uXXXX`: how JSON.stringify writes a control character with no short form, and a lone surrogate. */
const UNICODE_ESCAPE_BYTES = 6;
const SHORT_ESCAPE_BYTES = 2;
const SURROGATE_PAIR_BYTES = 4;

/**
 * How many bytes `text` takes in the state file, between its quotes: as JSON.stringify writes it, in UTF-8. Counted unit by
 * unit, so no second copy of a large text is built. A quote, a backslash and \b \t \n \f \r take 2, another control
 * character and a lone surrogate take 6 (`\ud800`), a surrogate pair 4, and the rest 1 to 3.
 */
export function writtenBytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < FIRST_PRINTABLE) {
      const isShort = code === TAB || code === LINE_FEED || code === FORM_FEED || code === CARRIAGE_RETURN || code === BACKSPACE;
      bytes += isShort ? SHORT_ESCAPE_BYTES : UNICODE_ESCAPE_BYTES;
    } else if (code === QUOTE || code === BACKSLASH) bytes += SHORT_ESCAPE_BYTES;
    else if (code < FIRST_TWO_BYTE) bytes += 1;
    else if (code < FIRST_THREE_BYTE) bytes += 2;
    else if (code < FIRST_HIGH_SURROGATE || code >= AFTER_SURROGATES) bytes += 3;
    else if (code < FIRST_LOW_SURROGATE && isLowSurrogate(text.charCodeAt(index + 1))) {
      bytes += SURROGATE_PAIR_BYTES;
      index += 1;
    } else bytes += UNICODE_ESCAPE_BYTES;
  }
  return bytes;
}

/** Whether `code` is a low surrogate; NaN, past the end of a text, is not. */
const isLowSurrogate = (code: number): boolean => code >= FIRST_LOW_SURROGATE && code < AFTER_SURROGATES;

/** The bytes one read has kept so far; one of these for the whole read. */
export class KeptBytes {
  private left = MAX_KEPT_BYTES;

  /** Counts one entry or cookie, made of `texts`, as kept. False once the read holds more than MAX_KEPT_BYTES. */
  take(...texts: string[]): boolean {
    this.left -= ENTRY_OVERHEAD_BYTES;
    for (const text of texts) this.left -= writtenBytes(text);
    return !this.isOver;
  }

  get isOver(): boolean {
    return this.left < 0;
  }
}

type Entry = StorageState['origins'][number]['localStorage'][number];
type StateCookie = StorageState['cookies'][number];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown, most: number): value is string => typeof value === 'string' && value.length <= most;

/**
 * The entries a page showed, as names and values alone; undefined when they are not of that shape or too many, or take
 * the read past `kept`.
 */
export function storageEntries(shown: unknown, kept: KeptBytes): Entry[] | undefined {
  if (!Array.isArray(shown) || shown.length > MAX_STORAGE_ENTRIES) return undefined;
  const entries: Entry[] = [];
  for (const entry of shown as unknown[]) {
    if (!isObject(entry) || !isText(entry.name, MAX_STORAGE_CHARS) || !isText(entry.value, MAX_STORAGE_CHARS)) return undefined;
    if (!kept.take(entry.name, entry.value)) return undefined;
    entries.push({ name: entry.name, value: entry.value });
  }
  return entries;
}

/** Whether `origin` belongs to `site` (a partition key, `scheme://domain`): the same scheme, that host or one under it. */
function isInSite(origin: URL, site: string): boolean {
  if (!URL.canParse(site)) return false;
  const { protocol, hostname } = new URL(site);
  return origin.protocol === protocol && (origin.hostname === hostname || origin.hostname.endsWith(`.${hostname}`));
}

/** Whether a cookie would be sent to one of `origins`. */
function cookieFilter(origins: readonly string[]): (cookie: { domain?: string; partitionKey?: string }) => boolean {
  const kept = origins.map((origin) => new URL(origin));
  const hosts = kept.map((url) => url.hostname);
  return (cookie) => {
    if (cookie.partitionKey !== undefined && !kept.some((url) => isInSite(url, cookie.partitionKey as string))) return false;
    const domain = cookie.domain ?? '';
    if (domain === '' || domain === '.') return false;
    if (!domain.startsWith('.')) return hosts.includes(domain);
    const bare = domain.slice(1);
    return hosts.some((host) => host === bare || host.endsWith(domain));
  };
}

/**
 * The cookies the kept origins would be sent: a domain cookie (".example.test") covers that host and its subdomains, a
 * host-only cookie (no leading dot) only its exact host. No path rule (a sign-in cookie may sit under /admin) and no
 * port rule. A partitioned cookie is kept only when the site it was set in is that of a kept origin. Playwright's
 * context.cookies(urls) also lets a parent's host-only cookie through, so it is not used.
 */
export function cookiesOf<C extends { domain?: string; partitionKey?: string }>(
  cookies: readonly C[],
  origins: readonly string[],
): C[] {
  return cookies.filter(cookieFilter(origins));
}

type CdpCookie = Omit<StateCookie, 'sameSite' | 'partitionKey'> & {
  sameSite?: StateCookie['sameSite'];
  partitionKey?: { topLevelSite: string; hasCrossSiteAncestor: boolean };
  /** the cookie is partitioned by a key the protocol cannot give, such as an opaque origin's */
  partitionKeyOpaque?: boolean;
};

/**
 * True for a cookie with no partition key, and for one whose key has the shape this code reads. A key of another shape
 * (a string, as an older Chrome sent it, or a null) cannot be told from "partitioned", so its cookie is not kept (F6).
 */
function hasReadablePartition({ partitionKey }: CdpCookie): boolean {
  if (partitionKey === undefined) return true;
  return typeof partitionKey === 'object' && partitionKey !== null && typeof partitionKey.topLevelSite === 'string';
}

const SAME_SITE: ReadonlySet<unknown> = new Set([undefined, 'Strict', 'Lax', 'None']);
const HAS_ANCESTOR: ReadonlySet<unknown> = new Set([undefined, true, false]);

/** Whether a cookie that is to be saved has every field in the shape and size Chrome gives. */
function isWhole(cookie: CdpCookie): boolean {
  const { name, value, domain, path, expires, httpOnly, secure, sameSite, partitionKey } = cookie;
  return (
    [name, value, domain, path].every((field) => isText(field, MAX_COOKIE_CHARS)) &&
    Number.isFinite(expires) &&
    typeof httpOnly === 'boolean' &&
    typeof secure === 'boolean' &&
    SAME_SITE.has(sameSite) &&
    (partitionKey === undefined ||
      (isText(partitionKey.topLevelSite, MAX_COOKIE_CHARS) && HAS_ANCESTOR.has(partitionKey.hasCrossSiteAncestor)))
  );
}

/** A cookie of `Storage.getCookies` in the shape of a Playwright storage state. */
function toStateCookie(read: CdpCookie): StateCookie {
  const { name, value, domain, path, expires, httpOnly, secure, sameSite = 'Lax', partitionKey } = read;
  const cookie = { name, value, domain, path, expires, httpOnly, secure, sameSite };
  if (!partitionKey) return cookie;
  const partitioned = { ...cookie, partitionKey: partitionKey.topLevelSite, _crHasCrossSiteAncestor: partitionKey.hasCrossSiteAncestor };
  return partitioned;
}

/** Whether a cookie that is to be saved has the shape of one, and takes no more than `kept` has left. */
function isKept(cookie: CdpCookie, kept: KeptBytes): boolean {
  if (!isWhole(cookie)) return false;
  const { name, value, domain, path, partitionKey } = cookie;
  return kept.take(name, value, domain, path, partitionKey?.topLevelSite ?? '');
}

/**
 * The cookies of a `Storage.getCookies` reply that the kept origins would be sent, as a storage state holds them.
 * Undefined when the reply is not a list of cookies, is too long, or one that would be saved is not of a cookie's shape
 * or takes the read past `kept`. The others are dropped before anything is built from them.
 */
export function stateCookies(reply: unknown, origins: readonly string[], kept: KeptBytes): StateCookie[] | undefined {
  if (!Array.isArray(reply) || reply.length > MAX_COOKIES) return undefined;
  const cookies = reply as unknown[];
  if (!cookies.every((cookie) => isObject(cookie) && typeof cookie.domain === 'string')) return undefined;
  const isSent = cookieFilter(origins);
  // without its key, or with one this code cannot read, a partitioned cookie would be taken for an ordinary one of its host
  const sent = (cookies as CdpCookie[]).filter(
    (cookie) =>
      !cookie.partitionKeyOpaque &&
      hasReadablePartition(cookie) &&
      isSent({ domain: cookie.domain, partitionKey: cookie.partitionKey?.topLevelSite }),
  );
  return sent.every((cookie) => isKept(cookie, kept)) ? sent.map(toStateCookie) : undefined;
}
