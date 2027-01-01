import { applyEnvHeaders, type ResolvedConfig } from '@smokejumper/spec';
import { baseURLSecrets } from './base-url-secrets';
import { MIN_SECRET_LENGTH } from './events';
import { writtenForms } from './written-forms';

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
 * which a branch name, a flag or a file name may hold alone, and for `Basic` the password inside it, or the key sent as its user name), and
 * the forms a browser and a page make of each (`writtenForms`). The consumers drop what is shorter than `MIN_SECRET_LENGTH`, so a
 * scheme word and a short token stay as they are; a value under that length gets no written form, but the one an address holds.
 */
export function secretForms(values: readonly string[]): string[] {
  const forms = new Set<string>();
  for (const value of values) {
    const scheme = afterScheme(value);
    const derived = scheme === null ? [] : [scheme.rest, ...(scheme.scheme === 'basic' ? basicSecret(scheme.rest) : [])];
    for (const form of [value, ...derived]) {
      forms.add(form);
      if (form.length >= MIN_SECRET_LENGTH) for (const written of writtenForms(form)) forms.add(written);
      else forms.add(shortAddressForm(form));
    }
  }
  return [...forms];
}

/** The `encodeURIComponent` form of a short value, which may be long enough to replace; the value itself when it has none. */
function shortAddressForm(value: string): string {
  try {
    return encodeURIComponent(value);
  } catch {
    return value;
  }
}

/** What a `Basic` credential of `http.credentials` holds on the wire: the pair is a secret whatever the length of the password. */
function basicPair(credentials: ResolvedConfig['http']['credentials']): string[] {
  if (credentials === undefined) return [];
  return [Buffer.from(`${credentials.username}:${credentials.password}`, 'utf8').toString('base64')];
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

/** Headers whose value is a secret by name, whatever else the name holds. The id of a Cloudflare Access token has no such word. */
const SECRET_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'cf-access-client-id']);
/**
 * The words of a header name that say its value is a secret. These count only as a whole word, so `x-author` and `x-monkey`
 * say nothing.
 */
const SECRET_NAME_WORDS = new Set([
  ...['token', 'secret', 'key', 'auth', 'session', 'password', 'signature', 'api', 'bypass', 'authorization'],
  ...['authentication', 'authenticate', 'oauth', 'jwt', 'credential', 'passwd', 'assertion'],
  // whole words only, so `x-pinned`, `x-passenger`, `x-licensed-by`, `x-signal`, `x-design` and `x-compass` say nothing
  ...['csrf', 'xsrf', 'otp', 'pin', 'pass', 'pwd', 'sig', 'hmac', 'nonce', 'bearer', 'creds', 'sid', 'ticket', 'sso', 'vault', 'license'],
]);
/** Two words that together name a secret: a code alone (`x-country-code`) does not. */
const ACCESS_CODE = /access[-_.]?code/i;
/** These count also at the start or the end of a longer word: `apitoken`, `csrftoken`, `sessionid`, `secretkey`. */
const SECRET_STEMS = ['token', 'secret', 'apikey', 'accesskey', 'authkey', 'password', 'session'];
/** A tokenizer (of a model or a parser) is no token. */
const TOKENIZER = /^tokeni[sz]/;
const NO_LETTER = /[^A-Za-z]+/;
/** The same, and where camel case starts a word: `xApiKey`, `clientJWTValue`. */
const CAMEL_BREAK = /[^A-Za-z]+|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/;
/**
 * Headers whose value is an ordinary word of the page or of a request, never a secret, whatever their name holds. An
 * `x-forwarded-` header is ordinary by having no secret word: `x-forwarded-access-token` has one.
 */
const ORDINARY_HEADER = /^(?:origin|host|referer|referrer|user-agent|content-type|cache-control|accept(?:-.*)?)$/;
/** A value that is plainly a version (`2`, `v1.4.0`, `2024-01-01`, with `-beta` and the like): short runs of digits, so a long key is not one. */
const VERSION_VALUE = /^(?:v?\d{1,4}(?:\.\d{1,4}){0,3}|\d{4}-\d{2}-\d{2})(?:-(?:alpha|beta|preview|rc)(?:\.?\d{1,3})?)?$/i;

const isSecretWord = (word: string): boolean =>
  SECRET_NAME_WORDS.has(word) || (!TOKENIZER.test(word) && SECRET_STEMS.some((stem) => word.startsWith(stem) || word.endsWith(stem)));

/**
 * The words of the header `name`, as it was written, that say its value is a secret. The name is split at every character that
 * is no letter, with and without the breaks of camel case (`APIkey` reads only one way, `xApiKey` the other), and a final `s`
 * says nothing (`tokens`; `bypass` is also read whole).
 */
function secretWords(name: string): string[] {
  const words = [...name.split(NO_LETTER), ...name.split(CAMEL_BREAK)].map((word) => word.toLowerCase());
  return words.flatMap((word) => [word, word.replace(/s$/, '')].find(isSecretWord) ?? []);
}

/**
 * Whether the value of the header `name` is a secret by what its name says (`authorization`, `cookie`, or a name with a secret
 * word, `secretWords`). An empty name (a line of `SMOKEJUMPER_HEADERS` that has no colon) is a value that is badly written,
 * and a secret all the same.
 */
export function isSecretHeader(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (lower === '') return true;
  if (SECRET_HEADERS.has(lower)) return true;
  return !ORDINARY_HEADER.test(lower) && (ACCESS_CODE.test(lower) || secretWords(name.trim()).length > 0);
}

