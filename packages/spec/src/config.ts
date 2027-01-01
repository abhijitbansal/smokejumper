import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { APP_VERSION_PATTERN, APP_VERSION_RULE } from './app-version';
import { readConfigFile } from './config-file';
import { PATH_HOLDS_CONTROL, schemaError } from './config-issues';
import { findConfig, isConfigEntry, type ConfigSeams } from './config-search';
import { CONTROL_CHARACTER, readConfigYaml, settingId, type ConfigEnv } from './config-yaml';
import { ConfigError, LeftoverConfigError } from './errors';
import { ignoreSchema, type IgnoreRule } from './ignore';
import { isExcludeGlob } from './patterns';
import { shownName, shownPath, withReasons } from './shown-name';
import { DEFAULT_PERF, PERF_THRESHOLD_KEYS, type PerfThresholds } from './perf';
import { DEFAULT_VIEWPORTS, screensOf, viewportsSchema, type Screen, type ViewportEntry } from './screens';
import { InstructionsSchema, instructionTexts } from './review-instructions';
import { colorSchemesSchema, type ColorScheme } from './color-schemes';
import { SECURITY_RULES, type SecurityRuleId, type SecurityRuleSwitches } from './security';

export const FRAMEWORKS = ['nextjs-app', 'nextjs-pages', 'remix', 'react-router', 'generic', 'astro', 'vite'] as const;
export type Framework = (typeof FRAMEWORKS)[number];
/**
 * The frameworks with an impact adapter of their own; the others run the generic one, with a warning (D31, D147).
 * Exported so `packages/impact` can test that its adapter choice agrees with this list (D227).
 */
export const FRAMEWORKS_WITH_ADAPTER: readonly Framework[] = ['nextjs-app', 'generic', 'astro', 'vite'];

/**
 * Paths that mean "the app sent me to sign in" when a page lands on one (D141, widened by D175): a sign-in page at
 * any depth (`/en/login`, `/accounts/login`, `/api/auth/signin`, `/users/sign_in`) and everything under `/auth`.
 * Matched case-insensitively.
 */
export const DEFAULT_LOGIN_PATHS: readonly string[] = [
  '**/login',
  '**/log-in',
  '**/signin',
  '**/sign-in',
  '**/sign_in',
  '/auth',
  '/auth/**',
  '/api/auth/signin/**',
];

/** The values of `action` that make a plain GET do something; `?action=view` or `?action=history` is an ordinary page. */
const ACTING_VALUES = ['delete', 'remove', 'add', 'empty', 'clear', 'logout', 'signout', 'cancel', 'unsubscribe', 'buy'];

/**
 * Query parameters that make a plain GET do something (`crawl.excludeQuery`, D438): a link with one is neither visited
 * nor requested by the link check. An entry is a name, whatever its value, or `name=value`. A list in the config replaces
 * this one.
 */
export const DEFAULT_EXCLUDE_QUERY: readonly string[] = ['add-to-cart', 'addtocart', 'add_to_cart', 'remove_item', 'delete', ...ACTING_VALUES.map((value) => `action=${value}`)];

/** A parameter name in lower case and without its `[...]` suffixes: `action[]` is `action`. */
const bareName = (name: string): string => name.toLowerCase().replace(/(?:\[[^[\]]*\])+$/, '');

/** Whether `url` carries what `entries` lists: a parameter by its whole name, or a name with one value, in any case. */
export function hasListedQuery(url: URL, entries: readonly string[]): boolean {
  if (entries.length === 0 || url.search === '') return false;
  const listed = new Set(
    entries.map((entry) => {
      const [name = '', ...value] = entry.split('=');
      return value.length === 0 ? bareName(name) : `${bareName(name)}=${value.join('=').toLowerCase()}`;
    }),
  );
  return [...url.searchParams].some(([name, value]) => listed.has(bareName(name)) || listed.has(`${bareName(name)}=${value.toLowerCase()}`));
}

export interface ModelPricing {
  inputPerMTok: number;
  outputPerMTok: number;
}
/**
 * Access to a protected preview (D154). Headers go only to the origin of the page being tested, credentials are
 * offered only to that origin, and none of it is written to a report, a request log or a log file.
 */
export interface HttpOptions {
  /** Sent with every request to the page's own origin, such as `x-vercel-protection-bypass`. */
  headers?: Record<string, string>;
  /** HTTP basic auth, offered to the page's own origin when it answers 401. */
  credentials?: { username: string; password: string };
  ignoreHTTPSErrors?: boolean;
}

/** `enabled: false` removes the `security` check from the run; a rule switched off only drops that rule's findings. */
export interface SecurityCheckConfig {
  enabled?: boolean;
  rules?: Partial<Record<SecurityRuleId, boolean>>;
}

