import { createHash } from 'node:crypto';
import { chromium, request as pwRequest, type APIRequestContext, type Browser } from 'playwright';
import {
  ConfigError,
  resolveSpecUrl,
  matchesExcludeGlobs,
  routeMatches,
  CHECK_KEYS,
  DEFAULT_LOGIN_PATHS,
  DEFAULT_PERF,
  type ChecksConfig,
  type HttpOptions,
  type Spec,
} from '@smokejumper/spec';
import { lookedOf } from './coverage';
import { isDestructivePath, maskPath } from './destructive-paths';
import { InfraError, RunInterruptedError } from './errors';
import { apiContextOptions, httpContextOptions } from './http-access';
import { createLinkStatusCache } from './link-status';
import { runFlowPass } from './flow-pass';
import { classifyLanding, isSameSiteMove } from './landing';
import { DEFAULT_EXCLUDES, runPagePass, type PagePassResult } from './page-pass';
import { pageKey } from './page-key';
import { pageLimitSentence } from './page-limit';
import { redactText } from './redact';
import { mergePassWarnings, STALL_WARNING_PREFIX, type PassWarning } from './pass-warnings';
import type { Evidence, FlowResult, JudgeInput, Judgment, LinkStatus, LinkStatusCache, PageResult, RunDeps, RunEvent, RunOutcome, RunPlan } from './types';

/** How many times a crawl start URL may change origin (scheme or `www.`) before the crawl refuses it (D179). */
const MAX_ORIGIN_MOVES = 3;

interface Job {
  route: string;
  url: string;
  width: number;
  spec?: Spec;
  discover: boolean;
  /** the widest viewport of this page: only the JavaScript coverage of `unused-js` runs only there; the other audits and the budgets run at every viewport */
  widest: boolean;
  key: string;
  /** Set on exactly one job of a run, the first one scheduled: its page pass reads the app's version (D347). */
  readAppVersion?: boolean;
}

function normalizeUrl(raw: string, base?: string): string {
  const u = new URL(raw, base);
  u.hash = '';
  return u.href; // a trailing slash is kept: some servers serve /dir/ and 404 /dir
}

function specForPath(specs: Spec[], pathname: string): Spec | undefined {
  return (
    specs.find((s) => s.frontmatter.route === pathname) ?? specs.find((s) => routeMatches(s.frontmatter.route, pathname))
  );
}

const BUDGET_TARGET = /^budget:(.+)$/;

/**
 * The spec line a finding's evidence points at: the suppression that matched it, else (a budget finding, target
 * `budget:<key>`) the line of that budget, else the route.
 */
function specLineFor(spec: Spec, checkId: string, patternUsed: string | undefined, target: string): number | undefined {
  if (patternUsed !== undefined && checkId in CHECK_KEYS) {
    const kind = CHECK_KEYS[checkId as keyof ChecksConfig];
    const list = (spec.frontmatter.checks as Record<string, Record<string, Array<{ pattern: string }>> | undefined>)[checkId]?.[kind] ?? [];
    const i = list.findIndex((s) => s.pattern === patternUsed);
    const line = i >= 0 ? spec.lines[`checks.${checkId}.${kind}.${i}`] : undefined;
    if (line !== undefined) return line;
  }
  const budgetKey = checkId === 'perf' ? BUDGET_TARGET.exec(target)?.[1] : undefined;
  const budgetLine = budgetKey === undefined ? undefined : spec.lines[`budgets.${budgetKey}`];
  return budgetLine ?? spec.lines.route;
}

