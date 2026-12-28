import { resolve } from 'node:path';
import { addressPaths, DEFAULT_EXCLUDES, hasHttpAccess, InfraError, isDestructivePath, isHashPage, maskPath, pageUrl, redactText, routeOfUrl, specClaimsRoute } from '@smokejumper/core';
import {
  applyEnvHeaders,
  hasListedQuery,
  loadSpecs,
  matchesExcludeGlobs,
  resolveSpecUrl,
  screensOf,
  type ViewportEntry,
  type ResolvedConfig,
  type Spec,
  withoutTrailingSlashes,
} from '@smokejumper/spec';
import type { Browser } from 'playwright';
import { errorText, warnLine } from '../error-text';
import { excludeProblem } from '../exclude';
import type { Io } from '../io';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import { useConfig, type Session } from '../session';
import { plainLine, redactTyped } from '../text';
import { draftSpecUrl, draftUrl } from './drafts';
import { DESTRUCTIVE_WITH_ACCESS, OFF_ORIGIN_ERROR, redirectsIntoExcluded, visit, type Crawled, type PlanScreens } from './page-data';
import { specsYamlProblem } from './plan-write';
import type { GlobalOptions } from './shared';

// The part of `plan` that reads the app: which pages a route or `--all` selects and how each is visited. `plan` drafts
// from them with a model; `plan --pack` writes them for an agent to draft from (D237).

const CONCURRENCY = 4;

/** The widest and the narrowest screen of the config, for a visit that takes pictures; a visit without them, such as the crawl of `routes`, needs none. */
function planScreensOf(entries: readonly ViewportEntry[], withScreenshot: boolean): PlanScreens | undefined {
  if (!withScreenshot) return undefined;
  const [narrow, ...others] = screensOf(entries).sort((a, b) => a.width - b.width);
  return narrow === undefined ? undefined : { wide: others.at(-1) ?? narrow, narrow };
}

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
 * A URL as a link or the user wrote it, without its fragment unless that names a page (`#/…`, D452). The path keeps its
 * trailing slash: a static host may serve `/about/` and answer 404 for `/about` (D229), so the page is loaded as it was given.
 */
const normalize = (raw: string): URL => new URL(pageUrl(raw));

/** Why `plan` reads no page behind a hash. */
const NO_HASH_PAGES = 'plan does not draft pages behind "#/" or "#!/" yet';

/** The path of `baseURL` without its trailing slash: `/app` for `https://host/app/`, empty for a root. */
const basePathOf = (baseURL: string): string => new URL(baseURL).pathname.replace(/\/+$/, '');

/** Whether a path is the base path or under it, as a whole segment (`/apple` is not under `/app`). Everything is, for a root baseURL. */
const isInBase = (prefix: string, pathname: string): boolean => prefix === '' || pathname === prefix || pathname.startsWith(`${prefix}/`);

const redirectedOutside = (prefix: string): string => `redirected outside the base path ${prefix}`;

/** The built-in and configured exclude globs, `exclude` and `--exclude` among them (D412). They match the full path of a page, base path included (D230). */
const excludesOf = (config: ResolvedConfig): string[] => [...DEFAULT_EXCLUDES, ...config.crawl.exclude, ...config.exclude];

/** Which list a glob comes from, for the refusal of a page that it names. */
export const excludeListOf = (config: ResolvedConfig, glob: string): string => (config.exclude.includes(glob) ? 'exclude or --exclude' : 'a built-in exclude or crawl.exclude');

/** The first exclude glob that names `pathname`, or undefined. */
const excludingGlob = (excludes: readonly string[], pathname: string): string | undefined => excludes.find((g) => matchesExcludeGlobs([g], pathname));

/** The refusal of a page that an exclude names: it is never visited, as in a crawl (run.ts, D129). */
const excludedMessage = (pathname: string, glob: string, list: string): string =>
  `cannot plan ${redactText(pathname)}: it matches the exclude glob ${glob} (${list}), so it is not visited`;

/** The refusal of a page on a logout or delete path when http.headers or http.credentials would go with the request (D304). */
const destructiveMessage = (pathname: string): string => `cannot plan ${maskPath(pathname)}: ${DESTRUCTIVE_WITH_ACCESS}`;