export interface ResolvedConfig {
  baseURL: string;
  framework: Framework;
  specsDir: string;
  /** Set when `specsDir` holds a value of `${...}`: it is not printed where a secret would be public. */
  isSpecsDirFromEnv?: boolean;
  /** as the config writes them; `screens` is what they mean */
  viewports: ViewportEntry[];
  /** the colour schemes every page is checked in; a spec may write its own (D572) */
  colorSchemes: ColorScheme[];
  /** the screens of `viewports`, in its order: one for a width */
  screens: Screen[];
  exclude: string[];
  ignore: IgnoreRule[];
  /** `env`: the names of the environment variables that the `setup` script reads; their values are masked. */
  auth: Record<string, { storageState: string; setup?: string; env?: string[] }>;
  loginPaths: string[];
  http: HttpOptions;
  apiOrigins: string[];
  app: { version?: string };
  model: {
    baseURL: string;
    name: string;
    planner: string;
    apiKeyEnv: string;
    judge: 'off' | 'advisory';
    pricing: Record<string, ModelPricing>;
  };
  cache: { dir: string };
  budget: { maxUsdPerRun: number; maxMinutes: number };
  crawl: { maxPages: number; sameOrigin: true; exclude: string[]; excludeQuery: string[]; robots: 'auto' | 'respect' | 'ignore'; auth?: string };
  baseline: { file: string };
  impact: { ignore: string[]; global: string[] };
  capture: { fullPage: boolean; hide: string[] };
  /** One switch for every check, and the settings of `a11y` and `security`. */
  checks: Record<ConfigCheckId, { enabled: boolean }> & { security: { rules: SecurityRuleSwitches }; a11y: { gate: boolean } };
  perf: PerfThresholds & { gateBudgets: boolean; longRequests: string[] };
  lighthouse: { enabled: boolean; formFactor: 'mobile' | 'desktop' };
  /** The user's own wishes for the AI review and the judge, one line each (D595). */
  review: { instructions: string[] };
  logs: { keep: number };
  runsDir: string;
  runIdHost: boolean;
  concurrency: number;
  /** What a CI job does. `run --ci` reads `checks`, `scope` and `ai` (D610); `smokejumper ci` reads all of it (D676). */
  ci: {
    test: CiTest;
    gate: boolean;
    checks: 'all' | ConfigCheckId[];
    scope: CiScope;
    ai: CiAi;
    app: { start?: string; serve?: string; url?: string; waitSeconds: number };
  };
  root: string;
  file: string | null;
  warnings: string[];
}

export function defaultConcurrency(cpus: number): number {
  return Math.min(8, Math.max(2, Math.floor(cpus)));
}

/** The top-level keys a config accepts, in file order. */
export const TOP_KEYS = [
  'baseURL',
  'framework',
  'specsDir',
  'viewports',
  'colorSchemes',
  'exclude',
  'ignore',
  'auth',
  'loginPaths',
  'http',
  'apiOrigins',
  'app',
  'model',
  'cache',
  'budget',
  'crawl',
  'baseline',
  'impact',
  'capture',
  'checks',
  'perf',
  'lighthouse',
  'review',
  'logs',
  'runsDir',
  'runIdHost',
  'concurrency',
  'ci',
] as const;
/** The values of `ci.test`: the specs when one is approved, else a crawl; or what the word says. */
export const CI_TESTS = ['auto', 'specs', 'crawl', 'both'] as const;
export type CiTest = (typeof CI_TESTS)[number];
/** The values of `ci.scope`: the pages the diff touches, or every page. */
export const CI_SCOPES = ['changed', 'all'] as const;
export type CiScope = (typeof CI_SCOPES)[number];
/** The values of `ci.ai`: whether a CI run calls the model. */
export const CI_AI = ['off', 'on'] as const;
export type CiAi = (typeof CI_AI)[number];
/** The most `logs.keep` takes, and the default of `logs.keep`. */
const MAX_LOG_KEEP = 10_000;
export const DEFAULT_LOG_KEEP = 200;
/** The most entries `perf.longRequests` takes. */
const MAX_LONG_REQUESTS = 50;
/** Every check, by the key it has under `checks`: `checks.<id>.enabled` switches it off. In file and error order. */
export const CONFIG_CHECK_IDS = ['overflow', 'duplicate-requests', 'console', 'failed-requests', 'a11y', 'broken-links', 'vitals', 'perf', 'security', 'layout', 'content', 'page-basics', 'outside-links', 'keyboard'] as const;
export type ConfigCheckId = (typeof CONFIG_CHECK_IDS)[number];
/** The keys of a check that has nothing but its switch. */
const SWITCH_KEYS = ['enabled'] as const;
/** The keys of each section that has them, in file order: the second level. The third level is `SECURITY_KEYS`, `SECURITY_RULES`, `CREDENTIALS_KEYS` and `PRICING_KEYS`. */
export const NESTED_KEYS: Record<string, readonly string[]> = {
  http: ['headers', 'credentials', 'ignoreHTTPSErrors'],
  app: ['version'],
  model: ['baseURL', 'name', 'planner', 'apiKeyEnv', 'judge', 'pricing'],
  cache: ['dir'],
  budget: ['maxUsdPerRun', 'maxMinutes'],
  crawl: ['maxPages', 'sameOrigin', 'exclude', 'excludeQuery', 'robots', 'auth'],
  baseline: ['file'],
  impact: ['ignore', 'global'],
  capture: ['fullPage', 'hide'],
  checks: CONFIG_CHECK_IDS,
  perf: [...PERF_THRESHOLD_KEYS, 'gateBudgets', 'longRequests'],
  lighthouse: ['enabled', 'formFactor'],
  review: ['instructions'],
  logs: ['keep'],
  ci: ['test', 'gate', 'checks', 'scope', 'ai', 'app'],
};

