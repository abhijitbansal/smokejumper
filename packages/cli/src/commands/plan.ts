import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { Command } from 'commander';
import { draftSpec, type DraftSpecResult } from '@smokejumper/ai';
import { captureAriaSnapshot, createRunDir, DEFAULT_EXCLUDES, InfraError } from '@smokejumper/core';
import {
  loadConfig,
  loadSpecs,
  matchesPathGlobs,
  routeMatches,
  serializeSpec,
  specFileName,
  type ResolvedConfig,
  type Spec,
} from '@smokejumper/spec';
import type { Browser } from 'playwright';
import type { Io } from '../io';
import { checkReachable, clientFromConfig, guarded, launchBrowser, modelAvailable, type GlobalOptions } from './shared';

export interface PlanOptions extends GlobalOptions {
  all?: boolean;
  baseUrl?: string;
  /** false with --no-model */
  model?: boolean;
}

interface Crawled {
  url: string;
  pathname: string;
  title: string;
  ariaSnapshot: string;
  links: string[];
  screenshot?: Buffer;
}

const CONCURRENCY = 4;

function normalize(raw: string, base?: string): URL {
  const u = new URL(raw, base);
  u.hash = '';
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.slice(0, -1);
  return u;
}

async function visit(browser: Browser, url: string, withScreenshot: boolean): Promise<Crawled | { status: number | null; error?: string }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    let response;
    try {
      response = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
    } catch (e) {
      return { status: null, error: (e as Error).message.split('\n')[0] as string };
    }
    const status = response?.status() ?? null;
    const type = (response?.headers()['content-type'] ?? '').toLowerCase();
    if (status === null || status >= 400 || !type.includes('html')) return { status };
    await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
    const links = await page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((a) => (a as HTMLAnchorElement).href));
    const final = new URL(page.url());
    return {
      url: page.url(),
      pathname: final.pathname.length > 1 ? final.pathname.replace(/\/+$/, '') : final.pathname,
      title: await page.title(),
      ariaSnapshot: await captureAriaSnapshot(page),
      links,
      ...(withScreenshot ? { screenshot: await page.screenshot({ type: 'png' }) } : {}),
    };
  } finally {
    await context.close();
  }
}

