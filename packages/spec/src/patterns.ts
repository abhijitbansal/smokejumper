import picomatch from 'picomatch';
import { PERF_RULES } from './perf';
import { matchTexts, REGEX_PATTERN } from './regex-limit';
import { SECURITY_RULES } from './security';
import { PAGE_BASICS_RULES } from './page-basics';

export const BLANKET_REASON =
  'blanket suppressions are not allowed (D28): name a selector, request or message instead of switching a check off';

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const BLANKET_GLOBS = new Set(['*', '**', '/*', '/**']);
const BLANKET_SELECTORS = new Set(['*', 'html', 'body', ':root']);

export interface ParsedRequestPattern {
  method?: string;
  pathGlob: string;
  statuses?: number[];
}

export function parseRequestPattern(p: string): ParsedRequestPattern {
  const tokens = p.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) throw new Error('request pattern is empty');
  let method: string | undefined;
  const first = tokens[0] as string;
  if (HTTP_METHODS.has(first.toUpperCase()) && first === first.toUpperCase()) {
    method = first;
    tokens.shift();
  }
  let statuses: number[] | undefined;
  const last = tokens[tokens.length - 1];
  if (tokens.length > 1 && last !== undefined && /^\d{3}(,\d{3})*$/.test(last)) {
    statuses = last.split(',').map(Number);
    tokens.pop();
  }
  if (tokens.length !== 1) {
    throw new Error(
      `invalid request pattern "${p}": expected [METHOD ]<path-glob>[ <status>[,<status>...]], for example "GET /api/orders 401"`,
    );
  }
  const pathGlob = tokens[0] as string;
  if (BLANKET_GLOBS.has(pathGlob)) throw new Error(`"${p}": ${BLANKET_REASON}`);
  if (!pathGlob.startsWith('/')) {
    throw new Error(`invalid request pattern "${p}": the path glob must start with "/"`);
  }
  const parsed: ParsedRequestPattern = { pathGlob };
  if (method !== undefined) parsed.method = method;
  if (statuses !== undefined) parsed.statuses = statuses;
  return parsed;
}

export function matchesRequestPattern(
  p: ParsedRequestPattern,
  req: { method: string; url: string; status?: number },
): boolean {
  if (p.method !== undefined && p.method.toUpperCase() !== req.method.toUpperCase()) return false;
  if (p.statuses !== undefined && (req.status === undefined || !p.statuses.includes(req.status))) return false;
  let target: string;
  try {
    const u = new URL(req.url, 'http://localhost');
    target = p.pathGlob.includes('?') ? u.pathname + u.search : u.pathname;
  } catch {
    return false;
  }
  return picomatch.isMatch(target, p.pathGlob, { dot: true });
}

export function matchesTextPattern(pattern: string, text: string): boolean {
  const m = REGEX_PATTERN.exec(pattern);
  if (m) {
    try {
      return new RegExp(m[1] as string, m[2]).test(text);
    } catch {
      return false;
    }
  }
  return pattern !== '' && text.includes(pattern);
}

export function isBlanketSelector(selector: string): boolean {
  return BLANKET_SELECTORS.has(selector.trim().toLowerCase());
}

export function isBlanketGlob(glob: string): boolean {
  return BLANKET_GLOBS.has(glob.trim());
}

// What a rule of the config's `ignore` may match: a pattern or glob that matches this share of ordinary texts or routes, or more, hides
// nearly the whole check, however it is written. The sets are a safeguard against a mistake, no guarantee: a rule can match fewer of
// these and still match nearly everything of one app.
const NEARLY_EVERY = 0.8;
// The home page, then routes of one, two and three segments
const PROBE_ROUTES = [
  '/', '/pricing', '/about', '/login', '/checkout', '/products/shoes', '/blog/hello-world', '/docs/getting-started',
  '/account/settings', '/admin/users/42', '/products/shoes/reviews', '/blog/2024/launch',
];
// What `match` reads: a console message, a failed request, an a11y message, a selector
const PROBE_TEXTS = [
  "TypeError: Cannot read properties of undefined (reading 'map')",
  'Uncaught ReferenceError: analytics is not defined',
  'Failed to load resource: the server responded with a status of 404 ()',
  'ResizeObserver loop completed with undelivered notifications.',
  'GET https://cdn.example.com/assets/app.3f9c1.js 404',
  'POST https://api.example.com/v1/orders 500',
  'Refused to connect to https://stats.example.com/collect because it violates the Content Security Policy',
  'Elements must have sufficient color contrast',
  'div.card > img',
  '#root > main > section:nth-child(2)',
  '.data-grid',
  'a[href="/pricing"]',
];

