import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { APP_VERSION_PATTERN, APP_VERSION_RULE } from './app-version';
import { schemaError } from './config-issues';
import { findConfig, type ConfigSeams } from './config-search';
import { readConfigYaml, settingId, type ConfigEnv } from './config-yaml';
import { ConfigError } from './errors';
import { ignoreSchema, type IgnoreRule } from './ignore';
import { isExcludeGlob } from './patterns';
import { DEFAULT_PERF, PERF_THRESHOLD_KEYS, type PerfThresholds } from './perf';
import { DEFAULT_VIEWPORTS, screensOf, viewportsSchema, type Screen, type ViewportEntry } from './screens';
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

export interface SmokejumperConfig {
  baseURL: string;
  framework?: Framework;
  specsDir?: string;
  /** The screens every page is checked at: a name (`SCREEN_NAMES`), a width in pixels, or a screen of your own with a height or a ratio (D411). One screen for a width. */
  viewports?: ViewportEntry[];
  /** Path globs that no command visits or checks, such as `/admin/**` (D412). `crawl.exclude` adds to it. */
  exclude?: string[];
  /** Findings to list as ignored, with a reason: they never fail a run (D413). `smokejumper ignore` writes single findings to `smokejumper/ignore.json`. */
  ignore?: IgnoreRule[];
  auth?: Record<string, { storageState: string; setup?: string }>;
  loginPaths?: string[];
  http?: HttpOptions;
  /** Origins of an API on another host: a fetch or XHR to one that fails is a finding, as on the page's own origin. */
  apiOrigins?: string[];
  /** The version of the app under test, as the owner names it; `SMOKEJUMPER_APP_VERSION` wins over it (D347). Matches `APP_VERSION_PATTERN`. */
  app?: { version?: string };
  model?: {
    baseURL?: string;
    name?: string;
    planner?: string;
    apiKeyEnv?: string;
    judge?: 'off' | 'advisory';
    pricing?: Record<string, ModelPricing>;
  };
  cache?: { dir?: string };
  budget?: { maxUsdPerRun?: number; maxMinutes?: number };
  /** `auth`: a key of `auth`; every crawled page is requested with that saved sign-in (a spec's own `auth` wins). */
  crawl?: { maxPages?: number; sameOrigin?: true; exclude?: string[]; auth?: string };
  baseline?: { file?: string };
  impact?: { ignore?: string[]; global?: string[] };
  /** What each page pass saves besides the viewport screenshot. */
  capture?: { fullPage?: boolean };
  /**
   * Switches for a check. `security`: the check as a whole and each of its rules, all on by default. `a11y.gate`
   * (default false; D408): whether a critical or serious accessibility violation fails a run.
   */
  checks?: { a11y?: { gate?: boolean }; security?: SecurityCheckConfig };
  /**
   * Thresholds of the `perf` check's audits; each is a number above 0 (`unusedJsPercent` at most 100). `gateBudgets`
   * (default false) makes a budget finding of an approved spec gate; timing budgets are noisy, so it is opt-in.
   * `slowFailMs` must be greater than `slowWarnMs`. `longRequests` (at most 50) are pathname globs, each starting with
   * `/`, of requests that are meant to be long (polling, event streams): `slow-request` does not report them.
   */
  perf?: Partial<PerfThresholds> & { gateBudgets?: boolean; longRequests?: string[] };
  /**
   * Opt-in Lighthouse on each route, after the checks (`--lighthouse` also turns it on). It needs the `lighthouse`
   * package, uses one form factor (default `mobile`) and never gates.
   */
  lighthouse?: { enabled?: boolean; formFactor?: 'mobile' | 'desktop' };
  /**
   * The run log (`~/.smokejumper/logs`, shared by every project of the user): `keep` is how many of its files stay after a
   * command ends, a whole number from 0 to 10000 (default 200). `0` stops this command writing a log and removes none.
   */
  logs?: { keep?: number };
  runsDir?: string;
  /**
   * Whether a run id and the name of the shareable copy of its report carry your user name (default `true`; D409).
   * `false` leaves it out, also of the name of the run log's file. The setting is named for the computer's name, which 0.3 put there.
   */
  runIdHost?: boolean;
  concurrency?: number;
}
export interface ResolvedConfig {
  baseURL: string;
  framework: Framework;
  specsDir: string;
  /** as the config writes them; `screens` is what they mean */
  viewports: ViewportEntry[];
  /** the screens of `viewports`, in its order: one for a width */
  screens: Screen[];
  exclude: string[];
  ignore: IgnoreRule[];
  auth: Record<string, { storageState: string; setup?: string }>;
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
  crawl: { maxPages: number; sameOrigin: true; exclude: string[]; auth?: string };
  baseline: { file: string };
  impact: { ignore: string[]; global: string[] };
  capture: { fullPage: boolean };
  checks: { security: { enabled: boolean; rules: SecurityRuleSwitches }; a11y: { gate: boolean } };
  perf: PerfThresholds & { gateBudgets: boolean; longRequests: string[] };
  lighthouse: { enabled: boolean; formFactor: 'mobile' | 'desktop' };
  logs: { keep: number };
  runsDir: string;
  runIdHost: boolean;
  concurrency: number;
  root: string;
  file: string | null;
  warnings: string[];
}

