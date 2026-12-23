import { matchesPathGlobs, withoutTrailingSlashes } from '@smokejumper/spec';
import { maskPath } from './destructive-paths';
import { addressPaths, hashPathOf, isHashPage, routeOfUrl } from './hash-page';
import type { RawFinding } from './types';

export type LandingProblem = 'redirected-offsite' | 'redirected-to-login' | 'redirected-elsewhere';

/** The problem word of a `page` finding, also its target; `details.kind` of the finding says it as data (D311). */
export type PageFindingKind = 'unreachable' | LandingProblem;

export interface LandingOptions {
  loginPaths: readonly string[];
  /**
   * The page belongs to a spec with `auth`: a sign-in the loginPaths list does not know (`/sso/start`) also lands on
   * another path of the same origin, so any such landing is a problem (`redirected-elsewhere`), never a pass (D181).
   */
  signedIn?: boolean;
}

function trimTrailingSlashes(pathname: string): string {
  return withoutTrailingSlashes(pathname) || '/';
}

/** The path inside the hash of a hash page, its trailing slash dropped. */
function insideHash(url: URL): string | undefined {
  const path = hashPathOf(url);
  return path === undefined ? undefined : trimTrailingSlashes(path);
}

/**
 * Compares where a page was sent with where it ended up (D141). Another origin counts, and so does a same-origin
 * login page, whether or not the spec signs in: a page that is not the one the spec asked for must never pass. A
 * login page that was itself requested is not a redirect.
 *
 * A login page behind a hash (`/#/login`) is one too (D452). Another difference in a hash counts only when the page asked
 * for was a hash page: an app that rewrites `/` to `/#/home` has not sent the visitor elsewhere.
 */
export function classifyLanding(requested: string, landed: string, options: LandingOptions): LandingProblem | null {
  const from = new URL(requested);
  const to = new URL(landed);
  if (from.origin !== to.origin) return 'redirected-offsite';
  const landedPath = trimTrailingSlashes(to.pathname);
  const fromHash = insideHash(from);
  const toHash = insideHash(to);
  const askedForLogin = fromHash === undefined && isLoginPath(from.pathname, options.loginPaths);
  if (toHash !== undefined && toHash !== fromHash && !askedForLogin && isLoginPath(toHash, options.loginPaths)) return 'redirected-to-login';
  const samePath = landedPath === trimTrailingSlashes(from.pathname);
  if (samePath && (fromHash === undefined || fromHash === toHash)) return null;
  if (!samePath && isLoginPath(landedPath, options.loginPaths)) return 'redirected-to-login';
  return options.signedIn === true ? 'redirected-elsewhere' : null;
}

/** Whether a path is a sign-in page by `loginPaths`, in any letter case: `/Login` and `/LOGIN/` are sign-in pages too (D175). */
export function isLoginPath(pathname: string, loginPaths: readonly string[]): boolean {
  return matchesPathGlobs(loginPaths, trimTrailingSlashes(pathname), { nocase: true });
}

/** The words that name a sign-in or a sign-up when they are a whole part of a path, without `-`, `_` and a file ending. */
const SIGN_IN_WORDS = new Set(['login', 'signin', 'signup', 'register', 'sso', 'oauth', 'oauth2', 'auth']);

/**
 * Whether an address is, by its path, one where a visitor signs in or up: a path of `loginPaths`, or one with such a word
 * as a whole part (`/sso/start`, `/docs/auth`; not `/docs/authentication-guide`). Wider than `isLoginPath`, so it is no
 * proof of a lost sign-in: it only keeps a rule from calling such a page harmless.
 */
export function isSignInAddress(address: string, loginPaths: readonly string[]): boolean {
  const words = (path: string): string[] => path.toLowerCase().split('/').map((part) => part.replace(/\.[a-z]+$/, '').replace(/[-_]/g, ''));
  return addressPaths(new URL(address)).some((path) => isLoginPath(path, loginPaths) || words(path).some((word) => SIGN_IN_WORDS.has(word)));
}

/** The route of a page of the app as a message names it, masked: a token can sit in a path, and behind a hash. */
const shownRoute = (url: URL): string => maskPath(routeOfUrl(url));

/**
 * What a pass says when a page that it checks ended on another route than the one asked for, or undefined. A canonical
 * redirect (`/dashboard` to `/dashboard/overview`) is normal, but the checks ran on another page, and a reader of the
 * report should be able to see that (D175).
 */
