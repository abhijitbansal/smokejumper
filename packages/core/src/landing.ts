import { matchesPathGlobs } from '@smokejumper/spec';
import type { RawFinding } from './types';

export type LandingProblem = 'redirected-offsite' | 'redirected-to-login' | 'redirected-elsewhere';

export interface LandingOptions {
  loginPaths: readonly string[];
  /**
   * The page belongs to a spec with `auth`: a sign-in the loginPaths list does not know (`/sso/start`) also lands on
   * another path of the same origin, so any such landing is a problem (`redirected-elsewhere`), never a pass (D181).
   */
  signedIn?: boolean;
}

function trimTrailingSlashes(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

/**
 * Compares where a page was sent with where it ended up (D141). Another origin counts, and so does a same-origin
 * login page, whether or not the spec signs in: a page that is not the one the spec asked for must never pass. A
 * login page that was itself requested is not a redirect.
 */
export function classifyLanding(requested: string, landed: string, options: LandingOptions): LandingProblem | null {
  const from = new URL(requested);
  const to = new URL(landed);
  if (from.origin !== to.origin) return 'redirected-offsite';
  const landedPath = trimTrailingSlashes(to.pathname);
  if (landedPath === trimTrailingSlashes(from.pathname)) return null;
  // login paths match in any letter case: `/Login` and `/LOGIN/` are sign-in pages too (D175)
  if (matchesPathGlobs(options.loginPaths, landedPath, { nocase: true })) return 'redirected-to-login';
  return options.signedIn === true ? 'redirected-elsewhere' : null;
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

/** The raw `page` finding for a landing problem; the message names where the page landed. */
export function landingFinding(problem: LandingProblem, requested: string, landed: string): RawFinding {
  const where = new URL(landed);
  // origin and path only: a landing URL at an identity provider carries state, nonce, client_id and user info (D178)
  const plain = (u: URL): string => `${u.origin}${u.pathname}`;
  const message =
    problem === 'redirected-offsite'
      ? `Page was redirected to another origin (${where.origin}) and not checked there: ${plain(new URL(requested))} landed on ${plain(where)}${
          // a canonical http to https or www. redirect of the whole site gates every page: name the cure (2.3 #3)
          isSameSiteMove(requested, landed) ? ` (the same site under another scheme or www.: set baseURL to ${where.origin})` : ''
        }`
      : problem === 'redirected-elsewhere'
        ? `Page was redirected to another path (${where.pathname}) instead of ${new URL(requested).pathname} and not checked there: the spec signs in, so this may be a sign-in page because the saved login expired (refresh it, add the path to loginPaths, or point the spec's route or url at where the page really lives)`
        : `Page was redirected to the login page (${where.pathname}) and not checked there: the page needs a sign-in the run does not have (give the spec an auth state, or refresh the saved one if it expired)`;
  return { checkId: 'page', target: problem, severity: 'high', gating: true, message };
}