export async function executeRun(plan: RunPlan, deps: RunDeps): Promise<RunOutcome> {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const browser: Browser = deps.browser ?? (await chromium.launch({ headless: true }));
  const caches = new Map<string, Promise<{ api: APIRequestContext; links: LinkStatusCache; dispose?: () => Promise<void> }>>();
  const pages: PageResult[] = [];
  const findings: RunOutcome['findings'] = [];
  // Run-level warnings (origin moves, skipped links, round notes) in the order they are produced; the warnings of the
  // passes are collected apart and merged into a fixed order at the end (D203).
  const warnings: string[] = [];
  const passWarnings: PassWarning[] = [];
  const flowResults: FlowResult[] = [];
  const judgments: Judgment[] = [];
  const judgeInputs: JudgeInput[] = [];
  // Pathnames (masked) that crawl admission did not request: a destructive link, or a probe that stopped at a destructive
  // hop. The pages' own `skippedPaths` join them in the outcome (D304).
  const skippedByAdmission = new Set<string>();
  // Pathnames (masked) a crawl did not visit because an exclude glob matched: a link the page pass dropped (`runJob`) or
  // one admission refused. A path the safety list skipped is left out of the outcome's list.
  const excludedByAdmission = new Set<string>();
  // URLs (hash removed) that passed every admission test and were refused only because `crawl.maxPages` was reached.
  // A set, so a URL linked from many pages and rounds counts once (D309).
  const refusedByLimit = new Set<string>();
  let budgetExhausted = false;
  /** What the one page pass that was asked to read the app's version found (D347). */
  let appVersion: RunOutcome['appVersion'];
  const keyOwners = new Map<string, string>();
  // Page keys name evidence files. Several URLs can share one route (a dynamic route), so the first URL
  // keeps the plain key and every other one gets a short hash of its URL, in job-creation order.
  const keyFor = (route: string, url: string, width: number): string => {
    const base = pageKey(route, url, 0).slice(0, -2);
    const owner = keyOwners.get(base);
    if (owner === undefined) keyOwners.set(base, url);
    const unique = owner === undefined || owner === url ? base : `${base}-v${createHash('sha1').update(url).digest('hex').slice(0, 6)}`;
    return `${unique}@${width}`;
  };

  // The never-visit list of a crawl: the built-in and configured exclude globs (D304 (5)).
  const isExcludedPath = (pathname: string): boolean =>
    matchesExcludeGlobs([...DEFAULT_EXCLUDES, ...plan.excludes, ...(plan.crawl?.excludes ?? [])], pathname);
  // A probe that carries credentials stops before a logout or delete path and, in a crawl, before an excluded one, the first URL and every hop (D352).
  const skipHop = (url: URL): boolean => isDestructivePath(url.pathname) || (plan.mode === 'crawl' && isExcludedPath(url.pathname));

  /**
   * The probe cache of an auth state (`name`) or of none. `skipDestructive` makes a cache that has no sign-in of its own
   * keep from a logout or delete path as well: a link found on a signed-in page is probed so, whoever it belongs to.
   */
  const authFor = (name: string | undefined, skipDestructiveHops = false) => {
    const key = `${name ?? 'none'}${name === undefined && skipDestructiveHops ? '#guarded' : ''}`;
    let p = caches.get(key);
    if (!p) {
      p = (async () => {
        let storageState: string | undefined;
        if (name !== undefined) {
          if (!deps.auth) throw new InfraError(`spec requires auth state "${name}" but no auth provider was given`);
          storageState = await deps.auth.storageStatePath(name);
        }
        // Probes of the app under test carry the http options; a probe of any other origin (a spec page on another
        // site, D154) goes through a context that has none, so a secret never reaches it.
        const plain = await pwRequest.newContext({ ...(storageState ? { storageState } : {}), ...httpContextOptions(plan.http) });
        // A cache that carries credentials never requests a logout or delete path, nor a redirect hop into one: a saved
        // sign-in (the state file is in `plain`, so the `without` cache below carries cookies too) or the http access of a
        // `secured` cache. Only a cache with neither keeps its 0.2 requests.
        const guardOptions = name !== undefined || skipDestructiveHops ? { skip: skipHop } : {};
        // With no header and no credential there is nothing to keep from another origin: one context serves them all.
        if (!hasAccess) return { api: plain, links: createLinkStatusCache(plain, guardOptions) };
        // One context per trusted origin: its Basic credentials are tied to that origin, so a crawl that moves to
        // `www.` or `https` needs its own (F9). The origin of `baseURL` is made now, so a failure ends the run here;
        // another trusted origin is made when its first probe asks.
        const secured = new Map<string, Promise<{ context: APIRequestContext; cache: LinkStatusCache }>>();
        const securedFor = (origin: string) => {
          let entry = secured.get(origin);
          if (!entry) {
            entry = pwRequest
              .newContext({ ...(storageState ? { storageState } : {}), ...apiContextOptions(plan.http, origin) })
              .then((context) => ({ context, cache: createLinkStatusCache(context, { skip: skipHop }) }));
            secured.set(origin, entry);
          }
          return entry;
        };
        try {
          await securedFor(new URL(plan.baseURL).origin);
        } catch (e) {
          await plain.dispose();
          throw e;
        }
        const without = createLinkStatusCache(plain, guardOptions);
        const links: LinkStatusCache = {
          check: async (url) => {
            // a URL that does not parse goes to the plain probe, which answers it as a failed request (F19)
            let origin: string | undefined;
            try {
              origin = new URL(url).origin;
            } catch {
              origin = undefined;
            }
            if (origin === undefined || !trustedOrigins.has(origin)) return without.check(url);
            return (await securedFor(origin)).cache.check(url);
          },
        };
        return {
          api: plain,
          links,
          dispose: async () => {
            await plain.dispose();
            for (const entry of secured.values()) {
              try {
                await (await entry).context.dispose();
              } catch {
                // creation failed earlier
              }
            }
          },
        };
      })();
      caches.set(key, p);
    }
    return p;
  };

  // The http options (D154) belong to the app under test: a page of a spec that names another site's URL gets none.
  const trustedOrigins = new Set([new URL(plan.baseURL).origin]);
  const httpFor = (url: string): HttpOptions | undefined =>
    plan.http !== undefined && trustedOrigins.has(new URL(url).origin) ? plan.http : undefined;
  // Whether the pages of `url` get a header or a credential from `http`: the test `sendAccessTo` makes before it sends them.
  const sendsAccessTo = (url: string): boolean => {
    const http = httpFor(url);
    return http !== undefined && (Object.keys(http.headers ?? {}).length > 0 || http.credentials !== undefined);
  };
  // The origins a crawl moved away from (D145, D179): a link to one of them is the same app, so it is mapped onto the
  // crawl origin instead of being dropped as another origin.
  const movedFrom = new Set<string>();
  // Whether `http` holds a header or a credential that a crawl must not hand to an origin it only passed through (D198).
  const hasAccess = Object.keys(plan.http?.headers ?? {}).length > 0 || plan.http?.credentials !== undefined;

  const refreshNotes = new Set<string>();
  /**
   * A page of a spec with `auth` was sent to the login page: sign in again with the state's setup script (once per
   * run, however many pages ask) and return the new state file, or null when that is not possible (D141).
   */
  async function refreshAuth(authName: string, route: string): Promise<string | null> {
    if (!deps.auth?.refresh) return null;
    try {
      const path = await deps.auth.refresh(authName);
      if (path !== null) refreshNotes.add(`auth state "${authName}" looked expired (${route} was sent to the login page); setup ran again`);
      return path;
    } catch (e) {
      // a setup script that is missing or has no default function is the config error it is when the state file is
      // absent (exit 2 with the partial report), not a note that lets every page gate
      if (e instanceof ConfigError) throw e;
      refreshNotes.add(`auth state "${authName}" could not be refreshed: ${(e as Error).message.split('\n')[0]}`);
      return null;
    }
  }
  const sentToLogin = (found: RunOutcome['findings'] | PagePassResult['findings']): boolean =>
    found.some((f) => f.checkId === 'page' && f.target === 'redirected-to-login');
  /**
   * The spec's auth state when it has no `setup` script, so only `auth from-chrome` or `login` can renew it: a login
   * redirect then names the command. Not told from `refresh()` returning null, which also means "this run made the state".
   */
  const byHandState = (authName: string | undefined): string | undefined =>
    authName !== undefined && deps.auth?.hasSetup?.(authName) === false ? authName : undefined;

  // Progress: one `deps.log.info` line per finished pass, numbered out of the passes scheduled so far (a crawl adds
  // a round of passes at a time). A pass's warnings stream through `deps.log.debug`, so `--verbose` shows them as
  // they happen; the warning of a stalled page goes through `deps.log.warn`.
  let scheduled = 0;
  let finished = 0;
  // Beside each line, `deps.onEvent` gets a typed event (D341). The strings stay the log's own; a listener that throws is ignored.
  const emit = (event: RunEvent): void => {
    try {
      deps.onEvent?.(event);
    } catch {
      // a listener never stops a run
    }
  };
  interface PassId {
    label: string;
    route: string;
    /** Redacted. */
    url: string;
    width: number;
    kind: 'page' | 'flows';
  }
  const startPass = (pass: PassId): void => emit({ type: 'pass-start', ...pass, scheduled });
  const reportProgress = (pass: PassId, outcome: { findings: Array<{ checkId: string }>; warnings: string[]; startedAt: number } | 'skipped'): void => {
    const { label } = pass;
    finished++;
    const counter = `[${finished}/${scheduled}] ${label}`;
    if (outcome === 'skipped') {
      deps.log.info(`${counter} skipped (time budget)`);
      emit({ type: 'pass-end', ...pass, outcome: 'skipped', findings: 0, durationMs: 0, finished, scheduled });
      return;
    }
    // a page that stalled makes the run exit 3: its warning shows without `--verbose` (D291)
    for (const w of outcome.warnings) {
      if (w.startsWith(STALL_WARNING_PREFIX)) deps.log.warn(`${label}: ${w}`);
      else deps.log.debug(`${label}: ${w}`);
    }
    const count = outcome.findings.length;
    const elapsed = Date.now() - outcome.startedAt;
    deps.log.info(`${counter} ${count} ${count === 1 ? 'finding' : 'findings'} ${(elapsed / 1000).toFixed(1)}s`);
    const passOutcome = outcome.findings.some((f) => f.checkId === 'page') ? 'not-loaded' : count > 0 ? 'findings' : 'ok';
    emit({ type: 'pass-end', ...pass, outcome: passOutcome, findings: count, durationMs: elapsed, finished, scheduled });
  };

  /**
   * The page of a pass in a progress line. A crawl visits `/p/1` and `/p/2` of one route `/p/:id`, so there it names the
   * path and query when they differ from the route; a run keeps the route. Redacted like every URL in the report (D178).
   */
  const passLabel = (job: Job): string => {
    if (plan.mode !== 'crawl') return `${job.route}@${job.width}`;
    const url = new URL(job.url);
    return `${redactText(url.pathname + url.search)}@${job.width}`;
  };

  /** `links` are the page's same-origin links when the job discovers; `guarded` is true when the pass carried credentials. */
  async function runJob(job: Job): Promise<{ links: string[]; guarded: boolean }> {
    const id: PassId = { label: passLabel(job), route: job.route, url: redactText(job.url), width: job.width, kind: 'page' };
    if (Date.now() >= plan.deadline) {
      budgetExhausted = true;
      pages.push({ route: job.route, url: job.url, viewport: job.width, kind: 'page', status: null, durationMs: 0, metrics: {}, skipped: 'time', ...(job.spec ? { specId: job.spec.id } : {}) });
      reportProgress(id, 'skipped');
      return { links: [], guarded: false };
    }
    startPass(id);
    const startedAt = Date.now();
    const authName = job.spec?.frontmatter.auth ?? plan.crawl?.auth;
    const { links } = await authFor(authName);
    const storageState = authName !== undefined && deps.auth ? await deps.auth.storageStatePath(authName) : undefined;
    const signInAgain = byHandState(authName);
    const key = job.key;
    const pass = (state: string | undefined) =>
      runPagePass({
        ...(signInAgain !== undefined ? { signInAgain } : {}),
        browser,
        route: job.route,
        url: job.url,
        width: job.width,
        checks: deps.checks,
        ...(job.spec ? { checksConfig: job.spec.frontmatter.checks } : {}),
        ...(state ? { storageState: state } : {}),
        ...(plan.loginPaths ? { loginPaths: plan.loginPaths } : {}),
        ...(httpFor(job.url) ? { http: httpFor(job.url) } : {}),
        ...(plan.apiOrigins ? { apiOrigins: plan.apiOrigins } : {}),
        ...(movedFrom.size > 0 ? { linkOrigins: [...movedFrom] } : {}),
        crawl: plan.mode === 'crawl',
        // the crawl's own sign-in does not turn on "redirected elsewhere": a single-page app's client redirect is not a failure
        ...(plan.mode === 'crawl' ? { signedInBySpec: job.spec?.frontmatter.auth !== undefined } : {}),
        fullPage: plan.capture?.fullPage === true,
        ...(job.readAppVersion === true ? { readAppVersion: true } : {}),
        perf: {
          thresholds: plan.perf?.thresholds ?? DEFAULT_PERF,
          widest: job.widest,
          ...(job.spec?.frontmatter.budgets ? { budgets: job.spec.frontmatter.budgets } : {}),
          ...(plan.perf?.gateBudgets === true ? { gateBudgets: true } : {}),
          ...(plan.perf?.longRequests ? { longRequests: plan.perf.longRequests } : {}),
        },
        ...(plan.security ? { security: plan.security } : {}),
        devServer: plan.devServer,
        links,
        // a pass with a saved sign-in, or one that sends http access, never requests a logout or delete path
        ...(state !== undefined || sendsAccessTo(job.url) ? { guardDestructive: true } : {}),
        // a page a crawl found was asked by hand at admission, with these credentials; a spec page was not (F4, D352)
        ...(plan.mode === 'crawl' && job.spec === undefined ? { preLoadProbe: false } : {}),
        excludes: plan.excludes,
        runDir: plan.runDir,
        key,
      });
    let result = await pass(storageState);
    if (authName !== undefined && sentToLogin(result.findings)) {
      const fresh = await refreshAuth(authName, job.route);
      if (fresh) result = await pass(fresh);
    }
    const page: PageResult = job.spec ? { ...result.page, specId: job.spec.id } : result.page;
    pages.push(page);
    if (job.readAppVersion === true && result.appVersion) appVersion = result.appVersion;
    for (const message of result.warnings) passWarnings.push({ route: job.route, kind: 'page', width: job.width, message });
    for (const f of result.findings) {
      const evidence: Evidence = { ...f.evidence };
      const out = { ...f, evidence } as RunOutcome['findings'][number];
      if (job.spec) {
        out.specId = job.spec.id;
        evidence.specFile = job.spec.relFile;
        const line = specLineFor(job.spec, f.checkId, f.suppressedBy?.pattern, f.target);
        if (line !== undefined) evidence.specLine = line;
      }
      findings.push(out);
    }
    reportProgress(id, { findings: result.findings, warnings: result.warnings, startedAt });
    // a link an exclude glob dropped never reaches admission: a crawl names it here (D304)
    if (job.discover) for (const p of result.excludedPaths ?? []) excludedByAdmission.add(p);
    return { links: job.discover ? result.links : [], guarded: storageState !== undefined || sendsAccessTo(job.url) };
  }

  async function runFlowJob(spec: Spec, width: number, key: string): Promise<void> {
    const route = spec.frontmatter.route;
    const url = resolveSpecUrl(plan.baseURL, spec.frontmatter.url ?? route);
    const id: PassId = { label: `${route}@${width}:flows`, route, url: redactText(url), width, kind: 'flows' };
    if (Date.now() >= plan.deadline) {
      budgetExhausted = true;
      pages.push({ route, url, viewport: width, specId: spec.id, kind: 'flows', status: null, durationMs: 0, metrics: {}, skipped: 'time' });
      reportProgress(id, 'skipped');
      return;
    }
    startPass(id);
    const startedAt = Date.now();
    const authName = spec.frontmatter.auth;
    const { links } = await authFor(authName);
    const storageState = authName !== undefined && deps.auth ? await deps.auth.storageStatePath(authName) : undefined;
    const signInAgain = byHandState(authName);
    const pass = (state: string | undefined) =>
      runFlowPass({
        ...(signInAgain !== undefined ? { signInAgain } : {}),
        browser,
        spec,
        baseURL: plan.baseURL,
        width,
        checks: deps.checks.filter((c) => c.listener),
        checksConfig: spec.frontmatter.checks,
        ...(state ? { storageState: state } : {}),
        ...(plan.loginPaths ? { loginPaths: plan.loginPaths } : {}),
        ...(httpFor(url) ? { http: httpFor(url) } : {}),
        ...(plan.apiOrigins ? { apiOrigins: plan.apiOrigins } : {}),
        devServer: plan.devServer,
        links,
        ...(state !== undefined || sendsAccessTo(url) ? { guardDestructive: true } : {}),
        excludes: plan.excludes,
        runDir: plan.runDir,
        key,
        flows: deps.flows as NonNullable<RunDeps['flows']>,
        ...(deps.judge ? { judge: deps.judge } : {}),
        ...(deps.captureJudgeInputs ? { captureJudgeInputs: true } : {}),
      });
    let result = await pass(storageState);
    if (authName !== undefined && sentToLogin(result.findings)) {
      const fresh = await refreshAuth(authName, route);
      if (fresh) result = await pass(fresh);
    }
    pages.push(result.page);
    flowResults.push(...result.flows);
    judgments.push(...result.judgments);
    judgeInputs.push(...result.judgeInputs);
    for (const message of result.warnings) passWarnings.push({ route, kind: 'flows', width, message });
    for (const f of result.findings) {
      const evidence: Evidence = { ...f.evidence, specFile: spec.relFile };
      const line = specLineFor(spec, f.checkId, f.suppressedBy?.pattern, f.target);
      if (line !== undefined) evidence.specLine = line;
      findings.push({ ...f, evidence });
    }
    reportProgress(id, { findings: result.findings, warnings: result.warnings, startedAt });
  }

  /**
   * Runs `fn` over `items` with `size` workers. After the first error no worker takes a new item, the items
   * already running finish (their results are kept), and then the error is thrown as a `PoolFailure`.
   */
  async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    let failure: PoolFailure | undefined;
    const worker = async (): Promise<void> => {
      for (let i = next++; i < items.length && failure === undefined; i = next++) {
        try {
          await fn(items[i] as T);
        } catch (e) {
          failure ??= new PoolFailure(e);
          return;
        }
      }
    };
    await Promise.allSettled(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, worker));
    if (failure) throw failure;
  }

  let crash: PoolFailure | undefined;
  try {
    if (plan.mode === 'run') {
      const jobs: Job[] = plan.targets.flatMap((t) =>
        t.viewports.map((width): Job => ({
          route: t.spec.frontmatter.route,
          url: resolveSpecUrl(plan.baseURL, t.url),
          width,
          spec: t.spec,
          discover: false,
          widest: width === Math.max(...t.viewports),
          key: keyFor(t.spec.frontmatter.route, resolveSpecUrl(plan.baseURL, t.url), width),
        })),
      );
      // the first page job scheduled: the first target at its first width
      if (jobs[0]) jobs[0].readAppVersion = true;
      const flowJobs = deps.flows
        ? plan.targets
            .filter((t) => t.spec.frontmatter.flows.length > 0)
            .map((t) => {
              const width = t.flowViewport ?? Math.max(...t.viewports);
              return { spec: t.spec, width, key: `${keyFor(t.spec.frontmatter.route, resolveSpecUrl(plan.baseURL, t.url), width)}-flows` };
            })
        : [];
      const work: Array<() => Promise<void>> = [
        ...jobs.map((job) => async () => void (await runJob(job))),
        ...flowJobs.map((f) => () => runFlowJob(f.spec, f.width, f.key)),
      ];
      scheduled = work.length;
      await pool(work, plan.concurrency, (w) => w());
      // A spec with invariants and no flows has no flow pass, so nothing reloads and judges it. With no model, its
      // judge input is what its widest page pass saw: the same page, no extra browser work (D236). That pass saved a
      // snapshot only when the page landed on the app origin and not on the login page (D232, D141).
      if (deps.captureJudgeInputs && !deps.judge) {
        for (const t of plan.targets) {
          if (t.spec.frontmatter.invariants.length === 0 || t.spec.frontmatter.flows.length > 0 || t.viewports.length === 0) continue;
          const width = Math.max(...t.viewports);
          const url = resolveSpecUrl(plan.baseURL, t.url);
          const seen = pages.find((p) => p.kind === 'page' && p.specId === t.spec.id && p.viewport === width && p.url === url);
          if (!seen?.screenshot || !seen.snapshot) continue;
          judgeInputs.push({ specId: t.spec.id, route: t.spec.frontmatter.route, url, viewport: width, screenshot: seen.screenshot, snapshot: seen.snapshot, reason: 'no model' });
        }
      }
    } else {
      const crawl = plan.crawl;
      if (!crawl) throw new InfraError('crawl mode needs plan.crawl');
      const startURL = normalizeUrl(crawl.startURL);
      let origin = new URL(startURL).origin;
      trustedOrigins.add(origin);
      const widest = Math.max(...crawl.viewports);
      const visited = new Set<string>();

      const isExcluded = isExcludedPath;

      /**
       * A probe that carries the session stopped before `stopped`, a hop on the safety list or an excluded path, and
       * requested nothing there. A start URL has nothing to crawl (an `InfraError`); a link is not visited and is named:
       * the safety list for a logout or delete path (it wins when both match), `excludedPaths` and one warning otherwise.
       */
      const refuseStoppedHop = (stopped: URL, url: string, isStart: boolean): null => {
        const masked = maskPath(stopped.pathname);
        if (isDestructivePath(stopped.pathname)) {
          if (isStart) throw new InfraError(`cannot crawl ${url}: it redirects to ${masked}, which a signed-in run never requests (logout and delete paths are skipped)`);
          skippedByAdmission.add(masked);
          return null;
        }
        if (isStart) throw new InfraError(`cannot crawl ${url}: it redirects to ${masked}, which is excluded (a built-in exclude or crawl.exclude), so no page would be visited`);
        // the path only: a query can carry a credential; both paths masked, a token can sit in either (D304)
        const where = new URL(url);
        const note = `link ${where.origin}${maskPath(where.pathname)} redirects to the excluded path ${masked}; not visited`;
        if (!warnings.includes(note)) warnings.push(note);
        excludedByAdmission.add(masked);
        return null;
      };

      /**
       * What a re-probe of `admitted` found, when it did not end on `admitted` itself: it could not finish, left the origin,
       * or landed on another URL (the login page, another path, a different query). Null when it ended on the landing. Origins
       * and paths only, the paths masked: the server chose them, and an identity provider's address carries state (F13, D178).
       */
      const reprobeBounce = (again: LinkStatus, admitted: string): string | null => {
        if (again.status === null) {
          const masked = `${new URL(admitted).origin}${maskPath(new URL(admitted).pathname)}`;
          return `cannot be followed to its end (${(again.error ?? 'network error').split(admitted).join(masked)})`;
        }
        const to = normalizeUrl(again.finalUrl ?? admitted);
        if (again.leftOrigin !== true && to === admitted) return null;
        const problem = classifyLanding(admitted, to, { loginPaths: plan.loginPaths ?? DEFAULT_LOGIN_PATHS, signedIn: true });
        if (again.leftOrigin === true || problem === 'redirected-offsite') return `redirects to another origin (${new URL(to).origin})`;
        const where = maskPath(new URL(to).pathname);
        return problem === 'redirected-to-login' ? `redirects to the login page (${where})` : `redirects to ${where}`;
      };

      const admit = async (link: string, isStart: boolean, foundOnGuardedPage = false): Promise<string | null> => {
        // A link that names an origin the crawl moved away from is the same page on the current origin; any other
        // origin is dropped below and never probed (R6).
        const linkURL = new URL(link);
        const url = linkURL.origin !== origin && movedFrom.has(linkURL.origin) ? normalizeUrl(linkURL.pathname + linkURL.search, origin) : link;
        if (new URL(url).origin !== origin) {
          const note = `link to another origin ${url} not probed or visited`;
          if (!warnings.includes(note)) warnings.push(note);
          return null;
        }
        const pathname = new URL(url).pathname;
        const spec = specForPath(plan.specs, pathname);
        const { links } = await authFor(spec?.frontmatter.auth ?? crawl.auth, foundOnGuardedPage);
        // A link is probed and visited with the sign-in of its own spec or the crawl's, or the http access of the crawl's
        // origin: when it carries credentials a logout or delete path is not requested, as in the page pass that found
        // the link. A link found on a page that carried credentials is held to the same rule: its own probe may send
        // none, yet the run does not request `/bye` to `/logout` for the signed-in page that links to it.
        const guarded = foundOnGuardedPage || spec?.frontmatter.auth !== undefined || crawl.auth !== undefined || (hasAccess && trustedOrigins.has(origin));
        const destructive = guarded && isDestructivePath(pathname);
        if (destructive && !isStart) {
          skippedByAdmission.add(maskPath(pathname));
          return null;
        }
        if (isExcluded(pathname)) {
          if (isStart) {
            // a crawl that starts on an excluded path would visit nothing and read as a pass
            throw new InfraError(`cannot crawl ${url}: the start path ${maskPath(pathname)} is excluded (a built-in exclude or crawl.exclude), so no page would be visited`);
          }
          excludedByAdmission.add(maskPath(pathname));
          return null;
        }
        if (destructive) {
          throw new InfraError(`cannot crawl ${url}: the start path ${maskPath(pathname)} is a logout or delete path, which a signed-in run never requests`);
        }
        let res = await links.check(url);
        // A start URL that the probe saw leave its origin: another scheme or a `www.` change of the same site moves the
        // crawl origin there and probes again from it, until the landing origin is stable (at most MAX_ORIGIN_MOVES
        // moves, each a same-site move): `http://a.com` to `https://a.com` to `https://www.a.com` is one chain (D145,
        // D179). Anywhere else is an error, not an empty crawl.
        // `http.headers` and `http.credentials` go to the origin the user typed and to the one the start URL finally
        // lands on, never to a hop it passes through and never to an origin reached by a downgrade from https to http
        // (D198). So a moved-to origin is probed without them first: a further move shows it was a hop, and no further
        // move shows it is the last origin, which is then trusted and probed again with them.
        let movedOrigin = false;
        let probedFrom = url;
        let moves = 0;
        let downgraded = false;
        // the origin that was trusted in this loop and probed again with access: if that probe moves on, it was a hop
        let reprobed: string | null = null;
        while (isStart) {
          const to = normalizeUrl(res.finalUrl ?? probedFrom);
          if (new URL(to).origin === origin) {
            if (downgraded || trustedOrigins.has(origin)) break;
            // trusted even when `http` holds no header: the page pass takes the TLS opt-out from the same options
            trustedOrigins.add(origin);
            if (!hasAccess) break;
            reprobed = origin;
            res = await links.check(probedFrom);
            continue;
          }
          // a hop that moves on only for an authorized request was trusted for that one re-probe (D198); it is not the
          // last origin, so it stops being trusted and no later probe or page of it carries the header (D228)
          if (reprobed === origin) {
            trustedOrigins.delete(origin);
            reprobed = null;
          }
          if (!isSameSiteMove(probedFrom, to)) {
            throw new InfraError(`cannot crawl ${url}: it redirects to ${to}, another site; start the crawl at ${to} to crawl that site`);
          }
          if (moves === MAX_ORIGIN_MOVES) {
            throw new InfraError(`cannot crawl ${url}: it changes origin more than ${MAX_ORIGIN_MOVES} times (the last redirect goes to ${to}); start the crawl at that URL`);
          }
          moves++;
          // sticky while the chain stays on http: https to http://www. to http://apex is one downgrade, not two moves
          downgraded = new URL(to).protocol === 'http:' && (downgraded || new URL(probedFrom).protocol === 'https:');
          // a saved sign-in is never sent to an origin the user did not type, and over plain http every cookie without
          // `Secure` would be in clear text: stop before the probe of the hop (D323; D198 does the same for http.headers)
          if (downgraded && (spec?.frontmatter.auth ?? crawl.auth) !== undefined) {
            throw new InfraError(
              `cannot crawl ${url}: it redirects to ${new URL(to).origin}, over plain http, and a saved sign-in is not sent after a downgrade from https to http; check the address, or start the crawl at the https address`,
            );
          }
          movedFrom.add(origin);
          origin = new URL(to).origin;
          movedOrigin = true;
          warnings.push(`crawl origin moved to ${origin}`);
          probedFrom = to;
          res = await links.check(to);
        }
        if (downgraded) {
          warnings.push(
            // an origin the user typed stays trusted even when a chain comes back to it over http
            `crawl origin ${origin} was reached by a downgrade from https to http${hasAccess && !trustedOrigins.has(origin) ? '; http.headers and http.credentials are not sent to it' : ''}`,
          );
        }
        // A probe that stopped before a hop into a logout or delete path (`/bye` to `/logout`) has no body to judge, and
        // nothing was requested at that hop: a link is not visited, a start URL has nothing to crawl.
        if (res.skipped) return refuseStoppedHop(new URL(res.finalUrl ?? url), url, isStart);
        const html = (res.contentType ?? '').toLowerCase().includes('html');
        // a probe that stopped at an off-origin redirect has no body to judge; the landing checks below decide
        if (res.status === null || res.status >= 400 || (!html && res.leftOrigin !== true)) {
          if (isStart) {
            throw new InfraError(
              `cannot crawl ${url}: ${res.status === null ? (res.error ?? 'network error') : `status ${res.status}`}${html || res.status === null ? '' : ' (not HTML)'}`,
            );
          }
          return null;
        }
        const final = normalizeUrl(res.finalUrl ?? probedFrom);
        // The probe followed a redirect. For a page the spec asked for that is a problem to report, so the page is
        // kept as requested and the page pass finds the same redirect and gates (D141). Any other link is crawled
        // where it landed, or skipped when that is another origin.
        // After a move the page is judged as the requested path on the new origin, so a start that lands on the login
        // page still gates there instead of becoming the crawl's first page.
        const requested = movedOrigin ? normalizeUrl(new URL(new URL(url).pathname + new URL(url).search, origin).href) : url;
        // A spec with `auth` signs in, so a landing on another path of its origin is a problem too, as in the page pass
        // (D181): the probe carries the same saved login, and a sign-in `loginPaths` does not know must not be crawled.
        const problem = classifyLanding(requested, final, {
          loginPaths: plan.loginPaths ?? DEFAULT_LOGIN_PATHS,
          signedIn: spec?.frontmatter.auth !== undefined,
        });
        // A start URL sent to the login page is kept whether or not a spec covers it: crawling the login page as the
        // first page would read PASS for an app the crawl never got into (D173).
        const keepRequested =
          ((problem === 'redirected-offsite' || problem === 'redirected-elsewhere') && spec !== undefined) ||
          (problem === 'redirected-to-login' && (spec !== undefined || isStart));
        if (problem === 'redirected-offsite' && !keepRequested) {
          // the landing URL as origin and path only: an identity provider's carries state, nonce and client_id (D178)
          warnings.push(`cross-origin redirect from ${url} to ${new URL(final).origin}${new URL(final).pathname}; not visited`);
          return null;
        }
        const admitted = keepRequested ? normalizeUrl(requested) : final;
        // A redirect can land on a path the requested one did not name: `/bye` to `/logout` must not be visited (F27).
        const landedPath = new URL(admitted).pathname;
        // The page pass signs in with the spec of the path it is given, which is the landing's, not the requested path's:
        // a link that an anonymous page sends to a path a spec with `auth` covers would be requested with the session.
        const landedGuarded = foundOnGuardedPage || specForPath(plan.specs, landedPath)?.frontmatter.auth !== undefined || (hasAccess && trustedOrigins.has(origin));
        if (landedGuarded && isDestructivePath(landedPath)) {
          const skippedPath = maskPath(landedPath);
          if (isStart) {
            throw new InfraError(`cannot crawl ${url}: it redirects to ${skippedPath}, which a signed-in run never requests (logout and delete paths are skipped)`);
          }
          skippedByAdmission.add(skippedPath);
          return null;
        }
        // before the re-probe below: an excluded path is on the user's never-visit list, so no request goes there with the session
        if (isExcluded(landedPath)) {
          if (isStart) {
            throw new InfraError(`cannot crawl ${url}: it lands on ${maskPath(landedPath)}, which is excluded (a built-in exclude or crawl.exclude), so no page would be visited`);
          }
          // the path only: a query can carry a credential; both paths masked, a token can sit in either (D304)
          const where = new URL(url);
          const maskedLanding = maskPath(landedPath);
          // one line per link, however many pages of the round carry it
          const note = `link ${where.origin}${maskPath(where.pathname)} redirects to the excluded path ${maskedLanding}; not visited`;
          if (!warnings.includes(note)) warnings.push(note);
          excludedByAdmission.add(maskedLanding);
          return null;
        }
        // The page pass will request the landing with the landing spec's sign-in, which is not the one the probe above used
        // when the requested path has another or none: an anonymous `/go` that leads to `/account/settings` was probed
        // without the session, and the signed-in page may send the session on into a logout or delete path (a hop the
        // browser does not route). So the landing is asked again, with its own sign-in, before it is admitted (R2, D304).
        // A re-probe that cannot finish (more than 5 redirects, a timeout) admits nothing, as the first probe does (B5).
        const landingAuth = specForPath(plan.specs, landedPath)?.frontmatter.auth ?? crawl.auth;
        if (landingAuth !== undefined && landingAuth !== (spec?.frontmatter.auth ?? crawl.auth)) {
          const again = await (await authFor(landingAuth, foundOnGuardedPage)).links.check(admitted);
          if (again.skipped) return refuseStoppedHop(new URL(again.finalUrl ?? admitted), url, isStart);
          // The answer is read in full (F3, D352): a re-probe that cannot finish, leaves the origin or ends anywhere but on the
          // landing is a bounce the first probe never saw, and the page pass would follow it with the landing's session.
          const bounce = reprobeBounce(again, admitted);
          if (bounce !== null) {
            if (isStart) throw new InfraError(`cannot crawl ${url}: asked with its own sign-in, ${maskPath(landedPath)} ${bounce}`);
            // The landing was asked (with the session, so it is no "path not requested") and nothing is visited: the warning names
            // it, so a signed-in page that is never crawled is not silent (F14). It is on neither path list: the safety list holds
            // logout and delete paths, `excludedPaths` the ones an exclude glob names (B1, D354).
            const where = new URL(url);
            const note = `link ${where.origin}${maskPath(where.pathname)} not visited: asked with its own sign-in, ${maskPath(landedPath)} ${bounce}`;
            if (!warnings.includes(note)) warnings.push(note);
            return null;
          }
        }
        if (problem === 'redirected-to-login' && !keepRequested) {
          // crawled where it lands, as before (D173), but a reader of the report must be able to see the sign-in wall
          const note = `${new URL(url).pathname} was redirected to the login page (${landedPath}); the crawl checked the login page, not the page behind it`;
          if (!warnings.includes(note)) warnings.push(note);
        }
        if (visited.has(admitted)) return null;
        if (visited.size >= crawl.maxPages) {
          refusedByLimit.add(admitted);
          return null;
        }
        visited.add(admitted);
        return admitted;
      };

      let frontier: string[] = [];
      const first = await admit(startURL, true);
      if (first) frontier = [first];
      let round = 0;
      while (frontier.length > 0) {
        round++;
        deps.log.info(`round ${round}: ${frontier.length} new ${frontier.length === 1 ? 'page' : 'pages'}`);
        emit({ type: 'round', round, pages: frontier.length });
        // each link found this round, and whether a page that carried credentials linked to it
        const discovered = new Map<string, boolean>();
        const jobs: Job[] = frontier.flatMap((url) => {
          const pathname = new URL(url).pathname;
          const spec = specForPath(plan.specs, pathname);
          return crawl.viewports.map((width): Job => ({
            route: spec ? spec.frontmatter.route : pathname,
            url,
            width,
            ...(spec ? { spec } : {}),
            discover: width === widest,
            widest: width === widest,
            key: keyFor(spec ? spec.frontmatter.route : pathname, url, width),
          }));
        });
        // the first page job scheduled: the start URL at its first width
        if (round === 1 && jobs[0]) jobs[0].readAppVersion = true;
        scheduled += jobs.length;
        await pool(jobs, plan.concurrency, async (job) => {
          const found = await runJob(job);
          for (const url of found.links) discovered.set(url, found.guarded || discovered.get(url) === true);
        });
        const next: string[] = [];
        for (const url of [...discovered.keys()].sort()) {
          try {
            const admitted = await admit(url, false, discovered.get(url) === true);
            if (admitted) next.push(admitted);
          } catch (e) {
            // an auth state that fails to load here (first matched by a link of this round) must not lose the pages
            // measured so far: it stops the crawl like a job that threw, and the partial report is written (D176)
            throw new PoolFailure(e);
          }
        }
        frontier = next;
      }
      if (refusedByLimit.size > 0) warnings.push(pageLimitSentence(crawl.maxPages, refusedByLimit.size));
    }
  } catch (e) {
    if (!(e instanceof PoolFailure)) throw e;
    crash = e;
  } finally {
    for (const p of caches.values()) {
      try {
        const entry = await p;
        await (entry.dispose ? entry.dispose() : entry.api.dispose());
      } catch {
        // creation failed earlier
      }
    }
    if (!deps.browser) await browser.close();
  }

  warnings.push(...mergePassWarnings(passWarnings));
  for (const w of [...refreshNotes, ...(deps.flows?.warnings?.() ?? []), ...(deps.judge?.warnings?.() ?? [])]) {
    if (!warnings.includes(w)) warnings.push(w);
  }
  if (flowResults.some((f) => f.status === 'skipped-budget') || judgments.some((j) => j.verdict === 'skipped-budget')) {
    budgetExhausted = true;
  }
  pages.sort((a, b) => a.url.localeCompare(b.url) || a.viewport - b.viewport || a.kind.localeCompare(b.kind));
  flowResults.sort((a, b) => a.route.localeCompare(b.route) || a.flowId.localeCompare(b.flowId));
  judgeInputs.sort((a, b) => a.route.localeCompare(b.route) || a.specId.localeCompare(b.specId) || a.viewport - b.viewport);
  // every path is masked already (when each pass or admission recorded it); a path the safety list skipped is not also "excluded"
  const skippedPaths = [...new Set([...pages.flatMap((p) => p.skippedPaths ?? []), ...skippedByAdmission])].sort();
  const excludedPaths = [...excludedByAdmission].filter((p) => !skippedPaths.includes(p)).sort();
  const outcome: RunOutcome = {
    pages,
    findings,
    flows: flowResults,
    judgments,
    judgeInputs,
    warnings,
    ...(skippedPaths.length > 0 ? { skippedPaths } : {}),
    ...(excludedPaths.length > 0 ? { excludedPaths } : {}),
    ...(plan.mode === 'crawl' && plan.crawl?.auth !== undefined ? { crawlAuth: plan.crawl.auth } : {}),
    ...(plan.mode === 'crawl' && plan.crawl ? { crawl: { maxPages: plan.crawl.maxPages, moreFound: refusedByLimit.size } } : {}),
    ...(appVersion ? { appVersion } : {}),
    // what the run did, from the checks it ran and what each leaves out for this run: never derived from the config
    looked: lookedOf(deps.checks, { devServer: plan.devServer, ...(plan.security ? { security: plan.security } : {}) }),
    startedAt,
    durationMs: Date.now() - started,
    budgetExhausted,
  };
  if (crash) throw new RunInterruptedError(crash.reason, outcome);
  return outcome;
}

/** The first error of a job, carried out of `pool` so `executeRun` can add what the run measured. */
class PoolFailure {
  constructor(readonly reason: unknown) {}
}