/** Words of a header name that say its value names a setting of the sign-in (`x-auth-provider`), not the sign-in itself. */
const SETTING_WORDS = new Set(['mode', 'env', 'environment', 'provider', 'audience']);
/** The secret words that a setting may be about. A name that holds another one (`x-provider-secret`, `x-env-token`) names the secret itself. */
const SETTING_SUBJECTS = new Set(['auth', 'authentication', 'session', 'api', 'oauth', 'sso']);

const namesASetting = (name: string): boolean =>
  [...name.split(NO_LETTER), ...name.split(CAMEL_BREAK)].some((word) => SETTING_WORDS.has(word.toLowerCase())) && secretWords(name).every((word) => SETTING_SUBJECTS.has(word));

/**
 * A value that looks made by chance: 32 characters or more with no space, or a run of 12 letters and digits or more that
 * holds both (a key, a hash, the last part of an id). `production`, `keycloak` and `staging-eu-west-2` are neither.
 */
function looksRandom(value: string): boolean {
  if (/^\S{32,}$/.test(value)) return true;
  return (value.match(/[A-Za-z0-9]{12,}/g) ?? []).some((run) => /[A-Za-z]/.test(run) && /\d/.test(run));
}

/** An `http` or `https` origin with nothing after it: a server's address, with no user info, path, query or fragment. */
function isBareOrigin(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, href, origin } = new URL(value);
  return (protocol === 'http:' || protocol === 'https:') && href === `${origin}/`;
}

/**
 * Whether a value of the header `name`, which its name says is a secret, plainly is none: the address of the app itself or any
 * other bare origin; a value of a name that says a setting (`namesASetting`), unless it looks random; or a
 * version, when the only secret word of the name is `api`. A date can be a session value or a password, so never otherwise.
 */
function plainlyNoSecret(baseURL: string): (name: string, value: string) => boolean {
  const { host, hostname, origin } = new URL(baseURL);
  const own = new Set([host, hostname, origin, `${origin}/`, baseURL]);
  return (name, value) => {
    const plain = value.trim();
    if (own.has(plain) || isBareOrigin(plain)) return true;
    if (namesASetting(name) && !looksRandom(plain)) return true;
    const words = secretWords(name);
    return words.length > 0 && words.every((word) => word === 'api') && VERSION_VALUE.test(plain);
  };
}

/** The values of the variables that the sign-in scripts read (`auth.<name>.env`): a page of the account may show them. */
function signInSecrets(config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): Array<string | undefined> {
  const values = Object.values(config.auth).flatMap((entry) => (entry.env ?? []).map((name) => env[name] ?? ''));
  // a secret may be saved with a space or a line break around it, which the app cuts off
  const spellings = values.flatMap((value) => [value, value.trim()]);
  // an app that keeps an email in lower case shows it so, and its menu may show it in capitals
  return [...new Set(spellings.flatMap((value) => (value.includes('@') ? [value, value.toLowerCase(), value.toUpperCase()] : [value])))];
}

/** The secrets the addresses of the config hold: of the app and of the model, which a key can be written into the same way. */
const addressSecrets = (config: ResolvedConfig): string[] => [...baseURLSecrets(config.baseURL), ...baseURLSecrets(config.model.baseURL)];

/**
 * The values that a run replaces in the request logs and the page text it saves (D416 8): the values of the headers whose name says
 * they are secrets (`isSecretHeader`) with the forms of `headerSecrets`, the password of `http.credentials` and the model key. Not
 * the value of `origin`, `x-forwarded-host`, `accept` or any header whose name does not say so: those are ordinary words of an address,
 * a header or a page, and replacing them would empty the log. The values of `auth.<name>.env` are in it as well. It never throws.
 */
export function credentialSecrets(config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): string[] {
  const isPlain = plainlyNoSecret(config.baseURL);
  const secretOnly = (headers: Iterable<readonly [string, string]>): string[] =>
    [...headers].filter(([name]) => isSecretHeader(name)).flatMap(([name, value]) => headerSecrets([[name, value]]).filter((form) => !isPlain(name, form)));
  const own = [config.http.credentials?.password, ...basicPair(config.http.credentials), ...addressSecrets(config), env[config.model.apiKeyEnv], ...signInSecrets(config, env)];
  const values: Array<string | undefined> = [...secretOnly(Object.entries(config.http.headers ?? {})), ...own];
  const raw = env[HEADERS_ENV];
  if (raw !== undefined && raw.trim() !== '') {
    try {
      values.push(...secretOnly(Object.entries(applyEnvHeaders(config, env).http.headers ?? {})));
    } catch {
      values.push(...secretOnly(looseHeaders(raw)));
    }
  }
  return [...new Set(values.filter((v): v is string => typeof v === 'string' && v !== ''))];
}

/**
 * Every value that no log line may hold: the values of `config.http.headers` and of the headers the environment adds (a config
 * value they replace is still a secret), the values of each cookie of a `Cookie` header, the password of `http.credentials`, and the
 * values of the environment variables that name the model key and the sign-ins (`auth.<name>.env`). Empty values are left out. It never throws: a malformed
 * `SMOKEJUMPER_HEADERS` is a `ConfigError` for the commands that read it, and no other command may get a new exit code from the log.
 */
export function knownSecrets(config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): string[] {
  const values: Array<string | undefined> = [...headerSecrets(Object.entries(config.http.headers ?? {})), config.http.credentials?.password, ...basicPair(config.http.credentials), ...addressSecrets(config)];
  const key = env[config.model.apiKeyEnv];
  values.push(key, ...signInSecrets(config, env));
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