export function landedNote(requested: string, landed: string): string | undefined {
  const wanted = new URL(requested);
  const to = new URL(landed);
  // a hash page is compared with the hash it ends on, a document by its path alone: it may write any hash to itself
  const place = (url: URL): string => trimTrailingSlashes(isHashPage(wanted) ? routeOfUrl(url) : url.pathname);
  return place(wanted) === place(to) ? undefined : `landed on ${maskPath(place(to))} instead of ${maskPath(place(wanted))}; checked where it landed`;
}

function withoutWww(hostname: string): string {
  return hostname.startsWith('www.') ? hostname.slice('www.'.length) : hostname;
}

/**
 * True when `to` is the same site as `from` under another scheme (`http` to `https`) or with `www.` added or
 * dropped (D145). A different port counts only together with a different scheme: the dev port of a plain
 * `http` server is not the port of its `https` twin, but two ports on one scheme are two apps.
 */
export function isSameSiteMove(from: string, to: string): boolean {
  const a = new URL(from);
  const b = new URL(to);
  const web = (u: URL) => u.protocol === 'http:' || u.protocol === 'https:';
  if (!web(a) || !web(b) || a.origin === b.origin) return false;
  if (withoutWww(a.hostname) !== withoutWww(b.hostname)) return false;
  return a.protocol !== b.protocol || a.port === b.port;
}

export interface LandingFindingOptions {
  /** A crawl: the origin comes from the start URL, so the hint names the start URL, not `baseURL` (D228). */
  crawl?: boolean;
  /** The name of the spec's auth state when that state has no `setup` script: a login redirect then names the command (D279). */
  signInAgain?: string;
}

/** Appended, so the message still starts as the docs quote it. A name is a config key: it is kept on one line. */
function signInHint(options: LandingFindingOptions): string {
  if (options.signInAgain === undefined) return '';
  const name = options.signInAgain.replace(/[\u0000-\u001f\u007f]+/g, ' ');
  return `. Run smokejumper auth from-chrome ${name} to sign in again.`;
}

/**
 * The hint after a same-site move (2.3 #3, D228). A move to the same scheme or to https names the cure, `baseURL` in a
 * run and the start URL in a crawl. A move from https to http names none: `http://` as a `baseURL` would send
 * `http.headers` in clear text, and D198 never sends them to an origin a crawl start URL reached by a downgrade. The text
 * does not say the headers are never sent there: Playwright puts them back on every hop of a redirect the app itself
 * makes (D156), so that claim would be false for a page pass.
 */
function sameSiteHint(requested: string, landed: string, options: LandingFindingOptions): string {
  if (!isSameSiteMove(requested, landed)) return '';
  if (new URL(requested).protocol === 'https:' && new URL(landed).protocol === 'http:') {
    return ' (the same site redirected from https to http; do not point the run at the http origin, which would send http.headers and http.credentials in clear text)';
  }
  const origin = new URL(landed).origin;
  return ` (the same site under another scheme or www.: ${options.crawl === true ? `start the crawl at ${origin}` : `set baseURL to ${origin}`})`;
}

/** The raw `page` finding for a landing problem; the message names where the page landed. */
export function landingFinding(problem: LandingProblem, requested: string, landed: string, options: LandingFindingOptions = {}): RawFinding {
  const where = new URL(landed);
  const asked = new URL(requested);
  // origin and masked path only: a landing URL at an identity provider carries state, nonce, client_id and user info, and
  // the hash of another origin is no page of the app (D178)
  const offsite = `${where.origin}${maskPath(where.pathname)}`;
  const message =
    problem === 'redirected-offsite'
      ? `Page was redirected to another origin (${where.origin}) and not checked there: ${asked.origin}${shownRoute(asked)} landed on ${offsite}${sameSiteHint(requested, landed, options)}`
      : problem === 'redirected-elsewhere'
        ? `Page was redirected to another path (${shownRoute(where)}) instead of ${shownRoute(asked)} and not checked there: the spec signs in, so this may be a sign-in page because the saved login expired (refresh it, add the path to loginPaths, or point the spec's route or url at where the page really lives)`
        : `Page was redirected to the login page (${shownRoute(where)}) and not checked there: the page needs a sign-in the run does not have (give the spec an auth state, or refresh the saved one if it expired)${signInHint(options)}`;
  // the origin only, like the message: a landing URL at an identity provider carries state and a nonce (D178)
  return { checkId: 'page', target: problem, severity: 'high', gating: true, message, details: { kind: problem, landed: where.origin } };
}
