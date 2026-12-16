/**
 * The rules of the `security` check that read URLs and page text, over plain facts (D286). A URL is shown as its
 * origin, its masked path and, for `secret-in-url`, the one parameter at fault with its value removed: no other
 * parameter is shown, so none can carry a secret into a message. A URL that does not parse is skipped, never thrown on.
 */
import { findSecrets, isSensitiveQueryName, maskSecrets, redactText, SECRET_SHAPES, type SecretHit, type SecretKind } from '@smokejumper/core';
import type { SecurityIssue } from './security-audits';

export const MIN_CREDENTIAL_CHARS = 16;
export const MAX_SCANNED_HTML_CHARS = 2_000_000;
export const MAX_CONSOLE_MESSAGES = 500;
/** The page decides what it logs: what is kept of one message, and of all of them. */
export const MAX_CONSOLE_MESSAGE_CHARS = 20_000;
export const MAX_CONSOLE_CHARS = 2_000_000;

/** One token of 16 or more characters: a search phrase is not a credential. */
const TOKEN_VALUE = new RegExp(`^[A-Za-z0-9._~+/=-]{${MIN_CREDENTIAL_CHARS},}$`);
/** An OAuth redirect brings these back to the app by design. */
const REDIRECT_PARAMS = new Set(['code', 'state']);
/** Browsers do not treat a loopback resource as mixed content. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface UrlScope {
  pageOrigin: string;
  apiOrigins: readonly string[];
}

/** The URL of something that goes over the network, or null. */
function webUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function decodedPath(url: URL): string {
  try {
    return decodeURIComponent(url.pathname);
  } catch {
    return url.pathname;
  }
}

/** The path as it may be shown: a secret in it is masked, also one that is percent-encoded. */
function safePath(url: URL): string {
  const decoded = decodedPath(url);
  const masked = maskSecrets(decoded);
  return redactText(masked === decoded ? url.pathname : masked);
}

const jwtIn = (text: string): SecretHit | undefined => findSecrets(text, { kinds: ['jwt'] })[0];
const shownPart = (hit: SecretHit): string => hit.shown.slice(hit.label.length + 1);

/** One finding per target, the first one kept. */
function onePerTarget(issues: ReadonlyArray<SecurityIssue | null>): SecurityIssue[] {
  const byTarget = new Map<string, SecurityIssue>();
  for (const issue of issues) if (issue && !byTarget.has(issue.target)) byTarget.set(issue.target, issue);
  return [...byTarget.values()];
}

function urlIssue(url: URL, at: string, what: string, shown: string, jwt: SecretHit | undefined): SecurityIssue {
  return {
    ruleId: 'secret-in-url',
    severity: 'high',
    target: `${url.host} ${at}`,
    subject: url.host,
    message: `secret-in-url: a request to ${url.host} carries ${what} (${shown})`,
    ...(jwt ? { extra: { kind: jwt.kind } } : {}),
  };
}

function pathIssue(url: URL): SecurityIssue | null {
  const jwt = jwtIn(decodedPath(url));
  if (!jwt) return null;
  return urlIssue(url, 'jwt', `a JWT ${shownPart(jwt)} in its path`, `${url.origin}${safePath(url)}`, jwt);
}

function paramIssue(url: URL, name: string, value: string, scope: UrlScope): SecurityIssue | null {
  const own = url.origin === scope.pageOrigin;
  const redirect = REDIRECT_PARAMS.has(name);
  const inValue = own && redirect ? undefined : jwtIn(value);
  const jwt = inValue ?? jwtIn(name);
  const sensitive = isSensitiveQueryName(name);
  const credential = !own && !scope.apiOrigins.includes(url.origin) && !redirect && sensitive && TOKEN_VALUE.test(value);
  if (!jwt && !credential) return null;
  const shownName = maskSecrets(name);
  const shownValue = inValue && !sensitive ? shownPart(inValue) : 'REDACTED';
  const shown = `${url.origin}${safePath(url)}?${value === '' ? shownName : `${shownName}=${shownValue}`}`;
  const what = jwt ? `a JWT ${shownPart(jwt)} in the parameter "${shownName}"` : `the credential parameter "${shownName}"`;
  return urlIssue(url, shownName, what, shown, jwt);
}