/** The keys of `ci.app`. */
export const CI_APP_KEYS = ['start', 'serve', 'url', 'waitSeconds'] as const;

/** The keys of `checks.security`; its `rules` hold one key for each of `SECURITY_RULES`. */
export const SECURITY_KEYS = ['enabled', 'rules'] as const;
/** The keys of `checks.a11y`. A spec file has its own `checks.a11y`, with `ignore`, in its frontmatter. */
export const A11Y_KEYS = ['enabled', 'gate'] as const;
/** The keys of `checks.<id>`. */
export const checkKeys = (id: ConfigCheckId): readonly string[] => (id === 'security' ? SECURITY_KEYS : id === 'a11y' ? A11Y_KEYS : SWITCH_KEYS);
/** The keys of `http.credentials`. */
export const CREDENTIALS_KEYS = ['username', 'password'] as const;
/** The keys of one `model.pricing` entry, whose own name is the model's. */
export const PRICING_KEYS = ['inputPerMTok', 'outputPerMTok'] as const;

/** A key that a spec file takes and the config does not: what to say beside the accepted keys. */
const SPEC_FILE_KEY_HINTS: Record<string, string> = {
  'checks.a11y.ignore': ' (an ignore list is checks.a11y.ignore in the frontmatter of a spec file, not in this config)',
};

/** The keys under each section of `checks`: `NESTED_KEYS` validates one level only, this is the second and the third. */
function rejectUnknownCheckKeys(checks: unknown, where: string): void {
  const sections = (checks ?? {}) as Partial<Record<ConfigCheckId, unknown>>;
  const levels: Array<[string, unknown, readonly string[]]> = [
    ...CONFIG_CHECK_IDS.map((id): [string, unknown, readonly string[]] => [`checks.${id}`, sections[id], checkKeys(id)]),
    ['checks.security.rules', (sections.security as { rules?: unknown } | undefined)?.rules, SECURITY_RULES],
  ];
  for (const [path, value, accepted] of levels) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    for (const key of Object.keys(value)) {
      if (!accepted.includes(key)) {
        const hint = SPEC_FILE_KEY_HINTS[`${path}.${key}`] ?? '';
        throw new ConfigError(`${where}: unknown config key "${path}.${shownName(key)}"; accepted keys: ${accepted.join(', ')}${hint}`);
      }
    }
  }
}

const securityRulesSchema = z.object(
  Object.fromEntries(SECURITY_RULES.map((rule) => [rule, z.boolean().default(true)])) as Record<SecurityRuleId, z.ZodDefault<z.ZodBoolean>>,
);
const enabled = z.boolean().default(true);
/** A check whose only setting is its switch. */
const switchSchema = z.object({ enabled }).prefault({});
const checksSchema = z
  .object({
    overflow: switchSchema,
    'duplicate-requests': switchSchema,
    console: switchSchema,
    'failed-requests': switchSchema,
    a11y: z.object({ enabled, gate: z.boolean().default(false) }).prefault({}),
    'broken-links': switchSchema,
    vitals: switchSchema,
    perf: switchSchema,
    security: z.object({ enabled, rules: securityRulesSchema.prefault({}) }).prefault({}),
    layout: switchSchema,
    content: switchSchema,
    'page-basics': switchSchema,
    // no default: unset, the run decides from the address of the app (D601)
    'outside-links': z.object({ enabled: z.boolean().optional() }).prefault({}),
    keyboard: switchSchema,
  })
  .prefault({});

const CI_CHECKS_PROBLEM = `must be all, or a list of one or more check ids: ${CONFIG_CHECK_IDS.join(', ')}`;
/** A setting that names a file or a folder: a control character in it would reach the file system, or a terminal. */
const pathText = z
  .string()
  .min(1)
  .refine((v) => !CONTROL_CHARACTER.test(v), PATH_HOLDS_CONTROL);

/** The longest `ci.app.waitSeconds`: a job that waits an hour for its app has a fault, not a slow start. */
export const MAX_WAIT_SECONDS = 3600;
export const DEFAULT_WAIT_SECONDS = 300;
const WAIT_PROBLEM = `must be a whole number from 1 to ${MAX_WAIT_SECONDS}`;