async function crawlAll(browser: Browser, start: URL, config: ResolvedConfig, withScreenshot: boolean): Promise<Crawled[]> {
  const excludes = [...DEFAULT_EXCLUDES, ...config.crawl.exclude];
  const seen = new Set<string>([start.href]);
  const pages: Crawled[] = [];
  let frontier = [start.href];
  while (frontier.length > 0 && pages.length < config.crawl.maxPages) {
    const results: Array<Crawled | null> = new Array(frontier.length).fill(null);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < frontier.length; i = next++) {
        const r = await visit(browser, frontier[i] as string, withScreenshot);
        if ('title' in r) results[i] = r;
        else if (i === 0 && pages.length === 0 && frontier[i] === start.href) throw new InfraError(`cannot plan ${start.href}: ${r.error ?? `status ${r.status}`}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, frontier.length) }, worker));
    const found: string[] = [];
    for (const page of results) {
      if (!page || pages.length >= config.crawl.maxPages) continue;
      if (pages.some((p) => p.pathname === page.pathname)) continue;
      pages.push(page);
      for (const link of page.links) {
        let u: URL;
        try {
          u = normalize(link);
        } catch {
          continue;
        }
        if (u.origin !== start.origin || (u.protocol !== 'http:' && u.protocol !== 'https:')) continue;
        if (matchesPathGlobs(excludes, u.pathname) || seen.has(u.href)) continue;
        seen.add(u.href);
        found.push(u.href);
      }
    }
    frontier = found.sort();
  }
  return pages.sort((a, b) => a.pathname.localeCompare(b.pathname));
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export async function runPlan(routeArg: string | undefined, options: PlanOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const fail = (message: string): number => {
      io.err(`error: ${message}\n`);
      return 2;
    };
    const cwd = resolve(io.cwd, options.cwd ?? '.');
    const config = await loadConfig(cwd, options.config);
    if (!config) return fail(`no smokejumper.config.{ts,mts,mjs,js} found in ${cwd}. Create one with: smokejumper init`);
    if (routeArg === undefined && !options.all) return fail('give a route or URL to plan (for example /checkout), or use --all to crawl for routes without a spec');
    let baseURL = config.baseURL;
    if (options.baseUrl !== undefined) {
      try {
        const u = new URL(options.baseUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
        baseURL = options.baseUrl.replace(/\/+$/, '');
      } catch {
        return fail(`--base-url "${options.baseUrl}" is not an http(s) URL`);
      }
    }
    for (const w of config.warnings) io.err(`warning: ${w}\n`);

    const specsDir = resolve(config.root, config.specsDir);
    const loaded = await loadSpecs(specsDir, config.root);
    for (const err of loaded.errors) io.err(`warning: this spec is invalid and still occupies its file name: ${err.message}\n`);
    const covers = (specs: Spec[], pathname: string): boolean =>
      specs.some((s) => s.frontmatter.route === pathname || routeMatches(s.frontmatter.route, pathname));

    await checkReachable(baseURL);
    const llmLogDir = modelAvailable(io, config, options) ? (await createRunDir(resolve(config.root, config.runsDir))).runDir : '';
    const { client, warnings } = clientFromConfig(io, config, options, () => join(llmLogDir, 'llm.jsonl'));
    for (const w of warnings) io.err(`warning: ${w.replace('flows run from the action cache and rules only and the judge is skipped', 'specs are drafted as skeletons')}\n`);

    const browser = await launchBrowser(io);
    let crawled: Crawled[];
    try {
      if (options.all) {
        crawled = await crawlAll(browser, normalize('/', baseURL), config, client !== null);
      } else {
        const url = normalize(routeArg as string, baseURL);
        if (url.origin !== new URL(baseURL).origin) return fail(`${routeArg} is on another origin than ${baseURL}`);
        const page = await visit(browser, url.href, client !== null);
        if (!('title' in page)) return fail(`cannot plan ${url.pathname}: ${page.error ?? `status ${page.status}`}`);
        crawled = [page];
      }
    } finally {
      await browser.close();
    }

    const fresh = crawled.filter((p) => !covers(loaded.specs, p.pathname));
    const skipped = crawled.length - fresh.length;
    const drafts: Array<{ page: Crawled; draft: DraftSpecResult }> = await Promise.all(
      fresh.map(async (page) => ({
        page,
        draft: await draftSpec({
          route: page.pathname,
          url: page.url,
          title: page.title,
          ariaSnapshot: page.ariaSnapshot,
          links: page.links,
          ...(page.screenshot ? { screenshot: page.screenshot } : {}),
          client,
          model: config.model.planner,
        }),
      })),
    );

    await mkdir(specsDir, { recursive: true });
    const taken = new Set((await readdir(specsDir)).filter((n) => n.endsWith('.md')));
    const written: Array<{ file: string; route: string }> = [];
    for (const { page, draft } of drafts) {
      for (;;) {
        const name = specFileName(page.pathname, taken);
        taken.add(name);
        try {
          await writeFile(join(specsDir, name), serializeSpec(draft.frontmatter, draft.body), { flag: 'wx' });
          written.push({ file: relative(config.root, join(specsDir, name)), route: page.pathname });
          break;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        }
      }
    }
    const byModel = drafts.filter((d) => d.draft.drafted === 'model').length;
    const kinds = byModel === 0 ? 'skeletons' : byModel === drafts.length ? `${byModel} by the model` : `${byModel} by the model, ${drafts.length - byModel} skeletons`;
    io.err(
      `plan: drafted ${plural(written.length, 'spec')}${written.length > 0 ? ` (${kinds})` : ''}${skipped > 0 ? `, skipped ${skipped} that already have a spec` : ''}\n`,
    );
    for (const w of written) io.err(`  ${w.file}  ${w.route}\n`);
    if (client) io.err(`  model calls: ${client.calls}, cost $${client.spentUsd.toFixed(4)}\n`);
    return 0;
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('plan')
    .description('draft a spec (status: draft) for each route that has none; never overwrites an existing spec')
    .argument('[route]', 'a path such as /checkout, or a full URL on the base origin')
    .option('--all', 'crawl from the base URL and draft every route without a spec')
    .option('--base-url <url>', 'override baseURL from the config')
    .option('--no-model', 'never call the model: write skeleton specs')
    .action(async (route: string | undefined, _opts: PlanOptions, cmd: Command) => {
      setCode(await runPlan(route, cmd.optsWithGlobals<PlanOptions>(), io));
    });
}
