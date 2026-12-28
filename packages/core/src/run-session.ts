import { createHash } from 'node:crypto';
import type { Unreached } from './run-unreached';
import type { APIRequestContext, Browser } from 'playwright';
import { hasListedQuery, matchesExcludeGlobs, type HttpOptions } from '@smokejumper/spec';
import type { PageShowed } from './coverage';
import { destructiveRoute } from './destructive-paths';
import { addressPaths, hashQueryListed, hashQueryUrl } from './hash-page';
import { pageKey } from './page-key';
import { DEFAULT_EXCLUDES } from './page-pass';
import { addressHasUserInfo } from './page-pass-state';
import type { PassWarning } from './pass-warnings';
import { newRefusals, type Refusals } from './refusal';
import type { RobotsRules } from './robots';
import type { FlowResult, JudgeInput, Judgment, LinkStatusCache, PageResult, RunDeps, RunOutcome, RunPlan } from './types';

/** The probe cache of an auth state: its request context, its link checks, and how to close what it opened. */
export interface ProbeCache {
  api: APIRequestContext;
  /** the request context that asks `url` with what `links` asks it with */
  apiFor: (url: string) => Promise<APIRequestContext>;
  links: LinkStatusCache;
  dispose?: () => Promise<void>;
}

/** Everything one `executeRun` shares between its passes, its admissions and its end: the plan, the deps and what the run has collected. */
export interface RunSession {
  plan: RunPlan;
  deps: RunDeps;
  browser: Browser;
  /** the probe cache of each auth state, by key (`run-probes.ts`) */
  caches: Map<string, Promise<ProbeCache>>;
  pages: PageResult[];
  findings: RunOutcome['findings'];
  /** What each page of the run said for `CheckPlugin.runRules`; a page that was not read is here with nothing said. */
  pageFacts: PageShowed[];
  // Run-level warnings (origin moves, skipped links, round notes) in the order they are produced; the warnings of the
  // passes are collected apart and merged into a fixed order at the end (D203).
  warnings: string[];
  passWarnings: PassWarning[];
  flowResults: FlowResult[];
  judgments: Judgment[];
  judgeInputs: JudgeInput[];
  /** by spec id: why the judge of the run made no verdict, as its flow pass reports it (D474) */
  judgeReasons: Map<string, JudgeInput['reason']>;
  // Pathnames (masked) that crawl admission did not request: a destructive link, or a probe that stopped at a destructive
  // hop. The pages' own `skippedPaths` join them in the outcome (D304).
  skippedByAdmission: Set<string>;
  // Pathnames (masked) a crawl did not visit because an exclude glob matched: a link the page pass dropped (`runJob`) or
  // one admission refused. A path the safety list skipped is left out of the outcome's list.
  excludedByAdmission: Set<string>;
  // The pathnames (masked) of pages that were asked for and that a redirect or a script took to a page `exclude` names (D412). They are also in `excludedByAdmission`; the report keeps them whatever their own name is.
  leftOutByRedirect: Set<string>;
  // Page passes that ended on a page `exclude` or `--exclude` names, after a script moved the page there (D412).
  movedToLeftOut: number;
  // Set when such a page pass was the one that reads the start page's links: no size of that page read any.
  droppedStartLinks?: { route: string; url: string; width: number };
  // URLs (the hash of a hash page kept, D452) that passed every admission test and were refused only because `crawl.maxPages` was reached.
  // A set, so a URL linked from many pages and rounds counts once (D309).
  refusedByLimit: Set<string>;
  /** What the site refused in a crawl with no sign-in and no `http` access (D451). */
  refusals: Refusals;
  /** The one plain GET of each address that answered the browser 405 (D570), and whether any request was told 429. */
  plainGets: Map<string, Promise<boolean>>;
  rateLimited: boolean;
  /** The links left out by their query (D438): held to count each once, never written anywhere. */
  queryLinks: Set<string>;
  /** The start URL a crawl was given, while it admits it: the query rule reads it and its redirect hops apart. */
  typedStart?: string;
  /** The address a crawl's first page was admitted at (after its redirects), for `run.startRoute`. */
  startPage?: string;
  /** The robots.txt rules of the crawl origin (D439), read after the start URL was admitted; `start` is never held to them. */
  robots?: { origin: string; start: string[]; rules: RobotsRules };
  /** The links those rules left out, each once. */
  robotsLinks: Set<string>;
  budgetExhausted: boolean;
  /** The passes whose page was not reached: each is asked for once more when the other pages are done (D633). */
  unreached: Unreached[];
  /** The addresses that were asked for again and stayed lost. */
  stayedLost: Set<string>;
  /** What the one page pass that was asked to read the app's version found (D347). */
  appVersion: RunOutcome['appVersion'];
  site: RunOutcome['site'];
  keyOwners: Map<string, string>;
  /** The origins that carry the http options (D154): a page of a spec that names another site's URL gets none. */
  trustedOrigins: Set<string>;
  // The origins a crawl moved away from (D145, D179): a link to one of them is the same app, so it is mapped onto the
  // crawl origin instead of being dropped as another origin.
  movedFrom: Set<string>;
  // Whether `http` holds a header or a credential that a crawl must not hand to an origin it only passed through (D198).
  hasAccess: boolean;
  refreshNotes: Set<string>;
  // Progress: one `deps.log.info` line per finished pass, numbered out of the passes scheduled so far (a crawl adds
  // a round of passes at a time).
  scheduled: number;
  finished: number;
}