/** A folder of the project, written as a relative path that never leaves it. A drive letter or a backslash is the path of one machine. */
export const isInnerFolder = (value: string): boolean => !/^[/~]|\\|^[a-z]:/i.test(value) && !value.split('/').includes('..');

function isAppAddress(value: string): boolean {
  try {
    const { protocol, username, password } = new URL(value);
    return (protocol === 'http:' || protocol === 'https:') && username === '' && password === '';
  } catch {
    return false;
  }
}

const ciAppSchema = z
  .object({
    start: z.string().refine((v) => v.trim() !== '', 'must be a command').optional(),
    serve: pathText.refine(isInnerFolder, 'must be a folder inside the project, as a relative path').optional(),
    url: z.string().refine(isAppAddress, 'must be an absolute http(s) URL without a user name or password').optional(),
    waitSeconds: z.number({ error: WAIT_PROBLEM }).int(WAIT_PROBLEM).min(1, WAIT_PROBLEM).max(MAX_WAIT_SECONDS, WAIT_PROBLEM).default(DEFAULT_WAIT_SECONDS),
  })
  .prefault({});

const ciSchema = z
  .object({
    test: z.enum(CI_TESTS, { error: `must be one of ${CI_TESTS.join(', ')}` }).default('auto'),
    gate: z.boolean().default(true),
    checks: z.union([z.literal('all'), z.array(z.enum(CONFIG_CHECK_IDS)).min(1, CI_CHECKS_PROBLEM)], { error: CI_CHECKS_PROBLEM }).default('all'),
    scope: z.enum(CI_SCOPES, { error: `must be one of ${CI_SCOPES.join(', ')}` }).default('changed'),
    ai: z.enum(CI_AI, { error: `must be one of ${CI_AI.join(', ')}` }).default('off'),
    app: ciAppSchema,
  })
  .prefault({});

const LOOPBACK_HOST = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;

/** The model API key goes to this URL: https:, or http: only on a loopback host (a local model server). */
function isSecureModelURL(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK_HOST.test(u.hostname));
  } catch {
    return false;
  }
}

/** What a header line or entry must be; the text of the env rule and of the empty-value issue in the config (Mcore3 M3). */
const HEADER_SHAPE = '"Name: value" with a valid header name and a value';

/** An RFC 9110 header field name (a token). */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HEADER_VALUE_FORBIDDEN = /[\r\n\0]/;

/** The variable the Action's `headers` input arrives in: one `Name: value` per line, merged over `http.headers`. */
export const HEADERS_ENV = 'SMOKEJUMPER_HEADERS';

/** `true` when `value` is exactly an origin: http(s), a host, an optional port, no path, query or user info. */
export function isOrigin(value: string): boolean {
  try {
    const u = new URL(value);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      u.username === '' &&
      u.password === '' &&
      u.pathname === '/' &&
      u.search === '' &&
      u.hash === ''
    );
  } catch {
    return false;
  }
}

/**
 * Why `name` cannot be set through `http.headers`, or undefined when it can. The browser owns these four: Playwright
 * drops `Cookie` silently and the others are ignored or break the request, so the setting would look applied and not
 * be (F28). The text names the header, never a value.
 */
function reservedHeaderReason(name: string): string | undefined {
  const lower = name.toLowerCase();
  if (lower === 'cookie') return `${name} cannot be set here, the browser manages it (use auth.storageState)`;
  if (lower === 'host' || lower === 'content-length' || lower === 'connection') return `${name} cannot be set here, the browser sets it`;
  return undefined;
}

/**
 * Parses `Name: value` lines (blank lines and CRLF endings allowed). A bad line is named by its number only: the
 * text is a secret, so it never reaches an error message.
 */
export function parseHeaderLines(text: string, source: string = HEADERS_ENV): Record<string, string> {
  const headers: Record<string, string> = {};
  const lineOf = new Map<string, number>(); // lower-case name to the first line that used it
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim() === '') return;
    const colon = line.indexOf(':');
    const name = colon === -1 ? '' : line.slice(0, colon).trim();
    const value = colon === -1 ? '' : line.slice(colon + 1).trim();
    if (!HEADER_NAME.test(name) || value === '' || HEADER_VALUE_FORBIDDEN.test(value)) {
      throw new ConfigError(`${source} line ${index + 1} must be ${HEADER_SHAPE}`);
    }
    const reserved = reservedHeaderReason(name);
    if (reserved !== undefined) throw new ConfigError(`${source} line ${index + 1}: ${reserved}`);
    const first = lineOf.get(name.toLowerCase());
    if (first !== undefined) {
      throw new ConfigError(`${source} line ${index + 1} repeats the header name of line ${first} (names are compared ignoring letter case)`);
    }
    lineOf.set(name.toLowerCase(), index + 1);
    headers[name] = value;
  });
  return headers;
}

