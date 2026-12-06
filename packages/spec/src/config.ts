import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { ConfigError } from './errors';

export const FRAMEWORKS = ['nextjs-app', 'nextjs-pages', 'remix', 'react-router', 'generic', 'astro', 'vite'] as const;
export type Framework = (typeof FRAMEWORKS)[number];
/** The frameworks with an impact adapter of their own; the others run the generic one, with a warning (D31, D147). */
const HAS_ADAPTER: readonly Framework[] = ['nextjs-app', 'generic', 'astro', 'vite'];

/** Paths that mean "the app sent me to sign in" when a page lands on one (D141). */
export const DEFAULT_LOGIN_PATHS: readonly string[] = ['/login', '/signin', '/sign-in', '/auth'];

export interface ModelPricing {
  inputPerMTok: number;
  outputPerMTok: number;
}
export interface SmokejumperConfig {
  baseURL: string;
  framework?: Framework;
  specsDir?: string;
  viewports?: number[];
  auth?: Record<string, { storageState: string; setup?: string }>;
  loginPaths?: string[];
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
  crawl?: { maxPages?: number; sameOrigin?: true; exclude?: string[] };
  baseline?: { file?: string };
  impact?: { ignore?: string[]; global?: string[] };
  runsDir?: string;
  concurrency?: number;
}
export interface ResolvedConfig {
  baseURL: string;
  framework: Framework;
  specsDir: string;
  viewports: number[];
  auth: Record<string, { storageState: string; setup?: string }>;
  loginPaths: string[];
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
  crawl: { maxPages: number; sameOrigin: true; exclude: string[] };
  baseline: { file: string };
  impact: { ignore: string[]; global: string[] };
  runsDir: string;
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

const TOP_KEYS = [
  'baseURL',
  'framework',
  'specsDir',
  'viewports',
  'auth',
  'loginPaths',
  'model',
  'cache',
  'budget',
  'crawl',
  'baseline',
  'impact',
  'runsDir',
  'concurrency',
] as const;
const NESTED_KEYS: Record<string, readonly string[]> = {
  model: ['baseURL', 'name', 'planner', 'apiKeyEnv', 'judge', 'pricing'],
  cache: ['dir'],
  budget: ['maxUsdPerRun', 'maxMinutes'],
  crawl: ['maxPages', 'sameOrigin', 'exclude'],
  baseline: ['file'],
  impact: ['ignore', 'global'],
};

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

const pricing = z.object({ inputPerMTok: z.number().min(0), outputPerMTok: z.number().min(0) }).strict();
const ConfigSchema = z.object({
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
  viewports: z.array(z.number().int().min(200).max(4000)).min(1).default([375, 768, 1440]),
  auth: z.record(z.string(), z.object({ storageState: z.string().min(1), setup: z.string().min(1).optional() }).strict()).default({}),
  loginPaths: z.array(z.string().min(1)).default([...DEFAULT_LOGIN_PATHS]),
  model: z
    .object({
      baseURL: z
        .string()
        .refine(isSecureModelURL, 'must be an absolute https: URL, or http: on localhost, 127.x.x.x or [::1] (the model API key is sent to it)')
        .default('https://api.anthropic.com/v1'),
      name: z.string().min(1).default('claude-haiku-4-5'),
      planner: z.string().min(1).default('claude-sonnet-4-5'),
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
    })
    .prefault({}),
  baseline: z.object({ file: z.string().min(1).default('smokejumper/baseline.json') }).prefault({}),
  impact: z
    .object({ ignore: z.array(z.string()).default([]), global: z.array(z.string()).default([]) })
    .prefault({}),
  runsDir: z.string().min(1).default('.smokejumper/runs'),
  concurrency: z.number().int().min(1).max(16).optional(),
});

export function resolveConfig(input: unknown, root: string, file: string | null): ResolvedConfig {
  const where = file ?? 'config';
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ConfigError(`${where}: the config must be an object; accepted keys: ${TOP_KEYS.join(', ')}`);
  }
  const data = input as Record<string, unknown>;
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
  const pricingEntries = (data.model as { pricing?: unknown } | undefined)?.pricing;
  if (typeof pricingEntries === 'object' && pricingEntries !== null) {
    for (const [model, entry] of Object.entries(pricingEntries)) {
      if (typeof entry !== 'object' || entry === null) continue;
      for (const key of Object.keys(entry)) {
        if (key !== 'inputPerMTok' && key !== 'outputPerMTok') {
          throw new ConfigError(`${where}: unknown config key "model.pricing.${model}.${key}"; accepted keys: inputPerMTok, outputPerMTok`);
        }
      }
    }
  }
  const result = ConfigSchema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    const path = issue.path.map(String).join('.');
    let cursor: unknown = data;
    for (const seg of issue.path) {
      cursor = typeof cursor === 'object' && cursor !== null ? (cursor as Record<string, unknown>)[String(seg)] : undefined;
    }
    if (cursor === undefined) throw new ConfigError(`${where}: missing required config key "${path}"`);
    const got = typeof cursor === 'string' ? ` (got "${cursor}")` : '';
    throw new ConfigError(`${where}: invalid config key "${path}": ${issue.message}${got}`);
  }
  const warnings: string[] = [];
  const v = result.data;
  if (!HAS_ADAPTER.includes(v.framework)) {
    warnings.push(
      `framework "${v.framework}" has no dedicated adapter in v0.1; the generic adapter is used (coarser, still correct)`,
    );
  }
  return { ...v, concurrency: v.concurrency ?? defaultConcurrency(availableParallelism()), root, file, warnings } as ResolvedConfig;
}

const CONFIG_NAMES = ['smokejumper.config.ts', 'smokejumper.config.mts', 'smokejumper.config.mjs', 'smokejumper.config.js'];

export async function loadConfig(cwd: string, explicitFile?: string): Promise<ResolvedConfig | null> {
  let file: string | undefined;
  if (explicitFile !== undefined) {
    file = resolve(cwd, explicitFile);
    if (!existsSync(file)) throw new ConfigError(`config file not found: ${file}`);
  } else {
    file = CONFIG_NAMES.map((n) => join(cwd, n)).find((f) => existsSync(f));
    if (file === undefined) return null;
  }
  let mod: { default?: unknown };
  try {
    mod = (await import(pathToFileURL(file).href)) as { default?: unknown };
  } catch (e) {
    throw new ConfigError(`could not load ${file}: ${(e as Error).message}`);
  }
  if (mod.default === undefined) {
    throw new ConfigError(`${file} must export the config as its default export (export default defineConfig({...}))`);
  }
  return resolveConfig(mod.default, dirname(file), file);
}