/** A page `plan` read is refused when it lies outside the base path or on an excluded path (a redirect can land there). */
function refusal(prefix: string, excludes: readonly string[], pathname: string): string | null {
  if (!isInBase(prefix, pathname)) return redirectedOutside(prefix);
  return matchesExcludeGlobs(excludes, pathname) ? redirectsIntoExcluded(pathname) : null;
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

const hasQuery = (page: Crawled): boolean => new URL(page.url).search !== '';

const trimSlash = (pathname: string): string => (pathname.length > 1 ? withoutTrailingSlashes(pathname) : pathname);

/** What a crawl keeps while it walks: where it may go, what it has seen and what it did not request or could not read. */
interface CrawlState {
  start: URL;
  /** the base path: a page outside it is not the app being planned (D230) */
  prefix: string;
  excludes: string[];
  /** `crawl.excludeQuery` (D438): a link with one of these parameters is not followed */
  excludeQuery: readonly string[];
  /** a crawl that sends http.headers or http.credentials never requests a logout or delete path, as a run does (D304) */
  carriesAccess: boolean;
  unrequested: Map<string, SkippedPage>;
  /** links are visited as written, so `/about` and `/about/` are two visits, and one page when they are the same page */
  seen: Set<string>;
  failed: Array<{ path: string; skip: SkippedPage }>;
  /** the links to pages behind a hash, which are counted and not visited */
  hashPages: Set<string>;
}

/** Visits the URLs of a frontier, `CONCURRENCY` at a time; a page that cannot be read is recorded in `state.failed`, the start page that cannot be read ends the crawl. */
async function visitFrontier(
  browser: Browser,
  frontier: string[],
  state: CrawlState,
  config: ResolvedConfig,
  withScreenshot: boolean,
  haveRead: boolean,
): Promise<Array<Crawled | null>> {
  const results: Array<Crawled | null> = new Array(frontier.length).fill(null);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < frontier.length; i = next++) {
      const url = frontier[i] as string;
      const visited = await visit(browser, url, withScreenshot, config.http, state.excludes, config.exclude, undefined, undefined, state.excludeQuery, planScreensOf(config.viewports, withScreenshot));
      const refused = 'title' in visited ? refusal(state.prefix, state.excludes, routeOf(visited)) : null;
      const r = refused === null ? visited : { status: null, error: refused };
      if ('title' in r) results[i] = r;
      else if (i === 0 && !haveRead && url === state.start.href) throw new InfraError(`cannot plan ${redactText(state.start.href)}: ${planFailure(r)}`);
      else {
        const skip = skippedPage(url, r);
        if (skip) state.failed.push({ path: trimSlash(new URL(url).pathname), skip });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, frontier.length) }, worker));
  return results;
}

/** The links of a page that the crawl follows next, added to `found` and to `state.seen`; a destructive one is noted, not requested. */
function followLinks(page: Crawled, state: CrawlState, found: string[]): void {
  for (const link of page.links) {
    let u: URL;
    try {
      u = normalize(link);
    } catch {
      continue;
    }
    if (u.origin !== state.start.origin || (u.protocol !== 'http:' && u.protocol !== 'https:')) continue;
    if (!isInBase(state.prefix, u.pathname)) continue;
    const paths = addressPaths(u);
    if (state.carriesAccess && paths.some(isDestructivePath)) {
      const target = maskPath(trimSlash(routeOfUrl(u)));
      state.unrequested.set(target, { target, why: DESTRUCTIVE_WITH_ACCESS });
      continue;
    }
    if (paths.some((path) => matchesExcludeGlobs(state.excludes, path)) || hasListedQuery(u, state.excludeQuery)) continue;
    if (isHashPage(u)) {
      state.hashPages.add(u.href);
      continue;
    }
    if (state.seen.has(u.href)) continue;
    state.seen.add(u.href);
    found.push(u.href);
  }
}

