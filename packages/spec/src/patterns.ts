import picomatch from 'picomatch';
import { PERF_RULES } from './perf';
import { SECURITY_RULES } from './security';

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

const REGEX_PATTERN = /^\/(.+)\/([a-z]*)$/s;
/** What a regular expression of a user reads of a text: a page decides how long a text is, and a slow expression takes longer the longer it is. */
const MAX_REGEX_TEXT = 2000;

export function matchesTextPattern(pattern: string, text: string): boolean {
  const m = REGEX_PATTERN.exec(pattern);
  if (m) {
    try {
      return new RegExp(m[1] as string, m[2]).test(text.slice(0, MAX_REGEX_TEXT));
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

// Routes with nothing in common, in sets by shape (one segment, deeper, with a trailing slash): a glob that matches all of a set
// names no route in particular, however it is written
const PROBE_ROUTES = [
  ['/a', '/Zq9-kw_7.x', '/0'],
  ['/a/b/c', '/Zq9/kw_7.x/0/m-n/pq'],
  ['/a/', '/Zq9/kw_7.x/'],
];
// Texts as varied as what `match` reads (a message, a request, a selector, an odd one): a pattern that matches all of them matches anything
const PROBE_TEXTS = ['TypeError: x is undefined', 'GET https://cdn.test/a.js?v=2', 'div.card > img', 'Zq7Wk9vBnM4x'];
// a quantifier with no upper limit: `+`, `*`, `{2,}`, `{2,9}`
const REPEAT = String.raw`(?:[+*]|\{\d+,\d*\})`;
const NESTED_REPEAT = new RegExp(String.raw`\([^()]*${REPEAT}[^()]*\)${REPEAT}`);

/** Whether a route glob of an `ignore` rule of the config is every route (D413). */
export function isEveryRoute(glob: string): boolean {
  return isBlanketGlob(glob) || PROBE_ROUTES.some((routes) => routes.every((route) => matchesRouteGlobs([glob], route)));
}

/** Whether a `match` of an `ignore` rule of the config matches anything (D413). */
export function matchesAnyText(pattern: string): boolean {
  return PROBE_TEXTS.every((text) => matchesTextPattern(pattern, text));
}

/** Whether a `/regular expression/` repeats a group that itself repeats, as `(a+)+` does: on a long text it can take minutes. */
export function repeatsARepeat(pattern: string): boolean {
  const source = REGEX_PATTERN.exec(pattern)?.[1];
  // an escaped character and a character class are one character each
  return source !== undefined && NESTED_REPEAT.test(source.replace(/\\./g, '_').replace(/\[[^\]]*\]/g, '_'));
}

export function textPatternProblem(pattern: string): string | null {
  if (pattern.trim() === '') return 'pattern is empty';
  const m = REGEX_PATTERN.exec(pattern);
  if (!m) return null;
  let re: RegExp;
  try {
    re = new RegExp(m[1] as string, m[2]);
  } catch (e) {
    return `invalid regular expression: ${(e as Error).message}`;
  }
  if (re.test('')) return BLANKET_REASON;
  return null;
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

/**
 * Whether a `crawl.exclude` (or built-in exclude) glob names the page at `pathname`, written with or without its
 * trailing slashes: `/admin` excludes `/admin/` and `/admin/*` excludes `/admin/x/` (D230). The home page `/` keeps
 * its slash. Letter case is ignored, because a server may answer `/Logout` as it answers `/logout`.
 * `matchesPathGlobs` itself is unchanged, since login paths and suppressions read it as it is.
 */
export function matchesExcludeGlobs(globs: readonly string[], pathname: string): boolean {
  const trimmed = pathname.length > 1 ? (pathname.replace(/\/+$/, '') || '/') : pathname;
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