export function defaultConcurrency(cpus: number): number {
  return Math.min(8, Math.max(2, Math.floor(cpus)));
}

export function defineConfig(config: SmokejumperConfig): SmokejumperConfig {
  return config;
}

/** The top-level keys a config accepts, in file order. */
export const TOP_KEYS = [
  'baseURL',
  'framework',
  'specsDir',
  'viewports',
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
  'logs',
  'runsDir',
  'runIdHost',
  'concurrency',
] as const;
/** The most `logs.keep` takes, and the default of `logs.keep`. */
const MAX_LOG_KEEP = 10_000;
export const DEFAULT_LOG_KEEP = 200;
/** The most entries `perf.longRequests` takes. */
const MAX_LONG_REQUESTS = 50;
/** The keys of each section that has them, in file order: the second level. The third level is `SECURITY_KEYS`, `SECURITY_RULES`, `CREDENTIALS_KEYS` and `PRICING_KEYS`. */
export const NESTED_KEYS: Record<string, readonly string[]> = {
  http: ['headers', 'credentials', 'ignoreHTTPSErrors'],
  app: ['version'],
  model: ['baseURL', 'name', 'planner', 'apiKeyEnv', 'judge', 'pricing'],
  cache: ['dir'],
  budget: ['maxUsdPerRun', 'maxMinutes'],
  crawl: ['maxPages', 'sameOrigin', 'exclude', 'auth'],
  baseline: ['file'],
  impact: ['ignore', 'global'],
  capture: ['fullPage'],
  checks: ['security', 'a11y'],
  perf: [...PERF_THRESHOLD_KEYS, 'gateBudgets', 'longRequests'],
  lighthouse: ['enabled', 'formFactor'],
  logs: ['keep'],
};

/** The keys of `checks.security`; its `rules` hold one key for each of `SECURITY_RULES`. */
export const SECURITY_KEYS = ['enabled', 'rules'] as const;
/** The keys of `checks.a11y`. A spec file has its own `checks.a11y`, with `ignore`, in its frontmatter. */
export const A11Y_KEYS = ['gate'] as const;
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
  const { security, a11y } = (checks ?? {}) as { security?: unknown; a11y?: unknown };
  const levels: Array<[string, unknown, readonly string[]]> = [
    ['checks.a11y', a11y, A11Y_KEYS],
    ['checks.security', security, SECURITY_KEYS],
    ['checks.security.rules', (security as { rules?: unknown } | undefined)?.rules, SECURITY_RULES],
  ];
  for (const [path, value, accepted] of levels) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue;
    for (const key of Object.keys(value)) {
      if (!accepted.includes(key)) {
        const hint = SPEC_FILE_KEY_HINTS[`${path}.${key}`] ?? '';
        throw new ConfigError(`${where}: unknown config key "${path}.${key}"; accepted keys: ${accepted.join(', ')}${hint}`);
      }
    }
  }
}