const isNearlyEvery = (hits: readonly boolean[]): boolean => hits.filter(Boolean).length >= hits.length * NEARLY_EVERY;

/** Whether a route glob of an `ignore` rule of the config matches nearly every ordinary route (D413). */
export function matchesNearlyEveryRoute(glob: string): boolean {
  return isNearlyEvery(PROBE_ROUTES.map((route) => matchesRouteGlobs([glob], route)));
}

export const TOO_SLOW = 'took too long on a short text (more than a quarter of a second); write it so that it does not backtrack, for example without a repeated group inside a repeated group';

/** What a `match` of an `ignore` rule of the config does with ordinary texts (D413): it matches nearly all of them, or an expression is too slow even on these. */
export function probeTexts(pattern: string): 'nearly-every' | 'too-slow' | null {
  const { hits, timedOut } = matchTexts(pattern, PROBE_TEXTS);
  if (timedOut) return 'too-slow';
  return isNearlyEvery(hits) ? 'nearly-every' : null;
}

export function textPatternProblem(pattern: string): string | null {
  if (pattern.trim() === '') return 'pattern is empty';
  const m = REGEX_PATTERN.exec(pattern);
  if (!m) return null;
  try {
    new RegExp(m[1] as string, m[2]);
  } catch (e) {
    return `invalid regular expression: ${(e as Error).message}`;
  }
  const { hits, timedOut } = matchTexts(pattern, ['']);
  if (timedOut) return TOO_SLOW;
  return hits[0] === true ? BLANKET_REASON : null;
}

/** `<rule>` or `<rule> <glob>`, split at the first run of whitespace. */
function splitRulePattern(pattern: string): { rule: string; glob?: string } {
  const trimmed = pattern.trim();
  const split = /\s+/.exec(trimmed);
  if (split === null) return { rule: trimmed };
  const glob = trimmed.slice(split.index + split[0].length).trim();
  return { rule: trimmed.slice(0, split.index), glob };
}

/** Why a `<rule> [glob]` suppression of the check `label` cannot be accepted, or null. */
function rulePatternProblem(pattern: string, label: string, rules: readonly string[]): string | null {
  const { rule, glob } = splitRulePattern(pattern);
  if (rule === '*' || (glob !== undefined && isBlanketGlob(glob))) return `"${pattern}": ${BLANKET_REASON}`;
  if (!rules.includes(rule)) return `"${pattern}": unknown ${label} rule "${rule}"; accepted: ${rules.join(', ')}`;
  return null;
}

/** A `checks.perf.ignore` pattern: `<rule>` or `<rule> <path glob>`. */
export function parsePerfPattern(pattern: string): { rule: string; glob?: string } {
  return splitRulePattern(pattern);
}

export function perfPatternProblem(pattern: string): string | null {
  return rulePatternProblem(pattern, 'perf', PERF_RULES);
}

/** A `checks.security.ignore` pattern: `<rule>` or `<rule> <glob>`; the glob is matched against the finding's subject. */
export function parseSecurityPattern(pattern: string): { rule: string; glob?: string } {
  return splitRulePattern(pattern);
}

export function securityPatternProblem(pattern: string): string | null {
  return rulePatternProblem(pattern, 'security', SECURITY_RULES);
}

/** A glob of `host/path` that matches every address there is. */
const EVERY_ADDRESS = new Set(['**/*', '*/**', '**/**']);

/** A `checks.outside-links.ignore` pattern is a glob of the address without its scheme: `example.org/**`. */
export function outsideLinksPatternProblem(pattern: string): string | null {
  const glob = pattern.trim();
  if (isBlanketGlob(glob) || EVERY_ADDRESS.has(glob)) return `"${pattern}": ${BLANKET_REASON}`;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(glob);
  return scheme ? `"${pattern}": write the address without "${scheme[0]}": ${glob.slice(scheme[0].length)}` : null;
}