export async function crawlAll(
  browser: Browser,
  start: URL,
  config: ResolvedConfig,
  withScreenshot: boolean,
): Promise<{ pages: Crawled[]; skipped: SkippedPage[]; hashPages: number }> {
  const excludes = excludesOf(config);
  const state: CrawlState = {
    start,
    prefix: basePathOf(start.href),
    excludes,
    excludeQuery: config.crawl.excludeQuery,
    carriesAccess: hasHttpAccess(config.http),
    unrequested: new Map(),
    seen: new Set<string>([start.href]),
    failed: [],
    hashPages: new Set(),
  };
  if (state.carriesAccess && addressPaths(start).some(isDestructivePath)) throw new InfraError(destructiveMessage(routeOfUrl(start)));
  const startGlob = excludingGlob(excludes, start.pathname);
  if (startGlob !== undefined) throw new InfraError(excludedMessage(start.pathname, startGlob, excludeListOf(config, startGlob)));
  const pages: Crawled[] = [];
  let frontier = [start.href];
  while (frontier.length > 0 && pages.length < config.crawl.maxPages) {
    const results = await visitFrontier(browser, frontier, state, config, withScreenshot, pages.length > 0);
    const found: string[] = [];
    for (const page of results) {
      if (!page) continue;
      const seenAt = pages.findIndex((p) => p.pathname === page.pathname);
      if (seenAt >= 0) {
        // reached without a query too: that address is the page, and the query was one way of linking to it
        if (hasQuery(pages[seenAt] as Crawled) && !hasQuery(page)) pages[seenAt] = page;
        continue;
      }
      if (pages.length >= config.crawl.maxPages) continue;
      pages.push(page);
      followLinks(page, state, found);
    }
    frontier = found.sort();
  }
  // a form of a link that failed while the other form of the same page was read is not a lost page
  const skipped = [...state.failed.filter((f) => !pages.some((p) => p.pathname === f.path)).map((f) => f.skip), ...state.unrequested.values()].sort((a, b) =>
    a.target.localeCompare(b.target),
  );
  return { pages: pages.sort((a, b) => a.pathname.localeCompare(b.pathname)), skipped, hashPages: state.hashPages.size };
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
  /** path globs of pages to leave out, added to the config's `exclude` (repeatable, D412) */
  exclude?: string[];
}

/**
 * The config (with the headers of the environment), the route check, the base URL (`--base-url` over the config's), the config's
 * warnings and the specs, in that order. `{ error }` is a message for exit 2.
 */
export async function planSetup(io: Io, options: PlanFlags, hasRoute: boolean, session?: Session): Promise<PlanSetup | { error: string }> {
  const { cwd, config: found, search } = await loadProjectConfig(io, { ...options, needed: true });
  // before `applyEnvHeaders`, which throws on a malformed SMOKEJUMPER_HEADERS: that error line must not hold a secret either
  if (found !== null) useConfig(session, found, io.env);
  const config = found === null ? null : applyEnvHeaders(found, io.env);
  if (!config) return { error: noConfigMessage(cwd, 'init', search) };
  const badExclude = excludeProblem(options.exclude);
  if (badExclude !== null) return { error: badExclude };
  if (!hasRoute && !options.all) return { error: 'give a route or URL to plan (for example /checkout), or use --all to crawl for routes without a spec' };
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
  for (const w of config.warnings) warnLine(io, w);

  const specsDir = resolve(config.root, config.specsDir);
  const unsafe = await specsYamlProblem(specsDir, config.root);
  if (unsafe !== null) return { error: unsafe };
  const loaded = await loadSpecs(specsDir, config.root);
  for (const err of loaded.errors) io.err(`warning: this spec is invalid and still occupies its file name: ${errorText(err.message)}\n`);
  // `plan` only visits and drafts, so `--exclude` is one more entry of the config's `exclude` here
  return { config: { ...config, exclude: [...config.exclude, ...(options.exclude ?? [])] }, baseURL, specsDir, specs: loaded.specs };
}

/**
 * Whether a spec covers the page at `pathname`. A spec written without the base path (`/about`, which a run puts under
 * it) covers the page as much as one with it (D230).
 */
export function routeCovered(specs: Spec[], baseURL: string, pathname: string): boolean {
  return specs.some((s) => specCovers(s, baseURL, pathname));
}

/** `routeCovered` for one spec. */
function specCovers(spec: Spec, baseURL: string, pathname: string): boolean {
  const covers = (path: string): boolean => specClaimsRoute(spec.frontmatter.route, path);
  const relative = draftSpecUrl(baseURL, pathname);
  return covers(pathname) || (relative !== undefined && covers(relative));
}

/** A route a person or an agent names for `plan --pack`. */
export interface RouteRequest {
  /** the spec route; absent: the path the page is served at */
  route?: string;
  /** a path or URL to visit, as typed */
  target: string;
}