const securityRulesSchema = z.object(
  Object.fromEntries(SECURITY_RULES.map((rule) => [rule, z.boolean().default(true)])) as Record<SecurityRuleId, z.ZodDefault<z.ZodBoolean>>,
);
const checksSchema = z
  .object({
    a11y: z.object({ gate: z.boolean().default(false) }).prefault({}),
    security: z.object({ enabled: z.boolean().default(true), rules: securityRulesSchema.prefault({}) }).prefault({}),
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
          // the documented `process.env.X ?? ''` pattern would otherwise send an empty bypass header and gate every page on 401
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
          ctx.addIssue({ code: 'custom', message: `"${first}" and "${name}" are the same header name (names are compared ignoring letter case)` });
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
  specsDir: z.string().min(1).default('smokejumper/specs'),
  viewports: viewportsSchema.default([...DEFAULT_VIEWPORTS]),
  exclude: z.array(z.string().refine(isExcludeGlob, 'must be a path glob that starts with / or *')).default([]),
  ignore: ignoreSchema.default([]),
  auth: z.record(z.string(), z.object({ storageState: z.string().min(1), setup: z.string().min(1).optional() }).strict()).default({}),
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
  cache: z.object({ dir: z.string().min(1).default('.smokejumper/cache') }).prefault({}),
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
      auth: z.string().min(1).optional(),
    })
    .prefault({}),
  baseline: z.object({ file: z.string().min(1).default('smokejumper/baseline.json') }).prefault({}),
  impact: z
    .object({ ignore: z.array(z.string()).default([]), global: z.array(z.string()).default([]) })
    .prefault({}),
  capture: z.object({ fullPage: z.boolean().default(true) }).prefault({}),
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
  logs: z.object({ keep: z.number().int().min(0).max(MAX_LOG_KEEP).default(DEFAULT_LOG_KEEP) }).prefault({}),
  runsDir: z.string().min(1).default('.smokejumper/runs'),
  runIdHost: z.boolean().default(true),
  concurrency: z.number().int().min(1).max(16).optional(),
});

