import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import type { Command } from 'commander';
import { draftSpec, type DraftSpecResult } from '@smokejumper/ai';
import { createRunDir, DEFAULT_EXCLUDES, InfraError, redactText } from '@smokejumper/core';
import {
  applyEnvHeaders,
  loadConfig,
  loadSpecs,
  matchesExcludeGlobs,
  resolveSpecUrl,
  routeMatches,
  serializeSpec,
  specFileName,
  type ResolvedConfig,
  type Spec,
} from '@smokejumper/spec';
import type { Browser } from 'playwright';
import type { Io } from '../io';
import { redactTyped } from '../text';
import { draftSpecUrl, draftUrl } from './drafts';
import { OFF_ORIGIN_ERROR, visit, type Crawled } from './page-data';
import { checkReachable, clientFromConfig, guarded, launchBrowser, modelAvailable, type GlobalOptions } from './shared';

export interface PlanOptions extends GlobalOptions {
  all?: boolean;
  baseUrl?: string;
  /** false with --no-model */
  model?: boolean;
}

const CONCURRENCY = 4;

const OFF_ORIGIN_HINT = '; set baseURL in the config (or pass --base-url) to that origin and plan again';

/**
 * Why a page could not be planned. A page that moved to another origin (`http` to `https`, or `www.`) is named with a
 * way out: `plan` never reads or drafts from the other origin, so the base URL has to move there (D145 lets `crawl` follow).
 * A browser error quotes the full address, so a `?token=` in it is redacted (D230).
 */
function planFailure(r: { status: number | null; error?: string | undefined }): string {
  return `${redactText(r.error ?? `status ${r.status}`)}${r.error?.startsWith(OFF_ORIGIN_ERROR) ? OFF_ORIGIN_HINT : ''}`;
}

/**
 * A URL as a link or the user wrote it, without its fragment. The path keeps its trailing slash: a static host
 * may serve `/about/` and answer 404 for `/about` (D229), so the page is loaded as it was given.
 */
function normalize(raw: string): URL {
  const u = new URL(raw);
  u.hash = '';
  return u;
}

/** The path of `baseURL` without its trailing slash: `/app` for `https://host/app/`, empty for a root. */
const basePathOf = (baseURL: string): string => new URL(baseURL).pathname.replace(/\/+$/, '');

/** Whether a path is the base path or under it, as a whole segment (`/apple` is not under `/app`). Everything is, for a root baseURL. */
const isInBase = (prefix: string, pathname: string): boolean => prefix === '' || pathname === prefix || pathname.startsWith(`${prefix}/`);

const redirectedOutside = (prefix: string): string => `redirected outside the base path ${prefix}`;

const redirectedToExcluded = (pathname: string): string => `redirected to the excluded path ${redactText(pathname)}`;

/** The built-in and configured exclude globs. They match the full path of a page, base path included (D230). */
const excludesOf = (config: ResolvedConfig): string[] => [...DEFAULT_EXCLUDES, ...config.crawl.exclude];

/** The first exclude glob that names `pathname`, or undefined. */
const excludingGlob = (excludes: readonly string[], pathname: string): string | undefined => excludes.find((g) => matchesExcludeGlobs([g], pathname));

/** The refusal of a page that an exclude names: it is never visited, as in a crawl (run.ts, D129). */
const excludedMessage = (pathname: string, glob: string): string =>
  `cannot plan ${redactText(pathname)}: it matches the exclude glob ${glob} (a built-in exclude or crawl.exclude), so it is not visited`;

/** A page `plan` read is refused when it lies outside the base path or on an excluded path (a redirect can land there). */
function refusal(prefix: string, excludes: readonly string[], pathname: string): string | null {
  if (!isInBase(prefix, pathname)) return redirectedOutside(prefix);
  return matchesExcludeGlobs(excludes, pathname) ? redirectedToExcluded(pathname) : null;
}