// `<route>=<path>`: a route with a `[` in its path (before any query), then `=`. A `=` in a query (`/search?q=a=b`) is no split.
const DYNAMIC_PAIR = /^(\/[^?#=]*\[[^?#=]*)=(.+)$/;

/** Reads one route argument of `plan --pack`: `<route>=<path>` for a dynamic route, else a path or URL to visit (D251). */
export function parseRouteArg(arg: string): RouteRequest | { error: string } {
  const pair = DYNAMIC_PAIR.exec(arg);
  if (pair !== null) {
    const target = pair[2] as string;
    if (!target.startsWith('/')) return { error: `the part after "=" must be a path that starts with "/" (got "${target}")` };
    return { route: pair[1] as string, target };
  }
  if (arg.startsWith('/') && (arg.split(/[?#]/, 1)[0] as string).includes('[')) {
    return { error: `route "${arg}" is dynamic: write it as ${arg}=<path>, with a concrete path to visit (/products/[id]=/products/1)` };
  }
  return { target: arg };
}

/** The requests with the first one of each route (`route`, else `target`) only. */
export function distinctRequests(requests: readonly RouteRequest[]): RouteRequest[] {
  const seen = new Set<string>();
  return requests.filter((r) => {
    const key = r.route ?? r.target;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The routes of a `--routes-file`: one per line, blank lines and `#` comments skipped, a repeated route kept once. */
export function parseRoutesFile(text: string, name: string): { requests: RouteRequest[] } | { errors: string[] } {
  const requests: RouteRequest[] = [];
  const errors: string[] = [];
  text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .forEach((raw, index) => {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) return;
      const read = parseRouteArg(line);
      if ('error' in read) errors.push(`${name}:${index + 1}: ${read.error}`);
      else requests.push(read);
    });
  if (errors.length > 0) return { errors };
  if (requests.length === 0) return { errors: [`${name} has no route: write one route per line`] };
  return { requests: distinctRequests(requests) };
}

/**
 * Whether a spec covers a request before it is visited: a spec that names the route as written (a dynamic route), or one that
 * covers the path the target is served at, as `routeCovered` does for a page. A target that cannot be read as a URL on the
 * origin of baseURL is never covered here: its visit reports why.
 */
export function requestCovered(setup: PlanSetup, request: RouteRequest): boolean {
  const { specs, baseURL } = setup;
  if (request.route !== undefined && specs.some((s) => s.frontmatter.route === request.route)) return true;
  try {
    const url = typedUrl(baseURL, request.target);
    return url.origin === new URL(baseURL).origin && routeCovered(specs, baseURL, routeOfUrl(url));
  } catch {
    return false;
  }
}

/**
 * The specs that cover a request, as `plan --refresh <route>` reads it (the inverse of `requestCovered`): a spec that names the
 * route as written (a dynamic route), or one that covers the path the target is served at. A target that cannot be read as a URL
 * on the origin of baseURL covers nothing.
 */
export function specsCoveringRequest(setup: PlanSetup, request: RouteRequest): Spec[] {
  const { specs, baseURL } = setup;
  let pathname: string | undefined;
  try {
    const url = typedUrl(baseURL, request.target);
    if (url.origin === new URL(baseURL).origin) pathname = routeOfUrl(url);
  } catch {
    pathname = undefined;
  }
  return specs.filter((s) => (request.route !== undefined && s.frontmatter.route === request.route) || (pathname !== undefined && specCovers(s, baseURL, pathname)));
}

/**
 * The URL a typed route stands for: under the path of baseURL, unless it already starts with that path (D228 (4)); a typed
 * scheme (`javascript:`, `mailto:`, `ftp://`) or `//host/x` is a URL too, never a path, so it fails an origin check. Throws for
 * text that is neither.
 */
function typedUrl(baseURL: string, typed: string): URL {
  const isUrl = typed.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(typed);
  return normalize(isUrl ? new URL(typed, baseURL).href : draftUrl(baseURL, typed));
}

/** A page `plan --pack` read, with the route it is packed under: the pattern of a dynamic route, else the path it was served at. */
export interface PlannedPage {
  page: Crawled;
  route: string;
}

/** Why a request was not read: `error` is the whole message of a run that visits one route, `why` what follows the target in a warning. */
interface Unreadable {
  error: string;
  why: string;
}

/**
 * One route as a run reads it: under the path of baseURL, unless it already starts with that path (D228 (4));
 * `//host/x` is a URL on another host, as it was before (D178), not a path.
 */
async function visitRequest(browser: Browser, setup: PlanSetup, typed: string, withScreenshot: boolean): Promise<Crawled | Unreadable> {
  const { config, baseURL } = setup;
  let url: URL;
  try {
    url = typedUrl(baseURL, typed);
  } catch {
    const why = 'not a path or a URL';
    return { error: `${redactTyped(typed)}: ${why}`, why };
  }
  if (url.origin !== new URL(baseURL).origin) {
    const why = `on another origin than ${redactText(baseURL)}`;
    return { error: `${redactTyped(typed)} is ${why}`, why };
  }
  const prefix = basePathOf(baseURL);
  if (!isInBase(prefix, url.pathname)) {
    const why = `outside the base path ${prefix} of ${redactText(baseURL)}`;
    return { error: `${redactTyped(typed)} is ${why}`, why };
  }
  // before the other refusals: such a page is not read at all, whatever its path (the visit would draft its document)
  if (isHashPage(url)) {
    const why = NO_HASH_PAGES;
    return { error: `cannot plan ${redactText(routeOfUrl(url))}: ${why}`, why };
  }
  const excludes = excludesOf(config);
  if (hasHttpAccess(config.http) && isDestructivePath(url.pathname)) {
    return { error: destructiveMessage(url.pathname), why: DESTRUCTIVE_WITH_ACCESS };
  }
  const glob = excludingGlob(excludes, url.pathname);
  if (glob !== undefined) {
    const list = excludeListOf(config, glob);
    return { error: excludedMessage(url.pathname, glob, list), why: `it matches the exclude glob ${glob} (${list}), so it is not visited` };
  }
  const visited = await visit(browser, url.href, withScreenshot, config.http, excludes, config.exclude, undefined, undefined, config.crawl.excludeQuery, planScreensOf(config.viewports, withScreenshot));
  const refused = 'title' in visited ? refusal(prefix, excludes, routeOf(visited)) : null;
  if (refused !== null) return { error: `cannot plan ${redactText(url.pathname)}: ${refused}`, why: refused };
  if (!('title' in visited)) {
    const why = planFailure(visited);
    return { error: `cannot plan ${redactText(url.pathname)}: ${why}`, why };
  }
  return visited;
}

/**
 * What one request read: the page, or `why` it was not (a status, a refusal, an exclude), redacted. Order is the order of the
 * requests, at most `CONCURRENCY` at a time. `plan --refresh` names the reason of each spec it could not read.
 */
export type RequestRead = { request: RouteRequest; page: Crawled } | { request: RouteRequest; why: string };

async function readRequests(browser: Browser, setup: PlanSetup, requests: readonly RouteRequest[], withScreenshot: boolean): Promise<Array<Crawled | Unreadable>> {
  const results: Array<Crawled | Unreadable> = new Array(requests.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < requests.length; i = next++) results[i] = await visitRequest(browser, setup, (requests[i] as RouteRequest).target, withScreenshot);
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, requests.length) }, worker));
  return results;
}

export async function visitEach(browser: Browser, setup: PlanSetup, requests: readonly RouteRequest[], withScreenshot: boolean): Promise<RequestRead[]> {
  const results = await readRequests(browser, setup, requests, withScreenshot);
  return results.map((result, i): RequestRead => {
    const request = requests[i] as RouteRequest;
    return 'title' in result ? { request, page: result } : { request, why: result.why };
  });
}

/**
 * The pages of the routes `plan --pack` was given, visited at most `CONCURRENCY` at a time, in the order of the requests.
 * A route listed alone that cannot be read is `{ error }` (exit 2, as a single route always was); with several listed, each
 * one that cannot be read is a `warning: skipped` line and the rest is packed, unless none can be (D251). The caller
 * (`runPlanPack`) then prints `no route to pack, <n> pages already have a spec` and exits 0 when covered routes were also
 * listed, so that summary does not say that another route failed. More requests than
 * `crawl.maxPages`: the first `maxPages` are visited. `listed` is how many routes the user wrote, covered ones and ones over
 * `crawl.maxPages` included: one alone is an error, several are warnings, whatever is left to visit.
 */
export async function visitRoutes(
  io: Io,
  browser: Browser,
  setup: PlanSetup,
  requests: readonly RouteRequest[],
  withScreenshot: boolean,
  listed: number,
): Promise<PlannedPage[] | { error: string }> {
  const max = setup.config.crawl.maxPages;
  const asked = requests.slice(0, max);
  if (requests.length > max) io.err(`warning: --pack visits the first ${max} of ${requests.length} routes (crawl.maxPages)\n`);
  const results = await readRequests(browser, setup, asked, withScreenshot);

  const planned: PlannedPage[] = [];
  for (const [i, result] of results.entries()) {
    const request = asked[i] as RouteRequest;
    if ('title' in result) {
      planned.push({ page: result, route: request.route ?? routeOf(result) });
    } else if (listed === 1) {
      return { error: result.error };
    } else {
      io.err(`warning: skipped ${plainLine(redactTyped(request.target))}: ${result.why}\n`);
    }
  }
  return planned.length > 0 ? planned : { error: 'no route could be read' };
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
    const left = result.hashPages;
    if (left > 0) io.err(`warning: ${left === 1 ? '1 page behind "#/" or "#!/" was' : `${left} pages behind "#/" or "#!/" were`} left out: plan does not draft pages behind a hash yet\n`);
    return result.pages;
  }
  const visited = await visitRequest(browser, setup, routeArg as string, withScreenshot);
  return 'title' in visited ? [visited] : { error: visited.error };
}