/** The config with the headers of `SMOKEJUMPER_HEADERS` added over `http.headers` (a header of the same name, in any letter case, is replaced). */
export function applyEnvHeaders(config: ResolvedConfig, env: Readonly<Record<string, string | undefined>>): ResolvedConfig {
  const raw = env[HEADERS_ENV];
  if (raw === undefined || raw.trim() === '') return config;
  const fromEnv = parseHeaderLines(raw, HEADERS_ENV);
  const replaced = new Set(Object.keys(fromEnv).map((n) => n.toLowerCase()));
  const kept = Object.fromEntries(Object.entries(config.http.headers ?? {}).filter(([n]) => !replaced.has(n.toLowerCase())));
  return { ...config, http: { ...config.http, headers: { ...kept, ...fromEnv } } };
}

const pricing = z.object({ inputPerMTok: z.number().min(0), outputPerMTok: z.number().min(0) }).strict();
const httpSchema = z.object({
  headers: z
    .record(
      z.string().regex(HEADER_NAME, 'must be a valid HTTP header name'),
      z.string().refine((v) => !HEADER_VALUE_FORBIDDEN.test(v), 'must not contain a line break'),
    )
    .superRefine((headers, ctx) => {
      // The issue names the header, never its value (a secret). The same rules as the env text, `parseHeaderLines`.
      const seen = new Map<string, string>(); // lower-case name to the first spelling
      for (const [name, value] of Object.entries(headers)) {
        if (value.trim() === '') {
          // `${X:-}` with X unset would otherwise send an empty bypass header and gate every page on 401
          ctx.addIssue({ code: 'custom', path: [name], message: `must be ${HEADER_SHAPE} (set the variable, or remove the header)` });
          continue;
        }
        const reserved = reservedHeaderReason(name);
        if (reserved !== undefined) {
          ctx.addIssue({ code: 'custom', path: [name], message: reserved });
          continue;
        }
        const first = seen.get(name.toLowerCase());
        if (first !== undefined) {
          ctx.addIssue({ code: 'custom', message: `"${shownName(first)}" and "${shownName(name)}" are the same header name (names are compared ignoring letter case)` });
          continue;
        }
        seen.set(name.toLowerCase(), name);
      }
    })
    .optional(),
  credentials: z
    .object({
      username: z.string().min(1).refine((v) => !v.includes(':') && !HEADER_VALUE_FORBIDDEN.test(v), "must not contain ':' or a line break"),
      password: z.string(),
    })
    .strict()
    .optional(),
  ignoreHTTPSErrors: z.boolean().optional(),
});
/** Whether each bracket and quote of a selector is closed. */
function isClosed(text: string): boolean {
  const bare = text.replace(/"[^"]*"|'[^']*'/g, '');
  const open: string[] = [];
  for (const char of bare.replace(/[^()[\]"']/g, '')) {
    if (char === '(' || char === '[') open.push(char === '(' ? ')' : ']');
    else if (open.pop() !== char) return false;
  }
  return open.length === 0;
}

/** A selector of `capture.hide` goes into a style sheet as it is, so it holds nothing that ends its rule, starts another or escapes. */
const hiddenSelector = z
  .string()
  .max(200)
  .regex(/^[^{}<\\@\r\n\f]+$/, 'must be a CSS selector on one line, without { } < @ and backslash')
  .refine((text) => text.trim() !== '' && !text.includes('/*'), 'must be a CSS selector, without a comment')
  // an open bracket or quote would take in the rules of the selectors after it
  .refine((text) => isClosed(text), 'must be a CSS selector that closes each bracket and quote it opens');

/** A glob of the impact map. An entry with no path would match nothing, and an empty one cannot be read as a glob. */
const impactGlob = z.string().refine((glob) => /[^!\s]/.test(glob), 'must name a path (put an entry that starts with ! in quotes)');

/** The variables a sign-in script reads, by name. A value is never written here: the config is a committed file. */
const envNames = z
  .array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, such as SMOKEJUMPER_USER_PASSWORD'))
  .min(1, 'must list one or more environment variables');

/** Exported for `configJsonSchema`; load a config with `resolveConfig`, which also refuses unknown keys and checks across settings. */
export const ConfigSchema = z.object({
  baseURL: z.string().refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'must be an absolute http(s) URL'),
  framework: z.enum(FRAMEWORKS, { error: `must be one of ${FRAMEWORKS.join(', ')}` }).default('generic'),
  specsDir: pathText.default('smokejumper/specs'),
  viewports: viewportsSchema.default([...DEFAULT_VIEWPORTS]),
  colorSchemes: colorSchemesSchema.default(['light']),
  exclude: z.array(z.string().refine(isExcludeGlob, 'must be a path glob that starts with / or *')).default([]),
  ignore: ignoreSchema.default([]),
  auth: z.record(z.string(), z.object({ storageState: pathText, setup: pathText.optional(), env: envNames.optional() }).strict()).default({}),
  loginPaths: z.array(z.string().min(1)).default([...DEFAULT_LOGIN_PATHS]),
  http: httpSchema.prefault({}),
  apiOrigins: z
    .array(
      z
        .string()
        .refine(isOrigin, 'must be an origin such as https://api.example.com (http or https, a host, optional port; no path, query or user info)')
        .transform((v) => new URL(v).origin),
    )
    .default([]),
  app: z.object({ version: z.string().regex(APP_VERSION_PATTERN, `must be ${APP_VERSION_RULE}`).optional() }).prefault({}),
  model: z
    .object({
      baseURL: z
        .string()
        .refine(isSecureModelURL, 'must be an absolute https: URL, or http: on localhost, 127.x.x.x or [::1] (the model API key is sent to it)')
        .default('https://api.anthropic.com/v1'),
      name: z.string().min(1).default('claude-haiku-5-5'),
      planner: z.string().min(1).default('claude-sonnet-5-5'),
      apiKeyEnv: z.string().min(1).default('SMOKEJUMPER_API_KEY'),
      judge: z.enum(['off', 'advisory'], { error: 'must be one of off, advisory' }).default('advisory'),
      pricing: z.record(z.string(), pricing).default({}),
    })
    .prefault({}),
  cache: z.object({ dir: pathText.default('.smokejumper/cache') }).prefault({}),
  budget: z
    .object({
      maxUsdPerRun: z.number().min(0).default(0.5),
      maxMinutes: z.number().positive().default(10),
    })
    .prefault({}),
  crawl: z
    .object({
      maxPages: z.number().int().min(1).max(1000).default(50),
      sameOrigin: z.literal(true).default(true),
      exclude: z.array(z.string().min(1)).default([]),
      excludeQuery: z.array(z.string().min(1)).default([...DEFAULT_EXCLUDE_QUERY]),
      robots: z.enum(['auto', 'respect', 'ignore']).default('auto'),
      auth: z.string().min(1).optional(),
    })
    .prefault({}),
  baseline: z.object({ file: pathText.default('smokejumper/baseline.json') }).prefault({}),
  impact: z
    .object({ ignore: z.array(impactGlob).default([]), global: z.array(impactGlob).default([]) })
    .prefault({}),
  capture: z.object({ fullPage: z.boolean().default(true), hide: z.array(hiddenSelector).max(20).default([]) }).prefault({}),
  checks: checksSchema,
  perf: z
    .object({
      oversizedImageRatio: z.number().positive().default(DEFAULT_PERF.oversizedImageRatio),
      oversizedImageMinKb: z.number().positive().default(DEFAULT_PERF.oversizedImageMinKb),
      uncompressedTextMinKb: z.number().positive().default(DEFAULT_PERF.uncompressedTextMinKb),
      largeJsKb: z.number().positive().default(DEFAULT_PERF.largeJsKb),
      heavyPageKb: z.number().positive().default(DEFAULT_PERF.heavyPageKb),
      slowApiMs: z.number().positive().default(DEFAULT_PERF.slowApiMs),
      renderBlockingCssKb: z.number().positive().default(DEFAULT_PERF.renderBlockingCssKb),
      lazyImageMinKb: z.number().positive().default(DEFAULT_PERF.lazyImageMinKb),
      unusedJsPercent: z.number().positive().max(100).default(DEFAULT_PERF.unusedJsPercent),
      unusedJsMinKb: z.number().positive().default(DEFAULT_PERF.unusedJsMinKb),
      slowWarnMs: z.number().positive().default(DEFAULT_PERF.slowWarnMs),
      slowFailMs: z.number().positive().default(DEFAULT_PERF.slowFailMs),
      gateBudgets: z.boolean().default(false),
      longRequests: z.array(z.string()).max(MAX_LONG_REQUESTS).default([]),
    })
    .prefault({}),
  lighthouse: z
    .object({
      enabled: z.boolean().default(false),
      formFactor: z.enum(['mobile', 'desktop'], { error: 'must be one of mobile, desktop' }).default('mobile'),
    })
    .prefault({}),
  review: z.object({ instructions: InstructionsSchema.default([]).transform(instructionTexts) }).prefault({}),
  logs: z.object({ keep: z.number().int().min(0).max(MAX_LOG_KEEP).default(DEFAULT_LOG_KEEP) }).prefault({}),
  runsDir: pathText.default('.smokejumper/runs'),
  runIdHost: z.boolean().default(true),
  concurrency: z.number().int().min(1).max(16).optional(),
  ci: ciSchema,
});

/** Rejects an unknown key at the top level or in a nested section, naming the keys accepted there. */
function rejectUnknownKeys(data: Record<string, unknown>, where: string): void {
  for (const key of Object.keys(data)) {
    if (!(TOP_KEYS as readonly string[]).includes(key)) {
      throw new ConfigError(`${where}: unknown config key "${shownName(key)}"; accepted keys: ${TOP_KEYS.join(', ')}`);
    }
  }
  for (const [section, accepted] of Object.entries(NESTED_KEYS)) {
    const value = data[section];
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const key of Object.keys(value)) {
        if (!accepted.includes(key)) {
          throw new ConfigError(
            `${where}: unknown config key "${section}.${shownName(key)}"; accepted keys: ${accepted.join(', ')}`,
          );
        }
      }
    }
  }
  rejectUnknownCheckKeys(data.checks, where);
  const ciApp = (data.ci as { app?: unknown } | undefined)?.app;
  if (typeof ciApp === 'object' && ciApp !== null && !Array.isArray(ciApp)) {
    for (const key of Object.keys(ciApp)) {
      if (!(CI_APP_KEYS as readonly string[]).includes(key)) {
        throw new ConfigError(`${where}: unknown config key "ci.app.${shownName(key)}"; accepted keys: ${CI_APP_KEYS.join(', ')}`);
      }
    }
  }
  const pricingEntries = (data.model as { pricing?: unknown } | undefined)?.pricing;
  if (typeof pricingEntries === 'object' && pricingEntries !== null) {
    for (const [model, entry] of Object.entries(pricingEntries)) {
      if (typeof entry !== 'object' || entry === null) continue;
      for (const key of Object.keys(entry)) {
        if (!(PRICING_KEYS as readonly string[]).includes(key)) {
          throw new ConfigError(`${where}: unknown config key "${shownPath(['model', 'pricing', model, key])}"; accepted keys: ${PRICING_KEYS.join(', ')}`);
        }
      }
    }
  }
  const credentials = (data.http as { credentials?: unknown } | undefined)?.credentials;
  if (typeof credentials === 'object' && credentials !== null && !Array.isArray(credentials)) {
    for (const key of Object.keys(credentials)) {
      if (!(CREDENTIALS_KEYS as readonly string[]).includes(key)) {
        throw new ConfigError(`${where}: unknown config key "http.credentials.${shownName(key)}"; accepted keys: ${CREDENTIALS_KEYS.join(', ')}`);
      }
    }
  }
}

