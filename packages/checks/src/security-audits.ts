/**
 * The header-backed rules of the `security` check, over plain facts (D284, D285). No function here keeps a cookie value
 * or returns a header value: an issue names the header or the cookie, never what it holds.
 */
import { capText, type HeaderEvidence, type SecretKind, type Severity } from '@smokejumper/core';
import type { SecurityRuleId } from '@smokejumper/spec';

/** The most characters of a path, a host and a name that an issue shows: the page chooses all three. */
export const MAX_SHOWN_PATH_CHARS = 200;
export const MAX_SHOWN_HOST_CHARS = 260;
export const MAX_SHOWN_NAME_CHARS = 80;

export interface SecurityIssue {
  ruleId: SecurityRuleId;
  severity: Severity;
  /** Route-free and value-free, so one fix is one row and a fingerprint is the same on every run. */
  target: string;
  /** What a `checks.security.ignore` glob is matched against. */
  subject: string;
  message: string;
  /** Extra `details` keys: `kind`, `missing`. */
  extra?: { kind?: SecretKind; missing?: string[]; headers?: HeaderEvidence[] };
}

/** What `response.headersArray()` gives: names as sent, a repeated header as separate entries or joined. */
export interface HeaderEntry {
  readonly name: string;
  readonly value: string;
}

/** Every value of the header `name` (lower case), joined with `, ` as a list header is, or null when absent. */
function headerValue(headers: readonly HeaderEntry[], name: string): string | null {
  const values = headers.filter((h) => h.name.toLowerCase() === name).map((h) => h.value);
  return values.length === 0 ? null : values.join(', ');
}

/** The facts of the document response: its header names, and two values that are policy text, never a credential. */
export interface DocumentFacts {
  readonly names: ReadonlySet<string>;
  readonly csp: string | null;
  readonly contentTypeOptions: string | null;
  /** The headers as a `missing-headers` finding keeps them (D564). */
  readonly headers: readonly HeaderEvidence[];
}

/** The headers whose value says how a page may be shown and cached and holds nothing of a visitor. Any other is kept by name alone. */
const SHOWN_VALUES: ReadonlySet<string> = new Set([
  'cache-control', 'content-encoding', 'content-security-policy', 'content-security-policy-report-only', 'content-type', 'cross-origin-embedder-policy',
  'cross-origin-opener-policy', 'cross-origin-resource-policy', 'permissions-policy', 'referrer-policy', 'strict-transport-security', 'vary',
  'x-content-type-options', 'x-frame-options', 'x-xss-protection',
]);
export const MAX_EVIDENCE_HEADERS = 30;
export const MAX_HEADER_NAME_CHARS = 100;
export const MAX_HEADER_VALUE_CHARS = 200;
/** A policy's nonce is new on each response, and a script that knows it may run. */
const NONCE = /'nonce-[^']*'/gi;

/** One entry for each name, sorted, so that the same response reads the same on every run. */
function headerEvidence(headers: readonly HeaderEntry[]): HeaderEvidence[] {
  const names = [...new Set(headers.map((h) => h.name.toLowerCase()))].sort().slice(0, MAX_EVIDENCE_HEADERS);
  return names.map((name) => {
    const kept = { name: capText(name, MAX_HEADER_NAME_CHARS) };
    if (!SHOWN_VALUES.has(name)) return kept;
    const value = headers.filter((h) => h.name.toLowerCase() === name).map((h) => h.value).join(', ');
    return { ...kept, value: capText(value.replace(NONCE, "'nonce-…'"), MAX_HEADER_VALUE_CHARS) };
  });
}

export function documentFacts(headers: readonly HeaderEntry[]): DocumentFacts {
  return {
    names: new Set(headers.map((h) => h.name.toLowerCase())),
    csp: headerValue(headers, 'content-security-policy'),
    contentTypeOptions: headerValue(headers, 'x-content-type-options'),
    headers: headerEvidence(headers),
  };
}

export interface DocumentPage {
  isHttps: boolean;
  devServer: boolean;
  metaCsp: boolean;
  metaReferrer: boolean;
}

/** A directive of any policy: policies are separated by `,` and directives by `;`, the name ends at whitespace. */
export const hasDirective = (csp: string, name: string): boolean => csp.split(/[;,]/).some((d) => d.trim().split(/\s+/)[0]?.toLowerCase() === name);

/** A browser reads `nosniff` from the first item of the list, so a header sent twice still counts. */
const isNosniff = (value: string | null): boolean => value?.split(',')[0]?.trim().toLowerCase() === 'nosniff';

