import type { BrowserContext, Page, Request } from 'playwright';
import { addressPaths, routeOfUrl } from './hash-page';
import { followsTokenWord, readsAsWords } from './path-secrets';
import { redactText } from './redact';
import type { LinkStatusCache } from './types';

/** Path words a signed-in run never requests: a path segment that starts with one (after decoding) is destructive. */
export const DESTRUCTIVE_WORDS = ['logout', 'logoff', 'signout', 'signoff', 'delete', 'destroy', 'deactivate', 'unsubscribe'] as const;

/** A path segment holding a run this long of letters and digits is shown as `REDACTED`: it may be a token. */
const TOKEN_RUN = /[A-Za-z0-9]{16,}/;
/** The most letters and digits a segment may hold, with its separators taken out, before a digit or mixed case makes it a token. */
const TOKEN_LENGTH = 16;
/** The most characters of a masked path that are kept. */
const MAX_MASKED_PATH = 200;

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Whether a request pathname names a logout or delete style action. The server decodes percent escapes and an app may
 * write the word with `-` or `_` in it, so each segment is decoded, lower-cased and stripped of both before it is read.
 */
export function isDestructivePath(pathname: string): boolean {
  return pathname.split('/').some((segment) => {
    const word = decodeSegment(segment).toLowerCase().replace(/[-_]/g, '');
    return DESTRUCTIVE_WORDS.some((destructive) => word.startsWith(destructive));
  });
}

/**
 * Whether the words of a hash act. With a slash they are read as a path. A bare hash is an anchor far more often than a
 * route (`#delete-your-account`), so only a whole word of the list counts there.
 */
function actsAsHash(words: string): boolean {
  if (words.includes('/')) return isDestructivePath(words);
  return (DESTRUCTIVE_WORDS as readonly string[]).includes(words.toLowerCase().replace(/[-_]/g, ''));
}

/**
 * The route to name of an address that a link, a redirect or a script led to, when it is a logout or delete one; else
 * undefined. `asked` is the address the visit was given. A hash that `asked` did not have is read too, although it names no
 * page: a router with no slash acts on `#logout`. Its words are decoded twice, as a router may.
 */