export function createSession(plan: RunPlan, deps: RunDeps, browser: Browser): RunSession {
  return {
    plan,
    deps,
    browser,
    caches: new Map(),
    pages: [],
    findings: [],
    pageFacts: [],
    warnings: [],
    passWarnings: [],
    flowResults: [],
    judgments: [],
    judgeInputs: [],
    judgeReasons: new Map(),
    skippedByAdmission: new Set(),
    excludedByAdmission: new Set(),
    leftOutByRedirect: new Set(),
    movedToLeftOut: 0,
    refusedByLimit: new Set(),
    refusals: newRefusals(),
    plainGets: new Map(),
    rateLimited: false,
    queryLinks: new Set(),
    robotsLinks: new Set(),
    budgetExhausted: false,
    unreached: [],
    stayedLost: new Set(),
    appVersion: undefined,
    site: undefined,
    keyOwners: new Map(),
    trustedOrigins: new Set([new URL(plan.baseURL).origin]),
    movedFrom: new Set(),
    hasAccess: Object.keys(plan.http?.headers ?? {}).length > 0 || plan.http?.credentials !== undefined || addressWithPassword(plan) !== undefined,
    refreshNotes: new Set(),
    scheduled: 0,
    finished: 0,
  };
}

// Page keys name evidence files. Several URLs can share one route (a dynamic route), so the first URL
// keeps the plain key and every other one gets a short hash of its URL, in job-creation order.
export function keyFor(s: RunSession, route: string, url: string, width: number): string {
  const base = pageKey(route, url, 0).slice(0, -2);
  const owner = s.keyOwners.get(base);
  if (owner === undefined) s.keyOwners.set(base, url);
  const unique = owner === undefined || owner === url ? base : `${base}-v${createHash('sha1').update(url).digest('hex').slice(0, 6)}`;
  return `${unique}@${width}`;
}

// The never-visit list of a crawl: the built-in and configured exclude globs (D304 (5)).
export function isExcludedPath(s: RunSession, pathname: string): boolean {
  return matchesExcludeGlobs([...DEFAULT_EXCLUDES, ...s.plan.excludes, ...(s.plan.crawl?.excludes ?? [])], pathname);
}

// Whether `exclude` or `--exclude` names the page (D412).
export function isLeftOut(s: RunSession, pathname: string): boolean {
  return matchesExcludeGlobs(s.plan.leftOut ?? [], pathname);
}

/** Records that the page asked for at `requested` (masked) was left out, because where it leads is a page `exclude` names (D412). */
export function recordLeftOutByRedirect(s: RunSession, requested: string): void {
  s.excludedByAdmission.add(requested);
  s.leftOutByRedirect.add(requested);
}

/**
 * Whether `url`, or the query inside its hash, carries a parameter `crawl.excludeQuery` names; the link is then counted as
 * left out (D438). While the start address is admitted, its plain query and that of its redirect hops is not judged, and a
 * query inside a hash only for a visit that carries credentials (`signedIn`) and is not the one the user typed.
 */
export function leftOutByQuery(s: RunSession, url: URL, signedIn = s.hasAccess): boolean {
  const listed = s.plan.excludeQuery ?? [];
  const typed = s.typedStart;
  const byQuery = typed === undefined && hasListedQuery(url, listed);
  const judgesHash = typed === undefined || (signedIn && hashQueryUrl(url)?.search !== hashQueryUrl(new URL(typed))?.search);
  if (!byQuery && !(judgesHash && hashQueryListed(url, listed))) return false;
  s.queryLinks.add(url.href);
  return true;
}

/** Whether the robots.txt of the crawl origin disallows `url`; the link is then counted as left out (D439). */
export function leftOutByRobots(s: RunSession, url: URL): boolean {
  if (s.robots?.origin !== url.origin || s.robots.start.includes(url.href) || s.robots.rules.allows(url)) return false;
  s.robotsLinks.add(url.href);
  return true;
}

// A probe that carries credentials stops before a logout or delete address and, in a crawl, before an excluded one, the first URL and every hop (D352).
export function skipHop(s: RunSession, url: URL): boolean {
  const named = addressPaths(url).some((path) => isLeftOut(s, path) || (s.plan.mode === 'crawl' && isExcludedPath(s, path)));
  return destructiveRoute(url) !== undefined || named || leftOutByQuery(s, url, true) || leftOutByRobots(s, url);
}

// What the messages of a crawl call the lists that left a page out.
export const excludeListsOf = (s: RunSession): string =>
  (s.plan.leftOut?.length ?? 0) > 0 ? 'a built-in exclude, exclude, --exclude or crawl.exclude' : 'a built-in exclude or crawl.exclude';

// The http options (D154) belong to the app under test: a page of a spec that names another site's URL gets none.
export function httpFor(s: RunSession, url: string): HttpOptions | undefined {
  return s.plan.http !== undefined && s.trustedOrigins.has(new URL(url).origin) ? s.plan.http : undefined;
}

/**
 * The address of the run that holds a password, if one does: the base address, or the start URL of a crawl, whose base
 * address the CLI cuts to its origin.
 */
export const addressWithPassword = (plan: Pick<RunPlan, 'baseURL' | 'crawl'>): string | undefined => [plan.baseURL, plan.crawl?.startURL].find(addressHasUserInfo);

// Whether the pages of `url` get a credential: a header or a password from `http` (the test `sendAccessTo` makes before it
// sends them), or a password in an address of the run (D455).
export function sendsAccessTo(s: RunSession, url: string): boolean {
  if (addressHasUserInfo(url) || (addressWithPassword(s.plan) !== undefined && s.trustedOrigins.has(new URL(url).origin))) return true;
  const http = httpFor(s, url);
  return http !== undefined && (Object.keys(http.headers ?? {}).length > 0 || http.credentials !== undefined);
}
