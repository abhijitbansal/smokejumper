import { applyEnvHeaders, type ResolvedConfig } from '@smokejumper/spec';
import { MIN_SECRET_LENGTH } from './events';

const HEADERS_ENV = 'SMOKEJUMPER_HEADERS';

/**
 * The names and values of the lines of a `SMOKEJUMPER_HEADERS` that `applyEnvHeaders` could not read: for each line that is not empty,
 * the trimmed text before its first `:` (the name, empty when there is no colon) and the trimmed text after it, or the whole trimmed
 * line when it has none. A secret that is badly written is still a secret.
 */
function looseHeaders(raw: string): Array<[string, string]> {
  return raw.split(/\r?\n/).map((line) => {
    const colon = line.indexOf(':');
    return colon === -1 ? ['', line.trim()] : [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
  });
}

/** The text of `value` percent-encoded as a URL component, or null when it cannot be (a lone surrogate) or does not change. */
function encodedForm(value: string): string | null {
  try {
    const encoded = encodeURIComponent(value);
    return encoded === value ? null : encoded;
  } catch {
    return null;
  }
}

/**
 * The scheme words of an `Authorization` style value: the first word of `Bearer x` is one and the part after it is the secret. A first
 * word that is no scheme (`preview staging-main`) makes its second word an ordinary word, which a branch or a path may hold.
 */
const AUTH_SCHEMES = new Set(['bearer', 'basic', 'token', 'digest', 'apikey', 'api-key', 'negotiate', 'ntlm', 'oauth', 'jwt', 'hawk', 'mac', 'hoba', 'bot']);

/** The scheme word and the part after it, when the first word of `value` is a known scheme. */
function afterScheme(value: string): { scheme: string; rest: string } | null {
  const match = /^(\S+)\s+(\S.*)$/s.exec(value.trim());
  if (match === null || !AUTH_SCHEMES.has((match[1] as string).toLowerCase())) return null;
  return { scheme: (match[1] as string).toLowerCase(), rest: match[2] as string };
}

/** The word that GitHub names as the password beside a token that is sent as the user name. */
const FILLER_PASSWORD = 'x-oauth-basic';

/**
 * The secret in the text of a `Basic` credential (base64 of `user:password`, in the standard or the URL-safe alphabet), or an empty
 * list when it is no such text: the password. The user name beside a real password is an ordinary word, which a host, a branch or a
 * path may hold (R4). With no password, one too short to be a secret or a filler, the user name is the key (`curl -u KEY:`).
 */
function basicSecret(encoded: string): string[] {
  const standard = encoded.replaceAll('-', '+').replaceAll('_', '/');
  const text = Buffer.from(standard, 'base64').toString('utf8');
  // text that is not UTF-8, or not base64 at all, does not survive the way back
  if (Buffer.from(text, 'utf8').toString('base64').replace(/=+$/, '') !== standard.replace(/=+$/, '')) return [];
  const colon = text.indexOf(':');
  if (colon === -1) return [];
  const [user, password] = [text.slice(0, colon), text.slice(colon + 1)];
  const isReal = password.length >= MIN_SECRET_LENGTH && password !== FILLER_PASSWORD;
  return (isReal ? [password] : [user, password]).filter((part) => part !== '');
}

const AUTHORIZATION_HEADERS = new Set(['authorization', 'proxy-authorization']);
/** `key=value` and `key="value"`, as the parameters of `Token token=x` and `Digest username="x", nonce="y"` are written. */
const PARAMETER = /[\w.-]+=(?:"([^"]*)"|([^\s,"=][^\s,"]*))/g;

/**
 * The forms of the value of an `Authorization` or `Proxy-Authorization` header: of two words the first is always a scheme (whatever
 * it is: `SSWS`, `GenieKey`), so the part after it is a secret; and the value of each parameter in it is one, alone.
 */
function authorizationForms(value: string): string[] {
  const match = /^(\S+)\s+(\S.*)$/s.exec(value.trim());
  if (match === null) return [];
  const rest = match[2] as string;
  const parameters = [...rest.matchAll(PARAMETER)].map((m) => m[1] ?? m[2] ?? '');
  return [rest, ...parameters.filter((parameter) => parameter !== '')];
}

/** The values of the cookies of a `Cookie` header value (`a=1; b="2"`), without the quotes that may hold them. */
function cookieValues(value: string): string[] {
  const out: string[] = [];
  for (const cookie of value.split(';')) {
    const equals = cookie.indexOf('=');
    if (equals === -1) continue;
    const text = cookie.slice(equals + 1).trim().replace(/^"(.*)"$/s, '$1');
    if (text !== '') out.push(text);
  }
  return out;
}

/**
 * Each value of `values` and the other ways it shows up in a text: after a scheme word (`Bearer`, `Basic`, `token`: the part after it,
 * which a branch name, a flag or a file name may hold alone, and for `Basic` the password inside it, or the key sent as its user name) and the
 * `encodeURIComponent` form of each (a password in an address). The consumers drop what is shorter than `MIN_SECRET_LENGTH`, so a
 * scheme word and a short token stay as they are.
 */
export function secretForms(values: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const value of values) {
    const scheme = afterScheme(value);
    const derived = scheme === null ? [] : [scheme.rest, ...(scheme.scheme === 'basic' ? basicSecret(scheme.rest) : [])];
    for (const form of [value, ...derived]) {
      forms.add(form);
      const encoded = encodedForm(form);
      if (encoded !== null) forms.add(encoded);
    }
  }
  return [...forms];
}

/**
 * The values of headers (name and value), and for a `Cookie` header the value of each of its cookies as well: a session cookie
 * is the secret, and a branch name or a file name may hold it alone. For an `Authorization` or `Proxy-Authorization` header, the part
 * after its scheme word and the value of each parameter in it (`authorizationForms`).
 */
export function headerSecrets(headers: Iterable<readonly [string, string]>): string[] {
  const out: string[] = [];
  for (const [name, value] of headers) {
    out.push(value);
    const lower = name.toLowerCase();
    if (lower === 'cookie') out.push(...cookieValues(value));
    if (AUTHORIZATION_HEADERS.has(lower)) out.push(...authorizationForms(value));
  }
  return out;
}

/**
 * Every value that no log line may hold: the values of `config.http.headers` and of the headers the environment adds (a config
 * value they replace is still a secret), the values of each cookie of a `Cookie` header, the password of `http.credentials`, and the
 * value of the environment variable that names the model key. Empty values are left out. It never throws: a malformed
 * `SMOKEJUMPER_HEADERS` is a `ConfigError` for the commands that read it, and no other command may get a new exit code from the log.
 */
export function knownSecrets(config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): string[] {
  const values: Array<string | undefined> = [...headerSecrets(Object.entries(config.http.headers ?? {})), config.http.credentials?.password];
  const key = env[config.model.apiKeyEnv];
  values.push(key);
  const raw = env[HEADERS_ENV];
  if (raw !== undefined && raw.trim() !== '') {
    try {
      values.push(...headerSecrets(Object.entries(applyEnvHeaders(config, env).http.headers ?? {})));
    } catch {
      values.push(...headerSecrets(looseHeaders(raw)));
    }
  }
  return [...new Set(values.filter((v): v is string => typeof v === 'string' && v !== ''))];
}
