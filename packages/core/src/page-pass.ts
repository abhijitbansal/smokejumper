import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import { CHECK_KEYS, DEFAULT_LOGIN_PATHS, DEFAULT_PERF, matchesExcludeGlobs,type ChecksConfig, type HttpOptions, type Suppression } from '@smokejumper/spec';
import { captureAriaSnapshot } from './aria';
import { cleanAppVersion } from './app-version';
import { findingId, fingerprint } from './findings';
import { httpContextOptions, sendAccessTo } from './http-access';
import { createSkippedPaths, guardDestructiveRequests, isDestructivePath, maskPath, recordSkippedProbes } from './destructive-paths';
import { classifyLanding, landingFinding, type LandingProblem } from './landing';
import { refuseGuardedLoad } from './pre-load-probe';
import type { PerfContext } from './perf';
import { cappedMarks, needsPage } from './coverage';
import { STALL_WARNING_PREFIX } from './pass-warnings';
import { NETWORK_IDLE_MS, idleWarning } from './timeouts';
import { redactText } from './redact';
import { isLongRequest, recordRequests, type RequestLogEntry, type RequestRecorder } from './request-log';
import type { SecurityContext } from './security';
import { viewportFor } from './viewport';
import type {
  CheckPlugin,
  CheckSession,
  Evidence,
  LinkStatusCache,
  PageResult,
  RawFinding,
  RunOutcome,
} from './types';

/** One try and one retry (D139): a single slow or dropped first request must not gate a run. */
export const NAVIGATION_ATTEMPTS = 2;

export const DEFAULT_EXCLUDES = ['**/logout*', '**/log-out*', '**/signout*', '**/sign-out*'];

/** The page text saved with each page pass (D232): at most this many characters, and this long to capture. */
export const SNAPSHOT_MAX_CHARS = 50_000;
export const SNAPSHOT_TIMEOUT_MS = 10_000;

/** The full-page screenshot is cut at this height (px) and given this long to take. */
export const FULL_PAGE_MAX_HEIGHT = 12_000;
export const FULL_PAGE_TIMEOUT_MS = 15_000;

export const MAX_CROPS = 20;
const CROP_PADDING = 16;

/**
 * The most one read of the page may take (D291). A page that stops its own main thread answers no read at all, and a
 * read through Playwright has no limit of its own, so each read of the pass (the links, a crop, the size of the page) is
 * raced against this. A check's `collect` and `evaluate` may legitimately be long (links are probed), so after this long
 * a trivial read of the page is asked for, and only the lack of an answer to that, within this time, is a stall.
 */
export const READ_TIMEOUT_MS = 20_000;

/**
 * The most characters of a version the page pass takes from a page or a response header (D347). The page cuts what it
 * reads to this, and Node tests the length again, because a page can replace `slice`: what is longer is not a version.
 */
export const MAX_PAGE_VERSION_CHARS = 256;
/** The page's version values, in the order they are tried, with the source each one has when `cleanAppVersion` takes it. */
const PAGE_VERSION_SOURCES = ['meta', 'meta', 'meta', 'next-data'] as const;

/** What one entry of the page's answer counts as: a string of at most `MAX_PAGE_VERSION_CHARS`, else nothing. */
function boundedText(value: unknown): string | null {
  return typeof value === 'string' && value.length <= MAX_PAGE_VERSION_CHARS ? value : null;
}

/** The first value `cleanAppVersion` takes, from the page's four values and then the header of the document response. */
function firstAppVersion(fromPage: unknown, header: unknown): PagePassResult['appVersion'] {
  const values: Array<[string | null, 'meta' | 'next-data' | 'header']> = [];
  if (Array.isArray(fromPage) && fromPage.length === PAGE_VERSION_SOURCES.length) {
    PAGE_VERSION_SOURCES.forEach((source, i) => values.push([boundedText(fromPage[i]), source]));
  }
  values.push([boundedText(header), 'header']);
  for (const [raw, source] of values) {
    const version = cleanAppVersion(raw);
    if (version !== null) return { version, source };
  }
  return undefined;
}

class ReadTimeout extends Error {}
/** A wait that ended without a stall: the page was closed, or a check is still running after `phaseMs` on a page that answers. */
class GaveUp extends Error {}