/** A page `plan` found and could not read, named for a warning. A 2xx or 3xx answer that is not HTML is a file, not a page. */
interface SkippedPage {
  /** the path and query as linked, not the full URL */
  target: string;
  why: string;
}

function skippedPage(url: string, r: { status: number | null; error?: string | undefined }): SkippedPage | null {
  if (r.error === undefined && r.status !== null && r.status < 400) return null;
  const u = new URL(url);
  return { target: `${u.pathname}${u.search}`, why: planFailure(r) };
}

/** The route of a drafted page: the path it was served at, with its trailing slash (D229). */
const routeOf = (page: Crawled): string => new URL(page.url).pathname;

const trimSlash = (pathname: string): string => (pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname);

async function crawlAll(
  browser: Browser,
  start: URL,
  config: ResolvedConfig,
  withScreenshot: boolean,
): Promise<{ pages: Crawled[]; skipped: SkippedPage[] }> {
  const excludes = excludesOf(config);
  // a page outside the base path is not the app being planned (D230)
  const prefix = basePathOf(start.href);
  const startGlob = excludingGlob(excludes, start.pathname);
  if (startGlob !== undefined) throw new InfraError(excludedMessage(start.pathname, startGlob));
  // links are visited as written, so `/about` and `/about/` are two visits, and one page when they are the same page
  const seen = new Set<string>([start.href]);
  const pages: Crawled[] = [];
  const failed: Array<{ path: string; skip: SkippedPage }> = [];
  let frontier = [start.href];
  while (frontier.length > 0 && pages.length < config.crawl.maxPages) {
    const results: Array<Crawled | null> = new Array(frontier.length).fill(null);
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < frontier.length; i = next++) {
        const url = frontier[i] as string;
        const visited = await visit(browser, url, withScreenshot, config.http);
        const refused = 'title' in visited ? refusal(prefix, excludes, routeOf(visited)) : null;
        const r = refused === null ? visited : { status: null, error: refused };
        if ('title' in r) results[i] = r;
        else if (i === 0 && pages.length === 0 && url === start.href) throw new InfraError(`cannot plan ${redactText(start.href)}: ${planFailure(r)}`);
        else {
          const skip = skippedPage(url, r);
          if (skip) failed.push({ path: trimSlash(new URL(url).pathname), skip });
        }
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
        if (!isInBase(prefix, u.pathname) || matchesExcludeGlobs(excludes, u.pathname) || seen.has(u.href)) continue;
        seen.add(u.href);
        found.push(u.href);
      }
    }
    frontier = found.sort();
  }
  // a form of a link that failed while the other form of the same page was read is not a lost page
  const skipped = failed
    .filter((f) => !pages.some((p) => p.pathname === f.path))
    .map((f) => f.skip)
    .sort((a, b) => a.target.localeCompare(b.target));
  return { pages: pages.sort((a, b) => a.pathname.localeCompare(b.pathname)), skipped };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export async function runPlan(routeArg: string | undefined, options: PlanOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const fail = (message: string): number => {
      io.err(`error: ${message}\n`);
      return 2;
    };
    const cwd = resolve(io.cwd, options.cwd ?? '.');
    const found = await loadConfig(cwd, options.config);
    const config = found === null ? null : applyEnvHeaders(found, io.env);
    if (!config) return fail(`no smokejumper.config.{ts,mts,mjs,js} found in ${cwd}. Create one with: smokejumper init`);
    if (routeArg === undefined && !options.all) return fail('give a route or URL to plan (for example /checkout), or use --all to crawl for routes without a spec');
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
    for (const w of config.warnings) io.err(`warning: ${w}\n`);

    const specsDir = resolve(config.root, config.specsDir);
    const loaded = await loadSpecs(specsDir, config.root);
    for (const err of loaded.errors) io.err(`warning: this spec is invalid and still occupies its file name: ${err.message}\n`);
    const covers = (specs: Spec[], pathname: string): boolean =>
      specs.some((s) => s.frontmatter.route === pathname || routeMatches(s.frontmatter.route, pathname));
    // a spec written without the base path (`/about`, which a run puts under it) covers the page as much as one with it (D230)
    const covered = (specs: Spec[], pathname: string): boolean => {
      const relative = draftSpecUrl(baseURL, pathname);
      return covers(specs, pathname) || (relative !== undefined && covers(specs, relative));
    };

    await checkReachable(baseURL, config.http);
    const llmLogDir = modelAvailable(io, config, options) ? (await createRunDir(resolve(config.root, config.runsDir))).runDir : '';
    const { client, warnings } = clientFromConfig(io, config, options, () => join(llmLogDir, 'llm.jsonl'));
    for (const w of warnings) io.err(`warning: ${w.replace('flows run from the action cache and rules only and the judge is skipped', 'specs are drafted as skeletons')}\n`);

    const browser = await launchBrowser(io);
    let crawled: Crawled[];
    try {
      if (options.all) {
        const result = await crawlAll(browser, normalize(resolveSpecUrl(baseURL, '/')), config, client !== null);
        crawled = result.pages;
        // `why` was redacted where it was made (`planFailure`); the whole line is not, because a value runs up to the next `:`
        for (const s of result.skipped) io.err(`warning: skipped ${redactText(s.target)}: ${s.why}\n`);
      } else {
        // a route is read as a run reads it: under the path of baseURL, unless it already starts with that path (D228 (4));
        // `//host/x` is a URL on another host, as it was before (D178), not a path
        // a typed scheme (`javascript:`, `mailto:`, `ftp://`) is a URL too, never a path: it fails the origin check below
        const typed = routeArg as string;
        const isUrl = typed.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(typed);
        const url = normalize(isUrl ? new URL(typed, baseURL).href : draftUrl(baseURL, typed));
        if (url.origin !== new URL(baseURL).origin) return fail(`${redactTyped(typed)} is on another origin than ${redactText(baseURL)}`);
        const prefix = basePathOf(baseURL);
        if (!isInBase(prefix, url.pathname)) return fail(`${redactTyped(typed)} is outside the base path ${prefix} of ${redactText(baseURL)}`);
        const excludes = excludesOf(config);
        const glob = excludingGlob(excludes, url.pathname);
        if (glob !== undefined) return fail(excludedMessage(url.pathname, glob));
        const visited = await visit(browser, url.href, client !== null, config.http);
        const refused = 'title' in visited ? refusal(prefix, excludes, routeOf(visited)) : null;
        if (refused !== null) return fail(`cannot plan ${redactText(url.pathname)}: ${refused}`);
        if (!('title' in visited)) return fail(`cannot plan ${redactText(url.pathname)}: ${planFailure(visited)}`);
        crawled = [visited];
      }
    } finally {
      await browser.close();
    }

    const fresh = crawled.filter((p) => !covered(loaded.specs, p.pathname));
    const skipped = crawled.length - fresh.length;
    const drafts: Array<{ page: Crawled; draft: DraftSpecResult }> = await Promise.all(
      fresh.map(async (page) => ({
        page,
        draft: await draftSpec({
          route: routeOf(page),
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
        // named from the redacted route: the file name is printed, and a `;jsessionid=` in a route is a credential
        const name = specFileName(redactText(routeOf(page)), taken);
        taken.add(name);
        try {
          // a route that carries the base path runs where it was drafted only with the url that is left of it (D228 (4), D230)
          const url = draftSpecUrl(baseURL, routeOf(page));
          await writeFile(join(specsDir, name), serializeSpec(url === undefined ? draft.frontmatter : { ...draft.frontmatter, url }, draft.body), { flag: 'wx' });
          written.push({ file: relative(config.root, join(specsDir, name)), route: routeOf(page) });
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
    for (const w of written) io.err(`  ${w.file}  ${redactText(w.route)}\n`);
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