/** The blocks whose keys are names of the user's own. */
const NAMED_BLOCKS: ReadonlyArray<readonly [string, (data: Record<string, unknown>) => unknown]> = [
  ['auth', (data) => data.auth],
  ['http.headers', (data) => (data.http as { headers?: unknown } | undefined)?.headers],
  ['model.pricing', (data) => (data.model as { pricing?: unknown } | undefined)?.pricing],
];

/** A record of the schema drops a key named `__proto__` without a word, so it is refused here: no setting is lost unseen. */
function rejectPrototypeNames(data: Record<string, unknown>, where: string): void {
  for (const [path, blockOf] of NAMED_BLOCKS) {
    const block = blockOf(data);
    if (typeof block === 'object' && block !== null && Object.hasOwn(block, '__proto__')) {
      throw new ConfigError(`${where}: invalid config key "${path}.__proto__": __proto__ cannot be used as a name`);
    }
  }
}

/** `env` is for the script, and holds names: a value taken from `${...}` would be shown as a name when it is missing. */
function checkSignInEnv(auth: z.infer<typeof ConfigSchema>['auth'], where: string, fromEnv: ReadonlySet<string>): void {
  for (const [name, { setup, env }] of Object.entries(auth)) {
    if (env === undefined) continue;
    const key = `invalid config key "auth.${shownName(name)}.env"`;
    if (setup === undefined) {
      throw new ConfigError(`${where}: ${key}: needs setup, for only the sign-in script reads these. Delete env to use smokejumper auth from-chrome`);
    }
    if (env.some((_, i) => fromEnv.has(settingId(['auth', name, 'env', i])))) {
      throw new ConfigError(`${where}: ${key}: write the name of the variable, without \${...}`);
    }
  }
}