/** A check's `collect` or `evaluate` is waited for this many read bounds while the page answers (10 minutes at 20 s). */
const PHASE_ROUNDS = 30;
/**
 * All the checks of one page pass together are waited for this many read bounds while the page answers (15 minutes at 20 s),
 * so that a page that makes every check wait its `PHASE_ROUNDS` cannot hold a run for the sum of them.
 */
const PASS_ROUNDS = 45;

/**
 * `work`, or a `ReadTimeout` when it has not ended within `ms`. The page keeps running `work` (a stalled thread cannot be
 * told to stop), so the caller closes the page; a rejection that comes after the limit is dropped here.
 */
async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ReadTimeout('no answer')), ms);
  });
  work.catch(() => undefined);
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

export interface PagePassInput {
  browser: Browser;
  route: string;
  url: string;
  width: number;
  checks: CheckPlugin[];
  checksConfig?: ChecksConfig;
  storageState?: string;
  /** Paths that count as the login page (landing on one is a gating finding); default `DEFAULT_LOGIN_PATHS`. */
  loginPaths?: string[];
  /** Config `http` (D154): headers for the page's origin, basic-auth credentials, the TLS opt-out. */
  http?: HttpOptions;
  /** Config `apiOrigins`, handed to every check. */
  apiOrigins?: string[];
  /**
   * Origins besides the page's own whose links are kept in `PagePassResult.links`: the ones a crawl moved away from
   * (`example.com` to `www.example.com`), so the caller can map them onto the crawl origin. Any other origin is dropped.
   */
  linkOrigins?: string[];
  /** The pass belongs to a crawl: a landing hint names the start URL, not `baseURL` (D228). */
  crawl?: boolean;
  /**
   * Whether a spec's `auth` (not the crawl's own sign-in) put the page behind a login: only then is a landing on another
   * path of the origin a `redirected-elsewhere` finding. Absent means a saved sign-in (`storageState`) decides.
   */
  signedInBySpec?: boolean;
  /** The auth state to name on a login redirect: see `LandingFindingOptions.signInAgain`. */
  signInAgain?: string;
  /** Save `screenshots/<key>-full.png`, the whole page up to `FULL_PAGE_MAX_HEIGHT` px. Absent means off. */
  fullPage?: boolean;
  /** Thresholds and whether this is the widest pass of the page, handed to the `perf` check. Absent: the check uses `DEFAULT_PERF`. */
  perf?: PerfContext;
  /** The rule switches handed to the `security` check. Absent: every rule is on. */
  security?: SecurityContext;
  devServer: boolean;
  links: LinkStatusCache;
  excludes: string[];
  /**
   * Read the app's version off this page, after the checks (D347): the `content` of `meta[name="version"]`,
   * `meta[name="app-version"]` and `meta[name="build"]`, the `buildId` of `script#__NEXT_DATA__`, then the `x-app-version`
   * header of the document response. Only when the page loaded on its own origin and did not stall. The read makes no
   * request, and any failure of it gives no result and no warning. Absent means off.
   */
  readAppVersion?: boolean;
  /**
   * The pass carries credentials (a saved sign-in, or `http.headers` or `http.credentials` sent to the page's origin): it
   * requests no logout or delete path. Its link list leaves them out, its checks are told (`isSkippedPath`), and its
   * browser context ends a request to one. Absent means off, the 0.2 behaviour.
   */
  guardDestructive?: boolean;
  /**
   * With `guardDestructive`, ask the page by hand before loading it: refuse it when its redirect chain leads into a logout or
   * delete path, leaves the origin, or cannot be followed to its end (F4, D352). False when a caller already did, as the
   * admission of a crawl does for a page it found. Absent means on.
   */
  preLoadProbe?: boolean;
  runDir: string;
  key: string;
  timeouts?: { navigationMs?: number; networkIdleMs?: number; settleMs?: number; readMs?: number; phaseMs?: number; passMs?: number; traceMs?: number };
  onContext?: (context: BrowserContext) => Promise<void>;
}