interface HeaderRule {
  id: string;
  /** What the document response lacks, as the message says it. */
  lacks: string;
  /** A dev server is not asked for this one: it rarely sends the header. The run records it as left out (`DEV_SERVER_HEADER_RULES`). */
  skippedOnDevServer?: true;
  isMissing(doc: DocumentFacts, page: DocumentPage): boolean;
}

// in report order; a dev server rarely sends a CSP or HSTS, so neither is asked of one
const HEADER_RULES: readonly HeaderRule[] = [
  {
    id: 'content-security-policy',
    lacks: 'Content-Security-Policy',
    skippedOnDevServer: true,
    isMissing: (doc, page) => !page.metaCsp && !doc.csp?.trim(),
  },
  {
    id: 'frame-protection',
    lacks: 'clickjacking protection (frame-ancestors in the Content-Security-Policy, or X-Frame-Options)',
    isMissing: (doc) => !hasDirective(doc.csp ?? '', 'frame-ancestors') && !doc.names.has('x-frame-options'),
  },
  { id: 'x-content-type-options', lacks: 'X-Content-Type-Options: nosniff', isMissing: (doc) => !isNosniff(doc.contentTypeOptions) },
  {
    id: 'strict-transport-security',
    lacks: 'Strict-Transport-Security',
    skippedOnDevServer: true,
    isMissing: (doc, page) => page.isHttps && !doc.names.has('strict-transport-security'),
  },
  { id: 'referrer-policy', lacks: 'Referrer-Policy', isMissing: (doc, page) => !page.metaReferrer && !doc.names.has('referrer-policy') },
];

/** The parts of `missing-headers` that a run with `--dev-server` leaves out, by their `details.subject`: what `rulesOff` declares. */
export const DEV_SERVER_HEADER_RULES: readonly string[] = HEADER_RULES.filter((rule) => rule.skippedOnDevServer).map((rule) => rule.id);

export function auditDocumentHeaders(doc: DocumentFacts, page: DocumentPage): SecurityIssue[] {
  return HEADER_RULES.filter((rule) => !(page.devServer && rule.skippedOnDevServer) && rule.isMissing(doc, page)).map((rule) => ({
    ruleId: 'missing-headers',
    severity: 'low',
    target: rule.id,
    subject: rule.id,
    message: `missing-headers: the document response has no ${rule.lacks}`,
  }));
}

/** A cookie as set: its name, which flags it has and whether its value looks like a token. The value is not kept. */
export interface CookieFacts {
  readonly name: string;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  readonly sameSite: boolean;
  readonly deletes: boolean;
  readonly tokenLike: boolean;
}

/** A JWT or JWE, and a value that Express signed. */
const SIGNED_VALUE = /^(?:eyJ[\w-]+\.[\w-]*\.|s:[^.]{8,}\.[A-Za-z0-9+/]{27})/;
/** 32 or more characters of hex, or of base64 and base64url: the latter only with both cases and a digit, as a random one has. */
const HEX_TOKEN = /^[0-9A-Fa-f]{32,}$/;
const BASE64_TOKEN = /^[A-Za-z0-9+/_=-]{32,}$/;

/** Whether a cookie value has the shape of what a server gives out to tell one visitor from another. */
function isTokenValue(raw: string): boolean {
  let value = raw.trim().replace(/^"(.*)"$/, '$1');
  try {
    value = decodeURIComponent(value);
  } catch {
    // read as it stands
  }
  if (SIGNED_VALUE.test(value) || HEX_TOKEN.test(value)) return true;
  return BASE64_TOKEN.test(value) && /[a-z]/.test(value) && /[A-Z]/.test(value) && /\d/.test(value);
}

/** `Max-Age` wins over `Expires` (RFC 6265); a date that does not parse deletes nothing. */
function isExpired(maxAge: string | undefined, expires: string | undefined): boolean {
  if (maxAge !== undefined && /^-?\d+$/.test(maxAge)) return Number(maxAge) <= 0;
  return expires !== undefined && Date.parse(expires) <= Date.now();
}

/** A browser reads any other `SameSite` value as if none was sent. */
const SAME_SITE = new Set(['lax', 'strict', 'none']);

/** One `Set-Cookie` line, or null for a line with no name (what would be read as one is then a value). */
export function parseSetCookie(line: string): CookieFacts | null {
  const [pair = '', ...attributes] = line.split(';');
  const equals = pair.indexOf('=');
  const name = equals === -1 ? '' : pair.slice(0, equals).trim();
  if (name === '') return null;
  const flags = new Map(
    attributes.map((attribute): [string, string] => {
      const [key = '', ...rest] = attribute.split('=');
      return [key.trim().toLowerCase(), rest.join('=').trim()];
    }),
  );
  return {
    name,
    secure: flags.has('secure'),
    httpOnly: flags.has('httponly'),
    sameSite: SAME_SITE.has(flags.get('samesite')?.toLowerCase() ?? ''),
    deletes: pair.slice(equals + 1).trim() === '' || isExpired(flags.get('max-age'), flags.get('expires')),
    tokenLike: isTokenValue(pair.slice(equals + 1)),
  };
}