/** A `checks.page-basics.ignore` pattern is a rule id alone: a spec is one route already. */
export function pageBasicsPatternProblem(pattern: string): string | null {
  const rule = pattern.trim();
  return (PAGE_BASICS_RULES as readonly string[]).includes(rule) ? null : `"${pattern}": unknown page-basics rule "${rule}"; accepted: ${PAGE_BASICS_RULES.join(', ')}`;
}

/**
 * `text` without the slashes at its end; empty when it is nothing but slashes. A loop, not `/\/+$/`: that pattern starts
 * again at every slash, and a page chooses how many slashes its link holds.
 */
export function withoutTrailingSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === '/') end--;
  return text.slice(0, end);
}

/**
 * Whether a `crawl.exclude` (or built-in exclude) glob names the page at `pathname`, written with or without its
 * trailing slashes: `/admin` excludes `/admin/` and `/admin/*` excludes `/admin/x/` (D230). The home page `/` keeps
 * its slash. Letter case is ignored, because a server may answer `/Logout` as it answers `/logout`.
 * `matchesPathGlobs` itself is unchanged, since login paths and suppressions read it as it is.
 */
export function matchesExcludeGlobs(globs: readonly string[], pathname: string): boolean {
  const decoded = decodeUnreserved(pathname);
  // many servers answer `//admin` as they answer `/admin` (D427)
  const folded = decoded.replace(/\/{2,}/g, '/');
  return [...new Set([pathname, decoded, folded])].some((form) => matchesTrimmed(globs, form));
}

/** The path with the escapes of unreserved characters (letters, digits, `-`, `.`, `_`, `~`) written as those characters, which a server reads the same: `/%61dmin` is `/admin`. */
export function decodeUnreserved(pathname: string): string {
  if (!pathname.includes('%')) return pathname;
  return pathname.replace(/%([0-9a-f]{2})/gi, (escape, hex: string) => {
    const char = String.fromCharCode(Number.parseInt(hex, 16));
    return /[A-Za-z0-9._~-]/.test(char) ? char : escape;
  });
}

function matchesTrimmed(globs: readonly string[], pathname: string): boolean {
  const trimmed = pathname.length > 1 ? (withoutTrailingSlashes(pathname) || '/') : pathname;
  const nocase = { nocase: true };
  return matchesPathGlobs(globs, pathname, nocase) || (trimmed !== pathname && matchesPathGlobs(globs, trimmed, nocase));
}

/** What `exclude` and `--exclude` take (D412): a path glob that starts with `/` or `*`. */
export function isExcludeGlob(glob: string): boolean {
  return /^[/*]/.test(glob);
}

/**
 * Whether a glob names a route (D412, D413): the route as a spec writes it (`/products/[id]`, where `[id]` is text and not a
 * character class), or the path of the page, when there is one. Matched as `matchesExcludeGlobs` matches.
 */
export function matchesRouteGlobs(globs: readonly string[], route: string, pathname?: string): boolean {
  return globs.includes(route) || matchesExcludeGlobs(globs, route) || (pathname !== undefined && matchesExcludeGlobs(globs, pathname));
}

/**
 * `matchesPathGlobs` for many paths: each glob is compiled once, and the returned function answers for one pathname (with or without
 * its leading slashes) as `matchesPathGlobs` does. A caller that matches a long list takes this, since `picomatch.isMatch` compiles
 * its glob on every call. `matchesPathGlobs` itself is unchanged.
 */
export function pathGlobMatcher(globs: readonly string[], options: { nocase?: boolean } = {}): (pathname: string) => boolean {
  const pick = { dot: true, nocase: options.nocase === true };
  const compiled = globs.map((g) => picomatch(g, pick));
  return (pathname) => {
    const bare = pathname.replace(/^\/+/, '');
    return compiled.some((match) => match(pathname) || match(bare));
  };
}

export function matchesPathGlobs(globs: readonly string[], pathname: string, options: { nocase?: boolean } = {}): boolean {
  const bare = pathname.replace(/^\/+/, '');
  const pick = { dot: true, nocase: options.nocase === true };
  return globs.some((g) => picomatch.isMatch(pathname, g, pick) || picomatch.isMatch(bare, g, pick));
}