/** Checks that span fields (a threshold order, a glob prefix, a named auth), and warns on a framework without an adapter. */
function crossChecks(v: z.infer<typeof ConfigSchema>, where: string, warnings: string[], fromEnv: ReadonlySet<string>): void {
  if (v.perf.slowFailMs <= v.perf.slowWarnMs) {
    throw new ConfigError(`${where}: invalid config key "perf.slowFailMs": must be greater than perf.slowWarnMs (${v.perf.slowWarnMs})`);
  }
  const badLongRequest = v.perf.longRequests.findIndex((entry) => !entry.startsWith('/'));
  if (badLongRequest !== -1) {
    const isFromEnv = fromEnv.has(settingId(['perf', 'longRequests', badLongRequest]));
    const named = isFromEnv ? 'the value from ${...}' : `"${v.perf.longRequests[badLongRequest]}"`;
    throw new ConfigError(`${where}: invalid config key "perf.longRequests": ${named} must be a path glob that starts with /`);
  }
  checkSignInEnv(v.auth, where, fromEnv);
  const crawlAuth = v.crawl.auth;
  if (crawlAuth !== undefined && !Object.hasOwn(v.auth, crawlAuth)) {
    const names = Object.keys(v.auth);
    const accepted = names.length > 0 ? `accepted: ${names.map(shownName).join(', ')}` : 'no auth is configured';
    const unknown = fromEnv.has(settingId(['crawl', 'auth'])) ? 'the value from ${...} names no auth' : `unknown auth "${crawlAuth}"`;
    throw new ConfigError(`${where}: invalid config key "crawl.auth": ${unknown}; ${accepted}`);
  }
  if (v.ci.app.start !== undefined && v.ci.app.serve !== undefined) {
    throw new ConfigError(`${where}: invalid config key "ci.app": start and serve do not go together: start runs your own server, serve is one of smokejumper's`);
  }
  if (!FRAMEWORKS_WITH_ADAPTER.includes(v.framework)) {
    warnings.push(
      `framework "${v.framework}" has no dedicated adapter in v0.1; the generic adapter is used (coarser, still correct)`,
    );
  }
}

