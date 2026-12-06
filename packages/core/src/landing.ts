import { matchesPathGlobs } from '@smokejumper/spec';
import type { RawFinding } from './types';

export type LandingProblem = 'redirected-offsite' | 'redirected-to-login';

export interface LandingOptions {
  loginPaths: readonly string[];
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
  return matchesPathGlobs(options.loginPaths, landedPath) ? 'redirected-to-login' : null;
}

/** The raw `page` finding for a landing problem; the message names where the page landed. */
export function landingFinding(problem: LandingProblem, requested: string, landed: string): RawFinding {
  const where = new URL(landed);
  const message =
    problem === 'redirected-offsite'
      ? `Page was redirected to another origin (${where.origin}) and not checked there: ${requested} landed on ${landed}`
      : `Page was redirected to the login page (${where.pathname}) and not checked there: the page needs a sign-in the run does not have (give the spec an auth state, or refresh the saved one if it expired)`;
  return { checkId: 'page', target: problem, severity: 'high', gating: true, message };
}