/** Anywhere in a name, or at its end. */
const SESSION_PART = /session|sessid|sid$|token$/i;
/** As a whole word only: `author` is no session. */
const SESSION_WORDS = new Set(['auth', 'authn', 'authz', 'authjs', 'authorization', 'authentication', 'oauth', 'token', 'jwt', 'sid', 'sso']);
const WORD_BREAK = /[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/;
/** A CSRF cookie is read by script by design. */
const CSRF_NAME = /csrf|xsrf/i;

export function isSessionCookieName(name: string): boolean {
  if (CSRF_NAME.test(name)) return false;
  return SESSION_PART.test(name) || name.split(WORD_BREAK).some((word) => SESSION_WORDS.has(word.toLowerCase()));
}

/** Words of a sign-in cookie that is no session cookie by its name: `login`, `logged_in`, `remember_me`, `.ASPXAUTH`. */
const SIGN_IN_NAME = /(?:^|[^a-z])(?:log(?:ged)?[-_]?in|sign(?:ed)?[-_]?in|remember|identity|credential)|aspxauth/i;

/** Whether a cookie has to do with being signed in, by its name or by its value. A CSRF cookie has not. */
function isSignInCookie({ name, tokenLike }: CookieFacts): boolean {
  if (CSRF_NAME.test(name)) return false;
  return tokenLike || isSessionCookieName(name) || SIGN_IN_NAME.test(name);
}

/** Set by a load balancer or a CDN in front of the app, which cannot change their flags. */
const INFRASTRUCTURE_COOKIE = /^(?:AWSALB(?:TG)?(?:CORS)?|AWSALBAPP-\d+|AWSELB(?:CORS)?|ARRAffinity(?:SameSite)?|ApplicationGatewayAffinity(?:CORS)?|GCLB|__cf_bm|_cfuvid|cf_clearance)$/;

/** Set by a bot wall or a load balancer on any visitor, so it says nothing of an account. */
const VISITOR_COOKIE = /^(?:ak_bmsc|bm_sv|bm_sz|__cflb|__cfruid|BIGipServer.*|SERVERID)$/;
/** What a visitor prefers or has agreed to, by the words of its name: it signs nobody in, whatever it holds. */
const PREFERENCE_WORDS = new Set(['theme', 'consent', 'gdpr', 'ccpa', 'lang', 'language', 'locale', 'i18n', 'currency', 'timezone', 'tz']);

/** A name that speaks of a session is no preference, whatever else it says: `lang_session`. */
const isPreference = (name: string): boolean => {
  const words = name.split(WORD_BREAK).map((word) => word.toLowerCase());
  return /consent/i.test(name) || (!words.some((word) => /^sess(?:ions?|(?:ion)?ids?)?$/.test(word)) && words.some((word) => PREFERENCE_WORDS.has(word)));
};

/**
 * Whether a cookie the site sets makes its headers worth having: a sign-in cookie, a CSRF cookie (the site takes
 * writes) or one named for a session. A preference, a consent and a visitor cookie do not, and neither does `HttpOnly` by
 * itself: a CDN and a counter set it too.
 */
export function protectsHeaders(cookie: CookieFacts): boolean {
  const { name } = cookie;
  if (cookie.deletes || INFRASTRUCTURE_COOKIE.test(name) || VISITOR_COOKIE.test(name) || isPreference(name)) return false;
  return CSRF_NAME.test(name) || name.split(WORD_BREAK).includes('sess') || isSignInCookie(cookie);
}

const COOKIE_FLAGS = ['Secure', 'HttpOnly', 'SameSite'] as const;
type CookieFlag = (typeof COOKIE_FLAGS)[number];

/** The flags this cookie is asked for and lacks: `Secure` on https for a sign-in cookie, the other two for a session-like name. */
function lackedFlags(cookie: CookieFacts, isHttps: boolean): CookieFlag[] {
  const session = isSessionCookieName(cookie.name);
  const lacks: Record<CookieFlag, boolean> = {
    Secure: isHttps && !cookie.secure && isSignInCookie(cookie),
    HttpOnly: session && !cookie.httpOnly,
    SameSite: session && !cookie.sameSite,
  };
  return COOKIE_FLAGS.filter((flag) => lacks[flag]);
}

const listed = (words: readonly string[]): string => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);

