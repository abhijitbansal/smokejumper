import { resolve } from 'node:path';
import type { Command } from 'commander';
import { applyEnvHeaders, loadConfig, loadSpecs, resolveConfig, type ResolvedConfig, type Spec } from '@smokejumper/spec';
import type { Io } from '../io';
import { redactTyped } from '../text';
import { runNameFrom } from './run-name';
import { executeAndReport, guarded, type ExecuteArgs, type GlobalOptions } from './shared';

export interface CrawlOptions extends GlobalOptions {
  maxPages?: string;
  viewports?: string;
  devServer?: boolean;
  /** run Lighthouse on each route after the checks (also `lighthouse.enabled` in the config) */
  lighthouse?: boolean;
  json?: boolean;
  project?: boolean;
  /** file the run under `<runsDir>/<name>/` (also SMOKEJUMPER_RUN_ID) */
  runId?: string;
}

function usageError(io: Io, message: string): number {
  io.err(`error: ${message}\n`);
  return 2;
}

export function parseViewports(raw: string): number[] | null {
  const parts = raw.split(',').map((p) => p.trim());
  const nums = parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
  if (nums.length === 0 || nums.some((n) => !Number.isInteger(n) || n < 200 || n > 4000)) return null;
  return nums;
}

/** Validates the flags, reads the config and specs, and returns what to execute, or an exit code. */
export async function prepareCrawl(url: string, options: CrawlOptions, io: Io): Promise<ExecuteArgs | number> {
  const named = runNameFrom(options, io.env);
  if ('error' in named) return usageError(io, named.error);
  let start: URL;
  try {
    start = new URL(url);
    if (start.protocol !== 'http:' && start.protocol !== 'https:') throw new Error('protocol');
  } catch {
    return usageError(io, `"${redactTyped(url)}" is not an http(s) URL`);
  }
  let viewportsFlag: number[] | undefined;
  if (options.viewports !== undefined) {
    const parsed = parseViewports(options.viewports);
    if (!parsed) return usageError(io, `--viewports must be comma-separated integers from 200 to 4000 (got "${options.viewports}")`);
    viewportsFlag = parsed;
  }
  let maxPagesFlag: number | undefined;
  if (options.maxPages !== undefined) {
    if (!/^\d+$/.test(options.maxPages) || Number(options.maxPages) < 1 || Number(options.maxPages) > 1000) {
      return usageError(io, `--max-pages must be a whole number from 1 to 1000, the same limit as crawl.maxPages in the config (got "${options.maxPages}")`);
    }
    maxPagesFlag = Number(options.maxPages);
  }

  const cwd = resolve(io.cwd, options.cwd ?? '.');
  const found = await loadConfig(cwd, options.config);
  // a crawl of a site that is not the project's own must never sign in with, or be judged by, the project's state (D152)
  const foreign = found !== null && new URL(found.baseURL).origin !== start.origin && options.project !== true;
  const notice = `crawl: ${start.origin} is not this project's baseURL; running anonymously`;
  if (foreign) io.err(`${notice}\n`);
  // The project's http options (D154) are for its own origin: an anonymous crawl takes none of them. Headers given
  // for this run in SMOKEJUMPER_HEADERS are the owner's word for the URL being crawled and always apply.
  const config: ResolvedConfig = applyEnvHeaders(
    found
      ? { ...found, baseURL: start.origin, ...(foreign ? { auth: {}, http: {}, apiOrigins: [] } : {}) }
      : resolveConfig({ baseURL: start.origin }, cwd, null),
    io.env,
  );

  let specs: Spec[] = [];
  if (found && !foreign) {
    const loaded = await loadSpecs(resolve(config.root, config.specsDir), config.root);
    for (const err of loaded.errors) io.err(`warning: ignoring spec: ${err.message}\n`);
    specs = loaded.specs;
  }

  return {
    io,
    opts: options,
    config,
    mode: 'crawl',
    ...(named.name !== undefined ? { runName: named.name } : {}),
    baseURL: start.origin,
    reachableURL: url,
    specs,
    targets: [],
    ...(foreign && found ? { anonymous: true, projectOrigin: new URL(found.baseURL).origin, notices: [notice] } : {}),
    crawl: {
      startURL: url,
      maxPages: maxPagesFlag ?? config.crawl.maxPages,
      excludes: config.crawl.exclude,
      viewports: viewportsFlag ?? config.viewports,
    },
  };
}

export async function runCrawl(url: string, options: CrawlOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const prepared = await prepareCrawl(url, options, io);
    return typeof prepared === 'number' ? prepared : executeAndReport(prepared);
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('crawl')
    .description('crawl a site (same origin) and run the code checks; no specs needed')
    .argument('<url>', 'start URL')
    .option('--max-pages <n>', 'stop after this many pages (default 50)')
    .option('--viewports <w,w>', 'viewport widths, comma-separated (default 375,768,1440)')
    .option('--dev-server', 'the target is a dev server: duplicate requests do not gate, the perf audits that measure the build are skipped, and the security check does not ask for a CSP or HSTS')
    .option('--lighthouse', 'run Lighthouse on each route after the checks; needs the lighthouse package; never gates')
    .option('--json', 'print report.json on stdout')
    .option('--project', "use the project's specs, auth and baseline even when the URL is not the config baseURL")
    .option('--run-id <name>', 'file this run under <runsDir>/<name>/, a named group of runs (also SMOKEJUMPER_RUN_ID)')
    .action(async (url: string, _opts: CrawlOptions, cmd: Command) => {
      setCode(await runCrawl(url, cmd.optsWithGlobals<CrawlOptions>(), io));
    });
}
