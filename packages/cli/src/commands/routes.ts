import { resolve } from 'node:path';
import type { Command } from 'commander';
import { redactText } from '@smokejumper/core';
import { listRoutes, type RouteListing } from '@smokejumper/impact';
import { applyEnvHeaders, loadSpecs, resolveSpecUrl, type ResolvedConfig } from '@smokejumper/spec';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import { errorText, specWarningText, warnLine } from '../error-text';
import { jsonText, plainLine, redactTyped } from '../text';
import { rows } from './impact';
import { crawlAll } from './plan-pages';
import { checkReachable, guarded, launchBrowser, type GlobalOptions } from './shared';

export interface RoutesOptions extends GlobalOptions {
  json?: boolean;
  crawl?: boolean;
  baseUrl?: string;
}

function table(listing: RouteListing): string {
  const withoutSpec = listing.routes.filter((r) => r.specId === null).length;
  const lines = [
    `routes: ${listing.routes.length} (${withoutSpec} without a spec); framework ${listing.framework}; adapter coverage ${listing.adapterCoverage}`,
    ...rows(listing.routes.map((r) => [plainLine(r.route), r.sources.join(', '), plainLine(r.specId ?? '(no spec)'), r.dynamic ? 'dynamic' : ''])),
  ];
  if (listing.adapterCoverage === 'none') {
    lines.push(`the ${listing.framework} adapter cannot list routes: read the router source and pass the routes to plan --pack --routes-file <file>`);
  }
  return `${lines.join('\n')}\n`;
}

/** The pages a crawl from the base URL reaches, as the paths the browser saw; a page it could not read is a `warning:` line. */
async function crawledPaths(io: Io, config: ResolvedConfig, baseURL: string): Promise<string[]> {
  await checkReachable(baseURL, config.http);
  const browser = await launchBrowser(io);
  try {
    const start = new URL(resolveSpecUrl(baseURL, '/'));
    start.hash = '';
    const { pages, skipped } = await crawlAll(browser, start, config, false);
    // `why` was redacted where it was made (`planFailure`); the target is not, because it may carry a token in its query
    for (const s of skipped) io.err(`warning: skipped ${redactText(s.target)}: ${s.why}\n`);
    // `;jsessionid=` in a path is a credential: redacted as `plan --pack` does (D237), so a spec drafted from a pack still matches
    return pages.map((p) => redactText(p.pathname));
  } finally {
    await browser.close();
  }
}

/**
 * `smokejumper routes [--crawl [--base-url <url>]] [--json]`: lists every route the CLI can find, merged from the
 * framework adapter, an optional crawl and the specs, with the spec that covers each (D253). It lists and never
 * gates: exit 0 whatever it finds, 2 for bad input, a config or spec error, or an unreachable base URL.
 */
export async function runRoutes(options: RoutesOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const fail = (message: string): number => {
      io.err(`error: ${errorText(message)}\n`);
      return 2;
    };
    if (options.baseUrl !== undefined && options.crawl !== true) return fail('--base-url only applies together with --crawl');

    const { cwd, config: found, search } = await loadProjectConfig(io, { ...options, needed: true });
    if (!found) return fail(noConfigMessage(cwd, 'init', search));
    const config = applyEnvHeaders(found, io.env);
    let baseURL = config.baseURL;
    if (options.baseUrl !== undefined) {
      try {
        const u = new URL(options.baseUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
        baseURL = options.baseUrl.replace(/\/+$/, '');
      } catch {
        return fail(`--base-url "${redactTyped(options.baseUrl)}" is not an http(s) URL`);
      }
    }
    for (const w of config.warnings) warnLine(io, w);

    const loaded = await loadSpecs(resolve(config.root, config.specsDir), config.root);
    if (loaded.errors.length > 0) {
      io.err(`error: ${loaded.errors.length} spec file(s) are invalid:\n`);
      for (const err of loaded.errors) io.err(`  ${errorText(err.message)}\n`);
      return 2;
    }
    for (const w of loaded.warnings) io.err(`warning: ${specWarningText(w)}\n`);

    const crawled = options.crawl === true ? await crawledPaths(io, config, baseURL) : undefined;
    let listing: RouteListing;
    try {
      listing = listRoutes({ projectRoot: config.root, framework: config.framework, specs: loaded.specs, ...(crawled !== undefined ? { crawled } : {}) });
    } catch (e) {
      // listRoutes throws only for an unknown framework, as computeImpact does
      return fail((e as Error).message);
    }
    for (const w of listing.warnings) io.err(`warning: ${plainLine(w)}\n`);
    setOutcome(io, 'routes', { routes: listing.routes.length, withoutSpec: listing.routes.filter((r) => r.specId === null).length });
    io.out(options.json ? `${jsonText(listing)}\n` : table(listing));
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('routes')
    .description('list every route the CLI can find, with its sources and the spec that covers it')
    .option('--json', 'print the result as JSON')
    .option('--crawl', 'also crawl from the base URL for linked pages (starts the browser)')
    .option('--base-url <url>', 'with --crawl: override baseURL from the config')
    .action(async (_opts: RoutesOptions, cmd: Command) => {
      setCode(await runRoutes(cmd.optsWithGlobals<RoutesOptions>(), io));
    });
}