/** One finding per cookie name, with every flag it lacks on any line that sets it. */
export function auditCookies(cookies: readonly CookieFacts[], isHttps: boolean): SecurityIssue[] {
  const byName = new Map<string, Set<CookieFlag>>();
  for (const cookie of cookies) {
    if (cookie.deletes || INFRASTRUCTURE_COOKIE.test(cookie.name)) continue;
    const name = capText(cookie.name, MAX_SHOWN_NAME_CHARS);
    const lacked = byName.get(name) ?? new Set<CookieFlag>();
    for (const flag of lackedFlags(cookie, isHttps)) lacked.add(flag);
    byName.set(name, lacked);
  }
  return [...byName].flatMap(([name, lacked]) => {
    if (lacked.size === 0) return [];
    const missing = COOKIE_FLAGS.filter((flag) => lacked.has(flag));
    const message = `cookie-flags: the cookie "${name}" is set without ${listed(missing)}`;
    return [{ ruleId: 'cookie-flags', severity: 'medium', target: name, subject: name, message, extra: { missing } } satisfies SecurityIssue];
  });
}

/** The origin of the page: its host differs between environments, so a row does not name it. */
export const SAME_ORIGIN = 'same-origin';

export interface CorsFacts {
  /** `SAME_ORIGIN`, or the host of an API origin. */
  readonly subject: string;
  readonly path: string;
  readonly allowOrigin: string | null;
  readonly allowCredentials: string | null;
}

/** Null when the response has no `Access-Control-Allow-Origin`. */
export function corsFacts(headers: readonly HeaderEntry[], subject: string, path: string): CorsFacts | null {
  const allowOrigin = headerValue(headers, 'access-control-allow-origin');
  if (allowOrigin === null) return null;
  // the host of an API origin is the response's own, so it is cut like every other host an issue shows
  const shown = subject === SAME_ORIGIN ? subject : capText(subject, MAX_SHOWN_HOST_CHARS);
  return { subject: shown, path, allowOrigin, allowCredentials: headerValue(headers, 'access-control-allow-credentials') };
}

/** Which paths of one origin answer so: the one path, or their count and the first. */
function corsWhere(subject: string, paths: readonly string[]): string {
  const host = subject === SAME_ORIGIN ? '' : subject;
  if (paths.length === 1) return `${host}${paths[0]} answers`;
  return `${paths.length} paths of ${host || 'this origin'}, for example ${paths[0]}, answer`;
}

/**
 * A reflected origin is not told apart from an allow-listed one by a passive reader, so only `*` is reported (D285).
 * One finding per origin: it is one server setting.
 */
export function auditCors(responses: readonly CorsFacts[]): SecurityIssue[] {
  const open = responses.filter((r) => r.allowOrigin?.trim() === '*' && r.allowCredentials?.trim().toLowerCase() === 'true');
  const byOrigin = new Map<string, Set<string>>();
  for (const { subject, path } of open) byOrigin.set(subject, (byOrigin.get(subject) ?? new Set()).add(path));
  return [...byOrigin].map(([subject, paths]) => ({
    ruleId: 'open-cors',
    severity: 'medium',
    target: subject,
    subject,
    message: `open-cors: ${corsWhere(subject, [...paths].sort())} Access-Control-Allow-Origin: * together with Access-Control-Allow-Credentials: true`,
  }));
}

// one digit, a dot, one digit: the same answer as a whole dotted number, read once
const VERSION = /\d\.\d/;

// `Server` and `X-AspNet-Version` disclose only with a version number; `X-Powered-By` always does
const DISCLOSING = [
  { name: 'server', shown: 'a Server header with a version number', needsVersion: true },
  { name: 'x-aspnet-version', shown: 'an X-AspNet-Version header with a version number', needsVersion: true },
  { name: 'x-powered-by', shown: 'an X-Powered-By header', needsVersion: false },
] as const;

/** The lower-case names of the headers of one response that disclose the server. */
export function disclosedHeaders(headers: readonly HeaderEntry[]): string[] {
  return DISCLOSING.filter(({ name, needsVersion }) => {
    const value = headerValue(headers, name);
    return value !== null && (!needsVersion || VERSION.test(value));
  }).map((d) => d.name);
}

export function auditDisclosure(names: ReadonlySet<string>): SecurityIssue[] {
  return DISCLOSING.filter((d) => names.has(d.name)).map(({ name, shown }) => ({
    ruleId: 'server-disclosure',
    severity: 'info',
    target: name,
    subject: name,
    message: `server-disclosure: responses carry ${shown}`,
  }));
}