/** A JWT anywhere in a URL, and a credential parameter sent to an origin that is not the app's. */
export function auditRequestUrls(urls: readonly string[], scope: UrlScope): SecurityIssue[] {
  return onePerTarget(
    urls.flatMap((raw) => {
      const url = webUrl(raw);
      if (!url) return [];
      return [pathIssue(url), ...Array.from(url.searchParams, ([name, value]) => paramIssue(url, name, value, scope))];
    }),
  );
}

/**
 * The page shapes in the HTML and in the console messages, one finding per kind. `ignoredText`: the text of the marked
 * `code` and `pre` blocks; a secret that also stands there is exempt in `html` and in the console.
 */
export function auditPageText(sources: { html: string; consoleTexts: readonly string[]; ignoredText?: string }): SecurityIssue[] {
  const kinds: SecretKind[] = SECRET_SHAPES.filter((shape) => shape.inPage).map((shape) => shape.kind);
  const options = { kinds, exempt: sources.ignoredText ?? '' };
  const places = [
    { holds: 'the page HTML holds', hits: findSecrets(sources.html.slice(0, MAX_SCANNED_HTML_CHARS), options) },
    // one scan of all of them: a NUL is in no shape, so no match spans two messages
    { holds: 'a console message holds', hits: findSecrets(sources.consoleTexts.slice(0, MAX_CONSOLE_MESSAGES).join('\0'), options) },
  ];
  return kinds.flatMap((kind): SecurityIssue[] => {
    const place = places.find((p) => p.hits.some((hit) => hit.kind === kind));
    const hit = place?.hits.find((h) => h.kind === kind);
    if (!place || !hit) return [];
    const article = /^[AEIOU]/.test(hit.label) ? 'an' : 'a';
    return [{ ruleId: 'secret-in-page', severity: 'high', target: kind, subject: kind, message: `secret-in-page: ${place.holds} ${article} ${hit.shown}`, extra: { kind } }];
  });
}

export interface MixedFacts {
  readonly pageUrl: string;
  readonly subresources: readonly string[];
  readonly formActions: readonly string[];
  readonly requests: readonly string[];
}

/** Each host that is reached over http, with the paths reached on it, in the order the hosts were met. */
function httpPathsByHost(urls: readonly string[]): Map<string, string[]> {
  const byHost = new Map<string, Set<string>>();
  for (const raw of urls) {
    const url = webUrl(raw);
    if (!url || url.protocol !== 'http:' || LOOPBACK_HOSTS.has(url.hostname)) continue;
    byHost.set(url.host, (byHost.get(url.host) ?? new Set()).add(safePath(url)));
  }
  return new Map([...byHost].map(([host, paths]) => [host, [...paths].sort()]));
}

interface MixedWording {
  /** What one URL says, and what several of one host say; each is followed by the first URL. */
  prefix: '' | 'form ';
  one: string;
  many: (count: number, host: string) => string;
}

const LOADS: MixedWording = {
  prefix: '',
  one: 'this https page loads',
  many: (count, host) => `this https page loads ${count} URLs of ${host} over http, for example`,
};
const POSTS: MixedWording = {
  prefix: 'form ',
  one: 'a form on this https page posts to',
  many: (count, host) => `forms on this https page post to ${count} URLs of ${host} over http, for example`,
};

/** One finding per host: serving that host over https is one fix. */
function mixedIssues(urls: readonly string[], { prefix, one, many }: MixedWording): SecurityIssue[] {
  return [...httpPathsByHost(urls)].map(([host, paths]) => ({
    ruleId: 'mixed-content',
    severity: 'high',
    target: `${prefix}${host}`,
    subject: host,
    message: `mixed-content: ${paths.length === 1 ? one : many(paths.length, host)} http://${host}${paths[0]}`,
  }));
}

/** Nothing on a page that is not `https:`. */
export function auditMixedContent(facts: MixedFacts): SecurityIssue[] {
  if (webUrl(facts.pageUrl)?.protocol !== 'https:') return [];
  return [...mixedIssues([...facts.subresources, ...facts.requests], LOADS), ...mixedIssues(facts.formActions, POSTS)];
}