export function destructiveRoute(to: URL, asked?: URL): string | undefined {
  if (addressPaths(to).some(isDestructivePath)) return routeOfUrl(to);
  if (to.hash === (asked?.hash ?? '')) return undefined;
  const words = to.hash.replace(/^#!?/, '').split('?')[0] as string;
  return actsAsHash(decodeSegment(decodeSegment(words))) ? `${to.pathname}${to.hash.split('?')[0]}` : undefined;
}

/** The request types that load a file and do nothing else. */
const FILE_TYPES: ReadonlySet<string> = new Set(['script', 'stylesheet', 'font', 'image', 'media']);
/** The extensions of such a file; a development server serves source files (`.tsx`, `.vue`, `.scss`) as scripts. */
const FILE_EXTENSION = /\.(?:[cm]?js|jsx|tsx?|vue|svelte|css|s[ac]ss|less|woff2?|ttf|otf|eot|png|jpe?g|gif|webp|avif|svg|ico|bmp|mp4|m4[av]|webm|og[gva]|mp3|wav|aac|flac|vtt)$/i;

/**
 * Whether the destructive word of a path is only part of its file name: `delete-icon.png`, not `sign_out.png`,
 * `logout.gif`, or a file below a folder that carries such a word (`/logout/pixel.gif`).
 */
export function namesMoreThanTheWord(pathname: string): boolean {
  const folders = pathname.split('/').map(decodeSegment).join('/').split('/');
  const name = (folders.pop() ?? '').replace(FILE_EXTENSION, '').toLowerCase().replace(/[-_]/g, '');
  return !isDestructivePath(folders.join('/')) && !(DESTRUCTIVE_WORDS as readonly string[]).includes(name);
}

/**
 * Whether a request loads a static file, told by what it is and not by its name: a lazy component is often called
 * `DeleteDialog-B3xK9a.js`. An image request to `/logout`, with no extension, can end the session and is not one. An
 * image or a media address is also the one a sign-out pixel is written as, so its name must hold more than the word.
 */
export function isStaticFile(resourceType: string, pathname: string): boolean {
  if (!FILE_TYPES.has(resourceType) || !FILE_EXTENSION.test(pathname)) return false;
  return (resourceType !== 'image' && resourceType !== 'media') || namesMoreThanTheWord(pathname);
}

/** The most stopped paths a warning or a flow error names. */
const MAX_NAMED_PATHS = 5;

/** The paths as a message names them: the first five, and how many more. */
export function namedPaths(paths: readonly string[]): string {
  const more = paths.length > MAX_NAMED_PATHS ? ` and ${paths.length - MAX_NAMED_PATHS} more` : '';
  return `${paths.slice(0, MAX_NAMED_PATHS).join(', ')}${more}`;
}

/**
 * What a pass says when a `fetch` or a script that the guard stopped may be why its page has an error: the request was
 * answered empty, so reading it as JSON or as a module throws. Undefined when nothing was stopped or the page has none.
 */
export function stoppedRequestWarning(stopped: ReadonlySet<string>, findings: ReadonlyArray<{ checkId: string }>): string | undefined {
  if (stopped.size === 0 || !findings.some((finding) => finding.checkId === 'console')) return undefined;
  return `${SAFETY_STOP_MARK} ${namedPaths([...stopped].sort())} and answered it empty; an error on this page may come from that`;
}

/**
 * Whether a path segment may hold a token or personal data: a run of 16 letters and digits; an email (`@`, also as
 * `%40`); or, once `-` `_` `.` `~` and percent escapes are taken out (a UUID, base64url, base64 with its `+` and `/`
 * escaped), 16 or more letters and digits that hold a digit or both letter cases. A long word slug
 * (`how-to-delete-my-account`) has neither, so it stays readable.
 */
function mayHoldToken(segment: string): boolean {
  if (TOKEN_RUN.test(segment)) return true;
  if (decodeSegment(segment).includes('@')) return true;
  const bare = segment.replace(/%[0-9A-Fa-f]{2}/g, '').replace(/[-_.~]/g, '');
  return bare.length >= TOKEN_LENGTH && /^[A-Za-z0-9]+$/.test(bare) && (/\d/.test(bare) || (/[a-z]/.test(bare) && /[A-Z]/.test(bare)));
}

function maskSegmentsWhere(pathname: string, isHidden: (segment: string, at: number, segments: string[]) => boolean): string {
  const masked = redactText(pathname)
    .split('/')
    .map((segment, at, segments) => (isHidden(segment, at, segments) ? 'REDACTED' : segment))
    .join('/');
  return masked.slice(0, MAX_MASKED_PATH);
}

/**
 * A pathname made safe to record: secrets redacted, every segment that may hold a token replaced by `REDACTED`, then
 * a cut at 200 characters. A delete-confirm or unsubscribe link often carries a token in its path.
 */
export function maskPath(pathname: string): string {
  return maskSegmentsWhere(pathname, mayHoldToken);
}

/**
 * `maskPath` for a name that has to stay readable, that of a file or of a page in a prompt: a segment that reads as
 * words stays, however long (`internationalization`, a dated post). A token of letters only, of one case and no longer
 * than a word, is one of these and stays too.
 */
export function maskPathKeepingWords(pathname: string): string {
  return maskSegmentsWhere(pathname, isToken);
}

const isToken = (segment: string): boolean => mayHoldToken(segment) && !readsAsWords(decodeSegment(segment));

/** The parts of an address between the signs that divide it: a segment, a name or a value of a query, an entry of a list. */
const ADDRESS_PART = /[^/?&=#;,:!|$'"*+(){}[\]<>\s]+/g;

/** A word in the name of a query whose value is a person's: a phone, an address, a birthday, a number an office gave. */
const PERSONAL_WORD =
  /^(?:(?:home|work|cell|tele|mobile|billing|shipping|delivery|street|user|customer|contact|your|my)?(?:e?mail|phone|mobile|address|addr|street)(?:address|line|number|no|nr)?|tel|(?:dateof)?birth(?:day|date|place)?|dob|ssn|iban|vat|passport|customer|(?:first|last|full|user|sur|family|given|nick|f|l)name)$/;
/** What may follow such a word and still name a part of it: `phone_model` and `customer_type` say nothing of a person. */
const PART_WORD = /^(?:number|no|nr|num|id|line|value|home|work|first|last|name|city|zip|postcode|postal|code|state|country)$/;
/** Whose name it is, before the word `name`, `first` or `last`: a file and a product have a name too. */
const PERSON_WORD = /^(?:first|last|full|user|sur|family|given|nick|middle|maiden|contact|guest|client|patient|member|owner|recipient|sender|buyer|billing|shipping|your|my|real|passenger|traveller|traveler|student|employee|applicant|holder|cardholder|card)s?$/;
/** What a switch or a filter is set to, which says nothing of a person. */
const SWITCH = /^(?:true|false|yes|no|on|off|0|1)$/i;
/** Base64 with its own `+` and `/`, which divide an address: its pieces are too short to be known as one token. */
const BASE64 = /^(?=.*[+/])[A-Za-z0-9+/]{16,}={0,2}$/;
/** Seven digits or more with what is written between them: a phone or another number of one person. A date is none. */
const LONG_NUMBER = /^\+?(?:[\s().-]*\d){7,}$/;
const DATE = /^(?:\d{4}-\d{2}-\d{2}|\d{2}[.-]\d{2}[.-]\d{4}|(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$/;

const YEAR = /^(?:19|20)\d{2}$/;

/** A phone or another long number, and no date, no list of years, dates or small numbers (`10 20 30 40`). */
function isLongNumber(text: string): boolean {
  if (!LONG_NUMBER.test(text)) return false;
  const groups = text.split(/\s+/);
  const isList = groups.length > 1 && groups.every((group) => /^[1-9]\d?$/.test(group));
  return !isList && !groups.every((group) => DATE.test(group) || (groups.length > 1 && YEAR.test(group)));
}

/** `customerName`, `user[name]`, `billing.first` and `address1` as words, without their numbers. */
const wordsOf = (name: string): string[] => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter((word) => word !== '');

function isPersonalName(name: string): boolean {
  const words = wordsOf(name);
  const said = words.findLastIndex((word) => PERSONAL_WORD.test(word));
  if (said >= 0 && words.slice(said + 1).every((word) => PART_WORD.test(word))) return true;
  const last = words.at(-1);
  if (last === 'name' && words.length === 1) return true;
  return (last === 'name' || last === 'first' || last === 'last') && words.slice(0, -1).some((word) => PERSON_WORD.test(word));
}

/** Base64 ends with its own sign, or mixes capitals, small letters and digits and is mostly no words; a path and a search are not. */
function isBase64(value: string): boolean {
  if (!BASE64.test(value)) return false;
  if (value.endsWith('=')) return true;
  if (value.startsWith('/') || !/[a-z]/.test(value) || !/[A-Z]/.test(value) || !/\d/.test(value)) return false;
  const strange = value.split(/[+/]/).filter((piece) => !readsAsWords(piece)).join('');
  return strange.length > value.length / 2;
}

function isPersonal(name: string, value: string): boolean {
  const said = decodeSegment(value);
  if (said === '') return false;
  if (isPersonalName(decodeSegment(name)) && !SWITCH.test(said)) return true;
  // a form writes a space as a plus
  const typed = decodeSegment(value.replace(/\+/g, ' ')).trim();
  return isBase64(value) || isBase64(said) || isLongNumber(typed);
}

/** The values of a query, or of one behind a hash, looked at whole, before the address is taken apart. A `;` ends one only before the next name. */
const maskValues = (rest: string): string => rest.replace(/([?&#;])([^=&?#;]+)=([^&#;]*(?:;(?![^=&#;]+=)[^&#;]*)*)/g, (all, sign: string, name: string, value: string) => (isPersonal(name, value) ? `${sign}${name}=REDACTED` : all));

/**
 * The address of a page a run was led to, made safe to record: secrets redacted, and every part of its path, query and hash
 * that may be the key of one visitor or say who it is replaced by `REDACTED`. Ordinary words stay, so that the page is found again by it.
 * Never cut: a cut address would be that of another page.
 */
export function maskPageAddress(address: string): string {
  const { origin, pathname, search, hash } = new URL(address);
  return `${origin}${maskValues(redactText(`${pathname}${search}${hash}`)).replace(ADDRESS_PART, (part) => (isToken(part) || isToken(decodeSegment(part)) ? 'REDACTED' : part))}`;
}

const IMAGE_FILE = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i;
const PIXEL_DENSITY = /@\d+(?:\.\d+)?x(?=\.)/i;

/** Whether the segment at `at` is the file name of an image in a folder that is no token and that no token word names. */
function isFileOfAFolder(segment: string, at: number, segments: string[]): boolean {
  if (at !== segments.length - 1 || !IMAGE_FILE.test(segment) || decodeSegment(segment).replace(PIXEL_DENSITY, '').includes('@')) return false;
  const folder = segments[at - 1] ?? '';
  return folder !== 'REDACTED' && !isToken(folder) && !followsTokenWord(folder, segments[at - 2] ?? '');
}

/**
 * `maskPathKeepingWords` for the address of an image: the content hash in its file name names the file and opens nothing,
 * so the name stays readable, under an ordinary folder.
 */
export function maskImagePath(pathname: string): string {
  return maskSegmentsWhere(pathname, (segment, at, segments) => isToken(segment) && !isFileOfAFolder(segment, at, segments));
}

/** The pathnames a pass did not request because of the safety list: each masked when added, listed sorted and distinct. */
export interface SkippedPaths {
  add(pathname: string): void;
  /** Absent (undefined) when nothing was skipped, so a pass that skipped nothing carries no field. */
  list(): string[] | undefined;
}

export function createSkippedPaths(): SkippedPaths {
  const seen = new Set<string>();
  return {
    add: (pathname) => void seen.add(maskPath(pathname)),
    list: () => (seen.size === 0 ? undefined : [...seen].sort()),
  };
}

/**
 * `links` that notes the pathname of every probe the cache ended with `skipped`, whoever asked: a check that probes a
 * link whose redirect leads into a destructive path gets the wrapped cache and the hop is recorded all the same. A crawl's
 * cache also stops before an excluded hop (D352): that is not the safety list, so only a destructive path is recorded.
 */
export function recordSkippedProbes(links: LinkStatusCache, skipped: SkippedPaths): LinkStatusCache {
  return {
    check: async (url) => {
      const status = await links.check(url);
      const route = status.skipped && status.finalUrl !== undefined ? destructiveRoute(new URL(status.finalUrl)) : undefined;
      if (route !== undefined) skipped.add(route);
      return status;
    },
  };
}

/** The empty answer given to a request the guard stops: it ends the request without a failure the app did not cause. */
const GUARDED_STATUS = 204;

/** What a message that reports a stopped request starts with; a flow's finding that already says it adds no hint. */
export const SAFETY_STOP_MARK = 'signed-in safety did not send a request to';

/**
 * A watch for the next top-level navigation of one page that the guard stops. A navigation answered with an empty 204
 * never commits, so a click that starts it waits for it until its own timeout: the caller races its action against
 * `stopped` and fails the step at once. `path` is the masked path once a navigation was stopped, else null.
 */
export interface StoppedNavigationWatch {
  readonly stopped: Promise<string>;
  readonly path: string | null;
  close(): void;
}

interface Watcher {
  /** the one page this watcher hears, or null for every page of the context */
  page: Page | null;
  stop(path: string): void;
}
/** The watchers of each context that has the guard, so a flow executor finds them from its page and no interface changes. */
const watchers = new WeakMap<BrowserContext, Set<Watcher>>();

/**
 * Starts watching `page` for a navigation the guard stops, from now on; undefined when the page's context has no guard
 * (an anonymous pass), so nothing changes there. Only a top-level navigation of this page counts: a prefetch or a script
 * request that the guard stops is not what a click waits for.
 * `anyPage`: hears a top-level navigation of any page of the context, not only of `page`. A flow keeps one open for its
 * whole run, because a navigation can start after an action returned (a timer, an `await` in the page's handler) and a
 * `target=_blank` link opens a page that no action watches (B6).
 */
export function watchStoppedNavigation(page: Page, options: { anyPage?: boolean } = {}): StoppedNavigationWatch | undefined {
  const set = watchers.get(page.context());
  if (set === undefined) return undefined;
  let path: string | null = null;
  let resolveStopped: (path: string) => void = () => undefined;
  const stopped = new Promise<string>((resolve) => {
    resolveStopped = resolve;
  });
  const watcher: Watcher = {
    page: options.anyPage === true ? null : page,
    stop: (stoppedPath) => {
      if (path !== null) return;
      path = stoppedPath;
      resolveStopped(stoppedPath);
    },
  };
  set.add(watcher);
  return {
    stopped,
    get path() {
      return path;
    },
    close: () => void set.delete(watcher),
  };
}

/**
 * The page of a top-level navigation request, undefined for any other request, and null for a navigation request whose
 * frame is not there yet: the first request of a tab that a click opened (`target=_blank`). No watch of one page can say
 * that tab is its own; a watch of any page of the context hears it.
 */
function topLevelPageOf(request: Request): Page | null | undefined {
  if (!request.isNavigationRequest()) return undefined;
  try {
    const frame = request.frame();
    return frame.parentFrame() === null ? frame.page() : undefined;
  } catch {
    return null;
  }
}

export interface GuardOptions {
  /**
   * The URL the pass itself navigates to (a spec route or a flow's start page). The spec author chose that page, so a
   * navigation to exactly this URL is let through even when its path looks destructive (`/deleted-items`).
   */
  allowNavigationTo?: string;
  /** Told the path (masked) of each `fetch` and script request the guard stops: see `stoppedRequestWarning`. */
  stoppedRequests?: Set<string>;
}

/**
 * Whether the context holds a cookie that a request to `url` would carry. Cookies are not scoped by port, a non-Secure
 * cookie is not scoped by scheme, and a `Domain` cookie reaches every subdomain, so another origin can receive the
 * session of the page: Playwright does the domain, path and Secure matching, and sees a cookie set during the pass too.
 */
async function cookieReaches(context: BrowserContext, url: URL): Promise<boolean> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  try {
    return (await context.cookies(url.href)).length > 0;
  } catch {
    return false;
  }
}

/**
 * The headers that let a page read the empty answer to a cross-origin request: the answer is the tool's, not the other
 * server's, so it carries no CORS headers of its own and a `fetch` of it would reject, a defect the tool itself caused.
 */
function corsHeaders(request: Request): Record<string, string> {
  const headers = request.headers();
  const origin = headers['origin'];
  if (origin === undefined) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    vary: 'origin',
    ...(headers['access-control-request-method'] ? { 'access-control-allow-methods': headers['access-control-request-method'] } : {}),
    ...(headers['access-control-request-headers'] ? { 'access-control-allow-headers': headers['access-control-request-headers'] } : {}),
  };
}

/**
 * Ends every request of `context` whose path is destructive (a framework prefetch of a sign-out link, a script
 * navigation) and that goes to `origin` or to any other origin that the context's cookies reach, unless it loads a static
 * file (`isStaticFile`), and passes every other request on with `route.fallback()`, never `route.continue()`: the newest route runs first, and `continue()` would skip
 * the header route of `sendAccessTo` and a test context's blocker.
 * A stopped request is answered with an empty 204 and never reaches the server. An abort would show up in the run as
 * `net::ERR_BLOCKED_BY_CLIENT` and a rejected `fetch`, a defect the tool itself caused. A 204 to a navigation leaves
 * the page where it is.
 * Playwright does not hand a redirect hop to a route, so a request the server redirects into a destructive path is not
 * stopped. Playwright turns the browser's HTTP cache off for a context that has a route. A request of a service worker
 * is routed too (measured on Playwright 1.64.1 with Chromium: `destructive-guard.browser.test.ts`).
 */
export async function guardDestructiveRequests(
  context: BrowserContext,
  origin: string,
  skipped: SkippedPaths,
  options: GuardOptions = {},
): Promise<void> {
  const own = options.allowNavigationTo === undefined ? undefined : pageAddress(options.allowNavigationTo);
  const watching = watchers.get(context) ?? new Set<Watcher>();
  watchers.set(context, watching);
  await context.route('**/*', async (route) => {
    const request = route.request();
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return route.fallback();
    }
    if (!isDestructivePath(url.pathname) || isStaticFile(request.resourceType(), url.pathname)) return route.fallback();
    if (url.origin !== origin && !(await cookieReaches(context, url))) return route.fallback();
    if (own !== undefined && request.isNavigationRequest() && pageAddress(url.href) === own) return route.fallback();
    skipped.add(url.pathname);
    if (['fetch', 'xhr', 'script'].includes(request.resourceType())) options.stoppedRequests?.add(maskPath(url.pathname));
    const navigating = topLevelPageOf(request);
    if (navigating !== undefined) for (const watcher of [...watching]) if (watcher.page === null || watcher.page === navigating) watcher.stop(maskPath(url.pathname));
    return route.fulfill({ status: GUARDED_STATUS, headers: corsHeaders(request) });
  });
}

/** An address as two of them are compared: without its hash, and without a user or password, which name no other page. */
function pageAddress(href: string): string {
  const url = new URL(href);
  url.hash = '';
  url.username = '';
  url.password = '';
  return url.href;
}
