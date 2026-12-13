import { resolve } from 'node:path';
import { DEFAULT_EXCLUDES, InfraError, redactText } from '@smokejumper/core';
import {
  applyEnvHeaders,
  loadConfig,
  loadSpecs,
  matchesExcludeGlobs,
  resolveSpecUrl,
  routeMatches,
  type ResolvedConfig,
  type Spec,
} from '@smokejumper/spec';
import type { Browser } from 'playwright';
import type { Io } from '../io';
import { redactTyped } from '../text';
import { draftSpecUrl, draftUrl } from './drafts';
import { OFF_ORIGIN_ERROR, visit, type Crawled } from './page-data';
import type { GlobalOptions } from './shared';

// The part of `plan` that reads the app: which pages a route or `--all` selects and how each is visited. `plan` drafts
// from them with a model; `plan --pack` writes them for an agent to draft from (D237).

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
export const routeOf = (page: Crawled): string => new URL(page.url).pathname;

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

/** What `plan` and `plan --pack` both need before they visit a page: the config, the base URL, the specs folder and the specs in it. */
export interface PlanSetup {
  config: ResolvedConfig;
  baseURL: string;
  /** absolute */
  specsDir: string;
  specs: Spec[];
}

export interface PlanFlags extends GlobalOptions {
  all?: boolean;
  baseUrl?: string;
}

/**
 * The config (with the headers of the environment), the route check, the base URL (`--base-url` over the config's), the config's
 * warnings and the specs, in that order. `{ error }` is a message for exit 2.
 */
export async function planSetup(io: Io, options: PlanFlags, routeArg: string | undefined): Promise<PlanSetup | { error: string }> {
  const cwd = resolve(io.cwd, options.cwd ?? '.');
  const found = await loadConfig(cwd, options.config);
  const config = found === null ? null : applyEnvHeaders(found, io.env);
  if (!config) return { error: `no smokejumper.config.{ts,mts,mjs,js} found in ${cwd}. Create one with: smokejumper init` };
  if (routeArg === undefined && !options.all) return { error: 'give a route or URL to plan (for example /checkout), or use --all to crawl for routes without a spec' };
  let baseURL = config.baseURL;
  if (options.baseUrl !== undefined) {
    try {
      const u = new URL(options.baseUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('protocol');
      baseURL = options.baseUrl.replace(/\/+$/, '');
    } catch {
      return { error: `--base-url "${redactTyped(options.baseUrl)}" is not an http(s) URL` };
    }
  }
  for (const w of config.warnings) io.err(`warning: ${w}\n`);

  const specsDir = resolve(config.root, config.specsDir);
  const loaded = await loadSpecs(specsDir, config.root);
  for (const err of loaded.errors) io.err(`warning: this spec is invalid and still occupies its file name: ${err.message}\n`);
  return { config, baseURL, specsDir, specs: loaded.specs };
}

/**
 * Whether a spec covers the page at `pathname`. A spec written without the base path (`/about`, which a run puts under
 * it) covers the page as much as one with it (D230).
 */
export function routeCovered(specs: Spec[], baseURL: string, pathname: string): boolean {
  const covers = (path: string): boolean => specs.some((s) => s.frontmatter.route === path || routeMatches(s.frontmatter.route, path));
  const relative = draftSpecUrl(baseURL, pathname);
  return covers(pathname) || (relative !== undefined && covers(relative));
}

/**
 * The pages the route or `--all` selects, visited in `browser`: the crawl of `--all` (a page it could not read is a
 * `warning:` line), or the one page of the route as a run reads it (D228 (4)). `{ error }` is a refusal for exit 2.
 */
export async function visitPages(
  io: Io,
  browser: Browser,
  setup: PlanSetup,
  routeArg: string | undefined,
  options: PlanFlags,
  withScreenshot: boolean,
): Promise<Crawled[] | { error: string }> {
  const { config, baseURL } = setup;
  if (options.all) {
    const result = await crawlAll(browser, normalize(resolveSpecUrl(baseURL, '/')), config, withScreenshot);
    // `why` was redacted where it was made (`planFailure`); the whole line is not, because a value runs up to the next `:`
    for (const s of result.skipped) io.err(`warning: skipped ${redactText(s.target)}: ${s.why}\n`);
    return result.pages;
  }
  // a route is read as a run reads it: under the path of baseURL, unless it already starts with that path (D228 (4));
  // `//host/x` is a URL on another host, as it was before (D178), not a path
  // a typed scheme (`javascript:`, `mailto:`, `ftp://`) is a URL too, never a path: it fails the origin check below
  const typed = routeArg as string;
  const isUrl = typed.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(typed);
  const url = normalize(isUrl ? new URL(typed, baseURL).href : draftUrl(baseURL, typed));
  if (url.origin !== new URL(baseURL).origin) return { error: `${redactTyped(typed)} is on another origin than ${redactText(baseURL)}` };
  const prefix = basePathOf(baseURL);
  if (!isInBase(prefix, url.pathname)) return { error: `${redactTyped(typed)} is outside the base path ${prefix} of ${redactText(baseURL)}` };
  const excludes = excludesOf(config);
  const glob = excludingGlob(excludes, url.pathname);
  if (glob !== undefined) return { error: excludedMessage(url.pathname, glob) };
  const visited = await visit(browser, url.href, withScreenshot, config.http);
  const refused = 'title' in visited ? refusal(prefix, excludes, routeOf(visited)) : null;
  if (refused !== null) return { error: `cannot plan ${redactText(url.pathname)}: ${refused}` };
  if (!('title' in visited)) return { error: `cannot plan ${redactText(url.pathname)}: ${planFailure(visited)}` };
  return [visited];
}