/** Rejects an unknown key at the top level or in a nested section, naming the keys accepted there. */
function rejectUnknownKeys(data: Record<string, unknown>, where: string): void {
  for (const key of Object.keys(data)) {
    if (!(TOP_KEYS as readonly string[]).includes(key)) {
      throw new ConfigError(`${where}: unknown config key "${key}"; accepted keys: ${TOP_KEYS.join(', ')}`);
    }
  }
  for (const [section, accepted] of Object.entries(NESTED_KEYS)) {
    const value = data[section];
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const key of Object.keys(value)) {
        if (!accepted.includes(key)) {
          throw new ConfigError(
            `${where}: unknown config key "${section}.${key}"; accepted keys: ${accepted.join(', ')}`,
          );
        }
      }
    }
  }
  rejectUnknownCheckKeys(data.checks, where);
  const pricingEntries = (data.model as { pricing?: unknown } | undefined)?.pricing;
  if (typeof pricingEntries === 'object' && pricingEntries !== null) {
    for (const [model, entry] of Object.entries(pricingEntries)) {
      if (typeof entry !== 'object' || entry === null) continue;
      for (const key of Object.keys(entry)) {
        if (!(PRICING_KEYS as readonly string[]).includes(key)) {
          throw new ConfigError(`${where}: unknown config key "model.pricing.${model}.${key}"; accepted keys: ${PRICING_KEYS.join(', ')}`);
        }
      }
    }
  }
  const credentials = (data.http as { credentials?: unknown } | undefined)?.credentials;
  if (typeof credentials === 'object' && credentials !== null && !Array.isArray(credentials)) {
    for (const key of Object.keys(credentials)) {
      if (!(CREDENTIALS_KEYS as readonly string[]).includes(key)) {
        throw new ConfigError(`${where}: unknown config key "http.credentials.${key}"; accepted keys: ${CREDENTIALS_KEYS.join(', ')}`);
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
  const crawlAuth = v.crawl.auth;
  if (crawlAuth !== undefined && !Object.hasOwn(v.auth, crawlAuth)) {
    const names = Object.keys(v.auth);
    const accepted = names.length > 0 ? `accepted: ${names.join(', ')}` : 'no auth is configured';
    const unknown = fromEnv.has(settingId(['crawl', 'auth'])) ? 'the value from ${...} names no auth' : `unknown auth "${crawlAuth}"`;
    throw new ConfigError(`${where}: invalid config key "crawl.auth": ${unknown}; ${accepted}`);
  }
  if (!FRAMEWORKS_WITH_ADAPTER.includes(v.framework)) {
    warnings.push(
      `framework "${v.framework}" has no dedicated adapter in v0.1; the generic adapter is used (coarser, still correct)`,
    );
  }
}

/** `fromEnv`: the settings of a YAML config whose text holds a value of `${...}` (`readConfigYaml`), which no message prints. */
export function resolveConfig(input: unknown, root: string, file: string | null, fromEnv: ReadonlySet<string> = new Set()): ResolvedConfig {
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
  return { ...result.data, screens: screensOf(result.data.viewports), concurrency: result.data.concurrency ?? defaultConcurrency(availableParallelism()), root, file, warnings } as ResolvedConfig;
}

/** A load error that names the package `smokejumper` itself, as Node words it for an import (`Cannot find package 'smokejumper' imported from ...`). */
const MISSING_SELF = /Cannot find (?:package|module) 'smokejumper'/;

/**
 * What to do when a config could not load because it imports the package `smokejumper` and none is installed where the file is
 * (`npx smokejumper` runs with nothing installed, and a 0.3 config imports `defineConfig`), or null for any other error. A type-only
 * import is erased when Node loads the file, so it needs no install.
 */
export function missingPackageHint(message: string): string | null {
  if (!MISSING_SELF.test(message)) return null;
  return "install smokejumper in this project (npm install --save-dev smokejumper), or change the import to a type-only one (import type { SmokejumperConfig }), which needs no install";
}

/** The explicit `--config` file against `cwd`. It never walks: a file that is not there is an error. */
export function explicitConfigFile(cwd: string, explicitFile: string): string {
  const file = resolve(cwd, explicitFile);
  if (!existsSync(file)) throw new ConfigError(`config file not found: ${file}`);
  return file;
}

const YAML_CONFIG = /\.ya?ml$/i;

/** Reads a YAML config, which runs nothing, on every call. */
async function loadYamlConfig(file: string, env: ConfigEnv): Promise<ResolvedConfig> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    throw new ConfigError(`could not load ${file}: ${(e as NodeJS.ErrnoException).code ?? 'it cannot be read'}`);
  }
  const { data, fromEnv } = readConfigYaml(text, env, file, TOP_KEYS);
  return resolveConfig(data, dirname(file), file, fromEnv);
}

/**
 * Loads `file` and resolves it: a `.yaml` or `.yml` file is read, with `${NAME}` taken from `env`; a code config is imported, which
 * runs it, and its default export is resolved. Throws a `ConfigError` that names the file.
 */
export async function loadConfigFile(file: string, env: ConfigEnv = process.env): Promise<ResolvedConfig> {
  if (YAML_CONFIG.test(file)) return loadYamlConfig(file, env);
  let mod: { default?: unknown };
  try {
    mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
  } catch (e) {
    const message = (e as Error).message;
    const hint = missingPackageHint(message);
    throw new ConfigError(`could not load ${file}: ${message}${hint === null ? '' : `. ${hint}`}`);
  }
  if (mod.default === undefined) {
    throw new ConfigError(`${file} must export the config as its default export (export default defineConfig({...}))`);
  }
  return resolveConfig(mod.default, dirname(file), file);
}

/**
 * The config of a command run in `cwd`: the file `explicitFile` names (never searched for), else the one `findConfig` finds in `cwd`
 * or above it; null when there is none. A caller that wants to say which file runs before it runs calls `findConfig` itself and then
 * `loadConfigFile`.
 */
export async function loadConfig(cwd: string, explicitFile?: string, seams?: ConfigSeams): Promise<ResolvedConfig | null> {
  if (explicitFile !== undefined) return loadConfigFile(explicitConfigFile(cwd, explicitFile), seams?.env);
  const { file } = await findConfig(cwd, seams);
  return file === null ? null : loadConfigFile(file, seams?.env);
}
