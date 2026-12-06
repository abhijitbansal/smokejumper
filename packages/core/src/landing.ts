import { matchesPathGlobs } from '@smokejumper/spec';
import type { RawFinding } from './types';

export type LandingProblem = 'redirected-offsite' | 'redirected-to-login';

export interface LandingOptions {
  /** The spec that asked for this page signs in (`auth`); only then is a login page a problem. */
  hasAuth: boolean;
  loginPaths: readonly string[];
}

function trimTrailingSlashes(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

/**
 * Compares where `goto` was sent with where the page ended up (D141). Another origin always counts. A
 * same-origin login page counts only for a spec with `auth`, and not when the login page itself was requested.
 */
export function classifyLanding(requested: string, landed: string, options: LandingOptions): LandingProblem | null {
  const from = new URL(requested);
  const to = new URL(landed);
  if (from.origin !== to.origin) return 'redirected-offsite';
  if (!options.hasAuth) return null;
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
      : `Page was redirected to the login page (${where.pathname}) and not checked there: the saved sign-in looks expired or missing`;
  return { checkId: 'page', target: problem, severity: 'high', gating: true, message };
}