export interface PagePassResult {
  page: PageResult;
  findings: RunOutcome['findings'];
  links: string[];
  /**
   * Pathnames (no query, masked, sorted, distinct) of the page's links that an exclude glob dropped from `links`, so a
   * crawl can name what it did not visit (D304). Not part of the report's page entry. Absent when none.
   */
  excludedPaths?: string[];
  /** The version `readAppVersion` found, already cleaned by `cleanAppVersion`. Absent when it was not asked for or nothing was found. */
  appVersion?: { version: string; source: 'meta' | 'next-data' | 'header' };
  warnings: string[];
}

export function suppressionsFor(config: ChecksConfig | undefined, id: string): Suppression[] {
  if (!config || !(id in CHECK_KEYS)) return [];
  const entry = (config as Record<string, Record<string, Suppression[]> | undefined>)[id];
  const kind = CHECK_KEYS[id as keyof ChecksConfig];
  return entry?.[kind] ?? [];
}

/** `checks.duplicate-requests.crossOrigin` of a spec: count requests to other origins too (default: no). */
export function duplicateCrossOriginFor(config: ChecksConfig | undefined): boolean {
  return config?.['duplicate-requests']?.crossOrigin === true;
}

export async function cropFinding(page: Page, selector: string, file: string): Promise<boolean> {
  try {
    const box = await page.locator(selector).first().boundingBox({ timeout: 2000 });
    if (!box) return false;
    const doc = await page.evaluate(() => ({
      w: Math.max(document.documentElement.scrollWidth, window.innerWidth),
      h: Math.max(document.documentElement.scrollHeight, window.innerHeight),
    }));
    const scrollX = await page.evaluate(() => window.scrollX);
    const scrollY = await page.evaluate(() => window.scrollY);
    const x = Math.max(0, box.x + scrollX - CROP_PADDING);
    const y = Math.max(0, box.y + scrollY - CROP_PADDING);
    const width = Math.min(doc.w - x, box.width + CROP_PADDING * 2);
    const height = Math.min(doc.h - y, box.height + CROP_PADDING * 2);
    if (width < 1 || height < 1) return false;
    await page.screenshot({ path: file, clip: { x, y, width, height }, fullPage: true, timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

export async function runPagePass(input: PagePassInput): Promise<PagePassResult> {
  const started = Date.now();
  const warnings: string[] = [];
  const navigationMs = input.timeouts?.navigationMs ?? 30_000;
  const networkIdleMs = input.timeouts?.networkIdleMs ?? NETWORK_IDLE_MS;
  const settleMs = input.timeouts?.settleMs ?? 500;
  const readMs = input.timeouts?.readMs ?? READ_TIMEOUT_MS;
  const phaseMs = input.timeouts?.phaseMs ?? PHASE_ROUNDS * readMs;
  const passMs = input.timeouts?.passMs ?? PASS_ROUNDS * readMs;
  const passUntil = started + passMs;
  // saving a trace of a healthy page can take longer than one read, so it has a bound of its own
  const traceMs = input.timeouts?.traceMs ?? Math.max(readMs, READ_TIMEOUT_MS);
  const viewport = viewportFor(input.width);
  const excludes = [...DEFAULT_EXCLUDES, ...input.excludes];
  const origin = new URL(input.url).origin;
  const guard = input.guardDestructive === true;
  const skippedPaths = createSkippedPaths();
  const links = recordSkippedProbes(input.links, skippedPaths);
  const isSkippedPath = (pathname: string): boolean => matchesExcludeGlobs(excludes, pathname) || (guard && isDestructivePath(pathname));

  await Promise.all(
    ['screenshots', 'requests', 'traces'].map((d) => mkdir(join(input.runDir, d), { recursive: true })),
  );

  const context = await input.browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    isMobile: viewport.isMobile,
    hasTouch: viewport.isMobile,
    ...(input.storageState !== undefined ? { storageState: input.storageState } : {}),
    ...httpContextOptions(input.http),
  });
  try {
    // tracing first: sendAccessTo sets the credentials, and a trace writes the options it starts with out in clear
    await context.tracing.start({ screenshots: true, snapshots: true });
    await sendAccessTo(context, input.http, origin);
    // only a spec author chooses a page whose path looks destructive: nobody chose a URL that a crawl found
    if (guard) await guardDestructiveRequests(context, origin, skippedPaths, input.crawl === true ? {} : { allowNavigationTo: input.url });
    await input.onContext?.(context);
    // Each attempt gets its own page and its own check sessions, so a request that failed during a
    // discarded attempt never reaches a check's findings or the request log (D139).
    const startAttempt = async (): Promise<{
      page: Page;
      recorder: RequestRecorder;
      sessions: Array<{ plugin: CheckPlugin; session: CheckSession }>;
    }> => {
      const attemptPage = await context.newPage();
      // the recorder comes first: a check reads this attempt's log through `requests` once collect() runs
      const attemptRecorder = recordRequests(attemptPage);
      const attemptSessions: Array<{ plugin: CheckPlugin; session: CheckSession }> = input.checks.map((plugin) => ({
        plugin,
        session: plugin.create({
          route: input.route,
          url: input.url,
          origin,
          viewport,
          suppressions: suppressionsFor(input.checksConfig, plugin.id),
          devServer: input.devServer,
          phase: () => 'load',
          links,
          excludes,
          isSkippedPath,
          ...(input.apiOrigins ? { apiOrigins: input.apiOrigins } : {}),
          ...(duplicateCrossOriginFor(input.checksConfig) ? { duplicateCrossOrigin: true } : {}),
          requests: () => attemptRecorder.entries,
          ...(input.perf ? { perf: input.perf } : {}),
          ...(input.security ? { security: input.security } : {}),
        }),
      }));
      // a check whose setup threw is dropped from this attempt and counted incomplete (D140, D207)
      const ready: Array<{ plugin: CheckPlugin; session: CheckSession }> = [];
      for (const entry of attemptSessions) {
        try {
          await entry.session.setup(attemptPage);
          ready.push(entry);
        } catch (e) {
          noteThrown(entry.plugin.id, 'setup', e);
        }
      }
      return { page: attemptPage, recorder: attemptRecorder, sessions: ready };
    };

    /** Checks that threw: the page may not be called clean for them (D140). */
    const incomplete = new Set<string>();
    const noteThrown = (checkId: string, phase: string, e: unknown): void => {
      warnings.push(`check ${checkId} failed during ${phase}: ${(e as Error).message.split('\n')[0]}`);
      incomplete.add(checkId);
    };

    let { page, recorder, sessions } = await startAttempt();
    /**
     * A page that gave no answer to a read within `readMs` is stuck (a loop on its main thread): every other read would
     * wait behind it too. It is closed, which ends what is pending, and the rest of the pass reads nothing from it. A
     * warning says so. Every check that needs the page and could not finish is `incomplete`, as one that threw is (D140,
     * D291, D292): the one that stalled, and each one that needs the page and runs after it. A check that says it needs no
     * page (`needsPage: false`) is not, and is asked for what it holds. The exit code follows the rule for `incomplete`.
     */
    let stalled = false;
    /** Checks whose `collect` did not finish: their `evaluate` would work from half a read, so it is not called. */
    const unread = new Set<string>();
    const unfinished = (checkId: string): void => {
      incomplete.add(checkId);
      unread.add(checkId);
    };
    /** Rule ids and check ids whose findings on this page are not all there (`CheckSession.capped`; a check that answered after a stall). */
    const capped = new Set<string>();
    /**
     * `work` (a check's phase, a read), bounded by the page's answers and not by its own length: a check may take long
     * (it probes links, it waits to settle). When `work` is still pending after `readMs`, a trivial read of the page is
     * asked for, one that returns an array, as a check's reads do. An answer, or an error that is no hang (the page is
     * navigating), means the wait goes on; none within `readMs` is a stall and throws `ReadTimeout`. A page that is
     * closed, a wait of `phaseMs` for this check, or one of `passMs` for the whole pass, that the page keeps answering,
     * throws `GaveUp`.
     */
    const guarded = async <T>(work: Promise<T>): Promise<T> => {
      const until = Date.now() + phaseMs;
      for (;;) {
        try {
          return await bounded(work, readMs);
        } catch (e) {
          if (!(e instanceof ReadTimeout)) throw e;
          if (page.isClosed()) throw new GaveUp('the page was closed while the check ran');
          // An array: Playwright waits for a result that has a `then` method, and a page can give every object, or every
          // array, one. A read that returns a plain value would answer on such a page while every read of a check hangs.
          const stuck = await bounded(page.evaluate(() => [0]), readMs).then(
            () => false,
            (error: unknown) => error instanceof ReadTimeout,
          );
          if (stuck) throw e;
          if (Date.now() >= passUntil) throw new GaveUp(`the page pass did not finish within ${passMs / 1000} s although the page answers`);
          if (Date.now() >= until) throw new GaveUp(`the check did not finish within ${phaseMs / 1000} s although the page answers`);
        }
      }
    };
    const stall = async (what: string): Promise<void> => {
      if (stalled) return;
      stalled = true;
      warnings.push(`${STALL_WARNING_PREFIX} within ${readMs / 1000} s (${what}); it was closed and its other reads were skipped`);
      await bounded(page.close(), readMs).catch(() => undefined);
    };
    let status: number | null = null;
    let navigated = false;
    let navigationError: string | null = null;
    /** The `x-app-version` header of the document response, read only when the pass was asked for the app's version. */
    let documentVersionHeader: string | null = null;
    // A pass that carries credentials asks its page by hand first, hop by hop: the browser does not hand a redirect hop to the
    // guard, so a chain into a logout path, or off the origin and back, would otherwise run with the credentials (F4, D352).
    const refused =
      guard && input.preLoadProbe !== false
        ? await refuseGuardedLoad(input.url, {
            ...(input.http ? { http: input.http } : {}),
            ...(input.storageState !== undefined ? { storageState: input.storageState } : {}),
            ...(input.crawl === true ? {} : { ownUrl: input.url }),
          })
        : undefined;
    if (refused?.kind === 'unreachable') {
      navigationError = refused.message;
      if (refused.stoppedPath !== undefined) skippedPaths.add(refused.stoppedPath);
    }
    for (let attempt = 1; attempt <= NAVIGATION_ATTEMPTS && !navigated && refused === undefined; attempt++) {
      try {
        const response = await page.goto(input.url, { waitUntil: 'load', timeout: navigationMs });
        status = response?.status() ?? null;
        navigated = true;
        if (input.readAppVersion === true) documentVersionHeader = response?.headers()['x-app-version'] ?? null;
        // a page that needed its retry is not clean: say so, the first error is otherwise lost (D207)
        if (navigationError !== null) {
          warnings.push(`navigation to ${input.url} failed once and succeeded on the retry: ${navigationError}`);
        }
      } catch (e) {
        navigationError = (e as Error).message.split('\n')[0] as string;
        if (attempt < NAVIGATION_ATTEMPTS) {
          // Closing the page cancels a navigation that timed out and is still pending (it would swallow a retry).
          await page.close().catch((closeError: unknown) => {
            warnings.push(`could not close the page before the navigation retry: ${(closeError as Error).message.split('\n')[0]}`);
          });
          ({ page, recorder, sessions } = await startAttempt());
        }
      }
    }
    if (!navigated && refused === undefined) warnings.push(`navigation failed for ${input.url}: ${navigationError}`);

    // A page that landed on another origin, or on the login page for a spec that signs in, is not the page
    // the spec asked for: record that and run no check on it (D141).
    const classify = (): LandingProblem | null =>
      classifyLanding(input.url, page.url(), {
        loginPaths: input.loginPaths ?? DEFAULT_LOGIN_PATHS,
        signedIn: input.signedInBySpec ?? input.storageState !== undefined,
      });
    let landing = navigated ? classify() : null;

    let idleTimedOut = false;
    if (navigated && landing === null) {
      try {
        await page.waitForLoadState('networkidle', { timeout: networkIdleMs });
      } catch {
        idleTimedOut = true;
        warnings.push(idleWarning(input.url, networkIdleMs));
      }
      await page.waitForTimeout(settleMs);
      // A script (a client-side auth guard) may send the page on after load, while the pass waited for it to settle.
      landing = classify();
    }
    if (navigated && landing === null) {
      // not a finding: a canonical redirect (`/dashboard` to `/dashboard/overview`) is normal, but the checks ran
      // on another page than the one asked for, and a report reader should be able to see that (D175)
      const asked = new URL(input.url).pathname.replace(/\/+$/, '') || '/';
      const landed = new URL(page.url()).pathname.replace(/\/+$/, '') || '/';
      if (asked !== landed) warnings.push(`landed on ${landed} instead of ${asked}; checked where it landed`);
    }

    if (navigated && landing === null) {
      // A page whose network never went idle may have a request still open that is about to pass the `slow-request`
      // limit: wait for each one that is not a stream and not a path of `perf.longRequests`, until it has ended or been
      // open for `slowFailMs` and a margin. Only the `perf` check reads the result, so only a pass that has it waits.
      if (idleTimedOut && input.checks.some((plugin) => plugin.id === 'perf')) {
        const longRequests = input.perf?.longRequests ?? [];
        const slowFailMs = (input.perf?.thresholds ?? DEFAULT_PERF).slowFailMs;
        await recorder.settlePending(slowFailMs, (entry) => isLongRequest(entry.url, longRequests));
      }
      // every request that finished by now has its sizes, headers and timing, and Resource Timing is joined on
      // before a check reads the log (it never rejects)
      await recorder.settle();
      await recorder.attachResourceTiming(page);
      for (const { plugin, session } of sessions) {
        // the page is closed: a check that reads it could only fail, or say nothing and look clean
        if (stalled && needsPage(plugin)) {
          unfinished(plugin.id);
          continue;
        }
        try {
          await guarded(session.collect(page));
        } catch (e) {
          if (e instanceof ReadTimeout) {
            await stall(`check ${plugin.id}, collect`);
            // one that needs no page answers from what it holds, and says in its warnings what it did not read (D292)
            if (needsPage(plugin)) unfinished(plugin.id);
          } else {
            noteThrown(plugin.id, 'collect', e);
            if (e instanceof GaveUp) unread.add(plugin.id);
          }
        }
      }
    }

    const raw: Array<{ finding: RawFinding }> = [];
    if (refused?.kind === 'redirected-offsite') {
      raw.push({ finding: landingFinding('redirected-offsite', input.url, refused.landed, { crawl: input.crawl === true, signInAgain: input.signInAgain }) });
    } else if (!navigated) {
      raw.push({
        finding: {
          checkId: 'page',
          target: 'unreachable',
          severity: 'high',
          gating: true,
          message: `Page did not load: ${navigationError}`,
          details: { kind: 'unreachable' },
        },
      });
    }
    if (landing !== null) raw.push({ finding: landingFinding(landing, input.url, page.url(), { crawl: input.crawl === true, signInAgain: input.signInAgain }) });
    const metrics: Record<string, number | null> = {};
    for (const { plugin, session } of landing === null ? sessions : []) {
      if (!unread.has(plugin.id)) {
        try {
          for (const finding of await guarded(session.evaluate())) raw.push({ finding });
        } catch (e) {
          if (e instanceof ReadTimeout) {
            await stall(`check ${plugin.id}, evaluate`);
            if (needsPage(plugin)) incomplete.add(plugin.id);
          } else noteThrown(plugin.id, 'evaluate', e);
        }
      }
      try {
        // what a check holds after a read that did not finish is half a number: it goes on no page
        if (!unread.has(plugin.id)) Object.assign(metrics, session.metrics?.() ?? {});
      } catch (e) {
        noteThrown(plugin.id, 'metrics', e);
      }
      try {
        warnings.push(...(session.warnings?.() ?? []));
      } catch (e) {
        noteThrown(plugin.id, 'warnings', e);
      }
      for (const id of cappedMarks(plugin, session, stalled)) capped.add(id);
    }

    let pageLinks: string[] = [];
    const excludedLinks = new Set<string>();
    if (navigated && landing === null && !stalled) {
      try {
        const hrefs = await bounded(
          page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((a) => (a as HTMLAnchorElement).href)),
          readMs,
        );
        const pageOrigin = new URL(page.url()).origin;
        const seen = new Set<string>();
        for (const href of hrefs) {
          let u: URL;
          try {
            u = new URL(href);
          } catch {
            continue;
          }
          if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
          if (u.origin !== pageOrigin && !input.linkOrigins?.includes(u.origin)) continue;
          u.hash = '';
          // a link to a logout or delete path is neither probed nor crawled by a pass with credentials; the report names it
          // on the safety list, also when a built-in exclude matches it too (D304): that list is checked first
          if (guard && isDestructivePath(u.pathname)) {
            skippedPaths.add(u.pathname);
            continue;
          }
          if (matchesExcludeGlobs(excludes, u.pathname)) {
            excludedLinks.add(maskPath(u.pathname));
            continue;
          }
          seen.add(u.href);
        }
        pageLinks = [...seen];
      } catch (e) {
        if (e instanceof ReadTimeout) await stall('the links');
        else if (!stalled) warnings.push(`could not read links: ${(e as Error).message.split('\n')[0]}`);
      }
    }

    const screenshotRel = `screenshots/${input.key}.png`;
    let screenshot: string | undefined;
    if (navigated && !stalled) {
      try {
        await page.screenshot({ path: join(input.runDir, screenshotRel), timeout: 10_000 });
        screenshot = screenshotRel;
      } catch (e) {
        warnings.push(`screenshot failed: ${(e as Error).message.split('\n')[0]}`);
      }
    }

    // The whole page, taken only on the page the spec asked for, like the text snapshot below. A full-page capture
    // resizes the viewport, which starts lazy loads: the request log is frozen first, so what the capture caused is
    // in no request log entry (a deep copy, because a late response would still write into the live entries).
    const fullRel = `screenshots/${input.key}-full.png`;
    let screenshotFull: string | undefined;
    let frozenLog: RequestLogEntry[] | undefined;
    if (input.fullPage === true && navigated && landing === null && !stalled) {
      await recorder.settle();
      frozenLog = structuredClone(recorder.entries);
      try {
        const doc = await bounded(
          page.evaluate(() => ({
            width: Math.max(document.documentElement.scrollWidth, window.innerWidth),
            height: Math.max(document.documentElement.scrollHeight, window.innerHeight),
          })),
          readMs,
        );
        await page.screenshot({
          path: join(input.runDir, fullRel),
          fullPage: true,
          scale: 'css',
          clip: { x: 0, y: 0, width: doc.width, height: Math.min(doc.height, FULL_PAGE_MAX_HEIGHT) },
          timeout: FULL_PAGE_TIMEOUT_MS,
        });
        screenshotFull = fullRel;
      } catch (e) {
        if (e instanceof ReadTimeout) await stall('the size of the page');
        else if (!stalled) warnings.push(`full-page screenshot failed: ${(e as Error).message.split('\n')[0]}`);
      }
    }

    // The page text for the review pack (D232). Not taken on a page that landed elsewhere (another origin, the login
    // page): that is not the page the spec asked for. The same redaction as every other run artifact (D178).
    const snapshotRel = `snapshots/${input.key}.yml`;
    let snapshot: string | undefined;
    if (navigated && landing === null && !stalled) {
      try {
        // Redact the whole text, then cut: a cut first could split user info before its "@" and leave part of the password (D232).
        const redacted = redactText(await captureAriaSnapshot(page, Infinity, SNAPSHOT_TIMEOUT_MS));
        const text = redacted.length > SNAPSHOT_MAX_CHARS ? `${redacted.slice(0, SNAPSHOT_MAX_CHARS)}\n[truncated]` : redacted;
        await mkdir(join(input.runDir, 'snapshots'), { recursive: true });
        await writeFile(join(input.runDir, snapshotRel), text);
        snapshot = snapshotRel;
      } catch (e) {
        warnings.push(`snapshot failed: ${(e as Error).message.split('\n')[0]}`);
      }
    }

    const requestLogRel = `requests/${input.key}.json`;
    const traceRel = `traces/${input.key}.zip`;
    // `security` is advisory and reads headers and text that the trace holds unmasked: alone, it saves none
    const hasReal = raw.some((r) => r.finding.suppressedBy === undefined && r.finding.checkId !== 'security');

    const findings: RunOutcome['findings'] = [];
    let crops = 0;
    for (const { finding } of raw) {
      const id = findingId(fingerprint(finding.checkId, input.route, finding.target));
      const evidence: Evidence = { requestLog: requestLogRel };
      if (screenshot) evidence.screenshot = screenshot;
      if (navigated && !stalled && finding.selector && finding.suppressedBy === undefined && crops < MAX_CROPS) {
        const rel = `screenshots/${id}@${input.width}.png`;
        const cropped = await bounded(cropFinding(page, finding.selector, join(input.runDir, rel)), readMs).catch(async (e: unknown) => {
          if (!(e instanceof ReadTimeout)) throw e;
          await stall('a crop of a finding');
          return false;
        });
        if (cropped) {
          evidence.screenshot = rel;
          crops++;
        }
      }
      if (hasReal) evidence.trace = traceRel;
      findings.push({ ...finding, route: input.route, url: input.url, viewport: input.width, evidence });
    }

    // The app's version (D347), the last read of the page, so that a page which makes this read hang is not asked for
    // anything else. The read is an array of four values, each cut in the page and tested again in Node (`firstAppVersion`);
    // the header of the document response needs no page. It makes no request. It is optional, so it has one read bound and
    // not the stall guard's patience: a page can make this one read, and no other, wait for ever while it answers every probe
    // (a `then` method that only an array of four entries has), and `guarded` would wait for a phase. A failure, a stall
    // included, gives no result, no warning and no `incomplete` entry; a read that did not end closes the page.
    let appVersion: PagePassResult['appVersion'];
    if (input.readAppVersion === true && navigated && landing === null && !stalled && new URL(page.url()).origin === origin) {
      try {
        const fromPage = await bounded(
          page.evaluate((max): Array<string | null> => {
            const found: Array<string | null> = [null, null, null, null];
            const names = ['version', 'app-version', 'build'];
            for (let i = 0; i < names.length; i++) {
              try {
                const content = document.querySelector(`meta[name="${names[i]}"]`)?.getAttribute('content');
                if (typeof content === 'string') found[i] = content.slice(0, max);
              } catch {
                found[i] = null;
              }
            }
            try {
              const text = document.querySelector('script#__NEXT_DATA__')?.textContent;
              if (typeof text === 'string') {
                const buildId: unknown = JSON.parse(text)?.buildId;
                if (typeof buildId === 'string') found[3] = buildId.slice(0, max);
              }
            } catch {
              found[3] = null;
            }
            return found;
          }, MAX_PAGE_VERSION_CHARS),
          readMs,
        );
        appVersion = firstAppVersion(fromPage, documentVersionHeader);
      } catch (e) {
        appVersion = undefined;
        // the page is stuck, or answers this read with a promise that never ends: close it, as a stall does, but record nothing
        if (e instanceof ReadTimeout) await bounded(page.close(), readMs).catch(() => undefined);
      }
    }

    await recorder.settle();
    await writeFile(join(input.runDir, requestLogRel), JSON.stringify(frozenLog ?? recorder.entries, null, 2) + '\n');
    // bounded by `traceMs`: a trace of a page that is stuck may never be written. Then no finding names it
    let traceSaved = hasReal;
    try {
      await bounded(context.tracing.stop(hasReal ? { path: join(input.runDir, traceRel) } : undefined), traceMs);
    } catch (e) {
      if (!(e instanceof ReadTimeout)) throw e;
      traceSaved = false;
      // with no finding that names a trace, none was asked for: the page was not closed in time
      warnings.push(`the trace could not be ${hasReal ? 'saved' : 'closed'}: no answer within ${traceMs / 1000} s`);
      for (const finding of findings) delete finding.evidence.trace;
    }

    const result: PageResult = {
      route: input.route,
      url: input.url,
      viewport: input.width,
      kind: 'page',
      status,
      durationMs: Date.now() - started,
      metrics,
      requestLog: requestLogRel,
    };
    if (screenshot) result.screenshot = screenshot;
    if (screenshotFull) result.screenshotFull = screenshotFull;
    if (snapshot) result.snapshot = snapshot;
    if (traceSaved) result.trace = traceRel;
    if (incomplete.size > 0) result.incomplete = [...incomplete];
    if (capped.size > 0) result.capped = [...capped].sort();
    const skipped = skippedPaths.list();
    if (skipped) result.skippedPaths = skipped;
    return {
      page: result,
      findings,
      links: pageLinks,
      ...(excludedLinks.size > 0 ? { excludedPaths: [...excludedLinks].sort() } : {}),
      ...(appVersion ? { appVersion } : {}),
      warnings,
    };
  } finally {
    // a context of a page that is stuck may not close either: the pass ends without it rather than never
    await bounded(context.close(), readMs).catch((e: unknown) => {
      if (!(e instanceof ReadTimeout)) throw e;
    });
  }
}