/** `fromEnv`: the settings of a YAML config whose text holds a value of `${...}` (`readConfigYaml`), which no message prints. */
export function resolveConfig(input: unknown, root: string, file: string | null, fromEnv: ReadonlySet<string> = new Set()): ResolvedConfig {
  return withReasons(() => checkedConfig(input, root, file, fromEnv));
}

function checkedConfig(input: unknown, root: string, file: string | null, fromEnv: ReadonlySet<string>): ResolvedConfig {
  const where = file ?? 'config';
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ConfigError(`${where}: the config must be an object; accepted keys: ${TOP_KEYS.join(', ')}`);
  }
  const data = input as Record<string, unknown>;
  rejectUnknownKeys(data, where);
  rejectPrototypeNames(data, where);
  const result = ConfigSchema.safeParse(data);
  if (!result.success) throw schemaError(result.error, data, where, fromEnv);
  const warnings: string[] = [];
  crossChecks(result.data, where, warnings, fromEnv);
  const marks = fromEnv.has(settingId(['specsDir'])) ? { isSpecsDirFromEnv: true } : {};
  return { ...result.data, screens: screensOf(result.data.viewports), concurrency: result.data.concurrency ?? defaultConcurrency(availableParallelism()), root, file, warnings, ...marks } as ResolvedConfig;
}

/** The explicit `--config` file against `cwd`. It never walks: a file that is not there is an error. */
export async function explicitConfigFile(cwd: string, explicitFile: string): Promise<string> {
  const file = resolve(cwd, explicitFile);
  // a link to nothing stands there, so reading it says what is wrong; a folder stands there too, and reading refuses it
  if (!existsSync(file) && !(await isConfigEntry(file))) throw new ConfigError(`config file not found: ${file}`);
  return file;
}

const YAML_CONFIG = /\.ya?ml$/i;
/** The endings of a code file, which a config of 0.3 was. Such a file is never read or run: its name alone is the error. */
const CODE_CONFIG = /\.[cm]?[jt]s$/i;

/** Reads a YAML config, which runs nothing, on every call. */
async function loadYamlConfig(file: string, env: ConfigEnv): Promise<ResolvedConfig> {
  const { data, fromEnv } = readConfigYaml(await readConfigFile(file), env, file, TOP_KEYS);
  return resolveConfig(data, dirname(file), file, fromEnv);
}

/**
 * Loads `file` and resolves it: a `.yaml` or `.yml` file is read, with `${NAME}` taken from `env`. Throws a `ConfigError` that
 * names the file, a `LeftoverConfigError` for a code file.
 */
export async function loadConfigFile(file: string, env: ConfigEnv = process.env): Promise<ResolvedConfig> {
  if (YAML_CONFIG.test(file)) return loadYamlConfig(file, env);
  if (CODE_CONFIG.test(file)) throw new LeftoverConfigError(`${file}: configs are YAML since 0.4.0; run \`smokejumper init\` and copy your settings into the new file`);
  throw new ConfigError(`${file}: a config is a YAML file: its name must end in .yaml or .yml`);
}

/**
 * The config of a command run in `cwd`: the file `explicitFile` names (never searched for), else the one `findConfig` finds in `cwd`
 * or above it; null when there is none. A caller that wants to say which file it reads calls `findConfig` itself and then
 * `loadConfigFile`.
 */
export async function loadConfig(cwd: string, explicitFile?: string, seams?: ConfigSeams): Promise<ResolvedConfig | null> {
  if (explicitFile !== undefined) return loadConfigFile(await explicitConfigFile(cwd, explicitFile), seams?.env);
  const { file } = await findConfig(cwd, seams);
  return file === null ? null : loadConfigFile(file, seams?.env);
}
