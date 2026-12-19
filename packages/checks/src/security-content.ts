/**
 * The rules of the `security` check that read URLs and page text, over plain facts (D286). A URL is shown as its
 * origin, its masked path and, for `secret-in-url`, the one parameter at fault with its value removed: no other
 * parameter is shown, so none can carry a secret into a message. A URL that does not parse is skipped, never thrown on.
 */
import { capText, findSecrets, maskSecrets, redactText, SECRET_SHAPES, type SecretHit, type SecretKind } from '@smokejumper/core';
import { MAX_SHOWN_HOST_CHARS, MAX_SHOWN_NAME_CHARS, MAX_SHOWN_PATH_CHARS, type SecurityIssue } from './security-audits';
import { isCredentialName, isGoogleHost, isPassword, isPublicValue, shortenOpaque, signingParamsOf } from './url-credentials';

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
const isLoopback = (host: string): boolean =>
  host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);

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
    // one byte that is no UTF-8 must not hide a secret written with encoded characters further on
    return url.pathname.replace(/%([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
}

/**
 * The path as it may be shown: a secret in it is masked, also one that is percent-encoded, opaque runs go, and then it
 * is cut. A URL is as long as the page makes it, and a message is made for every parameter at fault.
 */
function safePath(url: URL): string {
  const decoded = decodedPath(url);
  const masked = maskSecrets(decoded);
  return capText(shortenOpaque(redactText(masked === decoded ? url.pathname : masked)), MAX_SHOWN_PATH_CHARS);
}

/** A host or an origin as it may be shown. DNS allows 253 characters, so no real one is cut. */
const shownHost = (host: string): string => capText(host, MAX_SHOWN_HOST_CHARS);
const shownParam = (name: string): string => capText(maskSecrets(name), MAX_SHOWN_NAME_CHARS);

/**
 * The first secret of a known shape in `text`, leaving aside a Google key on its way to Google and the one kind that
 * `carried` says this place holds by design. No name and no host exempts any other kind.
 */
const shapeIn = (url: URL, text: string, carried?: SecretKind): SecretHit | undefined =>
  findSecrets(text).find((hit) => hit.kind !== carried && !(hit.kind === 'google-api-key' && isGoogleHost(url)));

/**
 * The key id that a presigned URL names its signer by, and the code or state of an OAuth redirect on its way back to the
 * app, which some providers write as a JWT.
 */
function carriedBy(name: string, { own, signing }: { own: boolean; signing: boolean }): SecretKind | undefined {
  if (signing && /^(?:x-amz-credential|awsaccesskeyid)$/i.test(name)) return 'aws-access-key-id';
  return own && REDIRECT_PARAMS.has(name) ? 'jwt' : undefined;
}
const shownPart = (hit: SecretHit): string => hit.shown.slice(hit.label.length + 1);
const articleFor = (label: string): string => (/^[AEIOU]/.test(label) ? 'an' : 'a');
const named = (hit: SecretHit): string => `${articleFor(hit.label)} ${hit.label} ${shownPart(hit)}`;

/** One finding per target, the first one kept. */
function onePerTarget(issues: ReadonlyArray<SecurityIssue | null>): SecurityIssue[] {
  const byTarget = new Map<string, SecurityIssue>();
  for (const issue of issues) if (issue && !byTarget.has(issue.target)) byTarget.set(issue.target, issue);
  return [...byTarget.values()];
}

function urlIssue(url: URL, separator: '/' | ' ', at: string, what: string, shown: string, hit: SecretHit | undefined): SecurityIssue {
  const host = shownHost(url.host);
  return {
    ruleId: 'secret-in-url',
    severity: 'high',
    target: `${host}${separator}${at}`,
    subject: host,
    message: `secret-in-url: a request to ${host} carries ${what} (${shown})`,
    ...(hit ? { extra: { kind: hit.kind } } : {}),
  };
}

function pathIssue(url: URL, path: () => string): SecurityIssue | null {
  const hit = shapeIn(url, decodedPath(url));
  if (!hit) return null;
  // `<host>/<kind>`, where a parameter's target is `<host> <name>`: a parameter named like the kind is not the path
  return urlIssue(url, '/', hit.kind, `${named(hit)} in its path`, `${shownHost(url.origin)}${path()}`, hit);
}

function paramIssue(url: URL, path: () => string, [name, value]: [string, string], scope: UrlScope, signing: boolean): SecurityIssue | null {
  const own = url.origin === scope.pageOrigin;
  const inValue = shapeIn(url, value, carriedBy(name, { own, signing }));
  const hit = inValue ?? shapeIn(url, name);
  const credentialName = isCredentialName(name);
  const elsewhere = !signing && !own && !scope.apiOrigins.includes(url.origin) && !REDIRECT_PARAMS.has(name);
  const credential = elsewhere && credentialName && (isPassword(name, value) || TOKEN_VALUE.test(value)) && !isPublicValue(url, value);
  if (!hit && !credential) return null;
  const shownName = shownParam(name);
  const shownValue = inValue && !credentialName ? shownPart(inValue) : 'REDACTED';
  const shown = `${shownHost(url.origin)}${path()}?${value === '' ? shownName : `${shownName}=${shownValue}`}`;
  const what = hit ? `${named(hit)} in the parameter "${shownName}"` : `the credential parameter "${shownName}"`;
  return urlIssue(url, ' ', shownName, what, shown, hit);
}

/**
 * The path and every parameter of one URL. A parameter that signs a presigned URL is no credential for its name; a
 * secret of a known shape in it is still one.
 */
function urlIssues(url: URL, scope: UrlScope): Array<SecurityIssue | null> {
  const signs = signingParamsOf(url);
  // worked out once for the URL, and only for one that has a finding
  let shownPath: string | undefined;
  const path = (): string => (shownPath ??= safePath(url));
  return [pathIssue(url, path), ...Array.from(url.searchParams).map((param) => paramIssue(url, path, param, scope, signs(param[0])))];
}

/** A secret of a known shape anywhere in a URL, and a credential parameter sent to an origin that is not the app's. */
export function auditRequestUrls(urls: readonly string[], scope: UrlScope): SecurityIssue[] {
  return onePerTarget(
    urls.flatMap((raw) => {
      const url = webUrl(raw);
      return url ? urlIssues(url, scope) : [];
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
    const severity = kind === 'google-api-key' ? 'medium' : 'high'; // a browser key is usually meant to be there
    return [{ ruleId: 'secret-in-page', severity, target: kind, subject: kind, message: `secret-in-page: ${place.holds} ${articleFor(hit.label)} ${hit.shown}`, extra: { kind } }];
  });
}

export interface MixedFacts {
  readonly pageUrl: string;
  /** The page's policy holds `upgrade-insecure-requests`: the browser asks over https for every http URL, forms too. */
  readonly upgradesInsecure: boolean;
  readonly subresources: readonly string[];
  readonly formActions: readonly string[];
  readonly requests: readonly string[];
}

/** Each host that is reached over http, with the paths reached on it, in the order the hosts were met. */
function httpPathsByHost(urls: readonly string[]): Map<string, string[]> {
  const byHost = new Map<string, Set<string>>();
  for (const raw of urls) {
    const url = webUrl(raw);
    if (!url || url.protocol !== 'http:' || isLoopback(url.hostname)) continue;
    const host = shownHost(url.host);
    byHost.set(host, (byHost.get(host) ?? new Set()).add(safePath(url)));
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

/** Nothing on a page that is not `https:`, or whose policy upgrades every http URL. */
export function auditMixedContent(facts: MixedFacts): SecurityIssue[] {
  if (facts.upgradesInsecure || webUrl(facts.pageUrl)?.protocol !== 'https:') return [];
  return [...mixedIssues([...facts.subresources, ...facts.requests], LOADS), ...mixedIssues(facts.formActions, POSTS)];
}
