import { pause } from './pause';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext } from 'playwright';
import { DEFAULT_LOGIN_PATHS, DEFAULT_PERF, type ChecksConfig, type HttpOptions, type Screen } from '@smokejumper/spec';
import { needsPage, cappedMarks } from './coverage';
import { addFindingPictures } from './finding-pictures';
import { guardDestructiveRequests, maskPath, stoppedRequestWarning } from './destructive-paths';
import { REFUSED } from './pass-warnings';
import { isAnonymousCrawl, isRefusal } from './refusal';
import { sendAccessTo } from './http-access';
import { pageUrl } from './hash-page';
import { InfraError } from './errors';
import { classifyExpectedLanding, classifyLanding, isExpectedRedirect, isSameSiteMove, landedNote, landingFinding, movedPlace, redirectPlace, type LandingProblem } from './landing';
import { noPageWithoutSignIn } from './withheld';
import { movedToExcluded } from './left-out';
import { probeSessions } from './page-pass-probe';
import { readPlaces, savePlaces, steadyRead } from './page-places';
import { readSite, siteOf } from './site-mark';
import { readAppVersion, readLinks, takeFullPageScreenshot, takePageScreenshot, takeSnapshot } from './page-pass-reads';
import {
  bounded,
  closeBeforeRetry,
  GaveUp,
  guarded,
  noteThrown,
  openPagePass,
  ReadTimeout,
  stall,
  startAttempt,
  unfinished,
  type PagePassEnv,
  type PagePassState,
} from './page-pass-state';
import { refuseGuardedLoad } from './pre-load-probe';
import type { PerfContext } from './perf';
import { idleWarning } from './timeouts';
import { isLongRequest, requestLogText, type RequestLogEntry } from './request-log';
import type { SecurityContext } from './security';
import type { A11yContext, CheckPlugin, Evidence, LinkStatusCache, PageResult, RawFinding, RunOutcome, RunSite } from './types';

export {
  DEFAULT_EXCLUDES,
  duplicateCrossOriginFor,
  READ_TIMEOUT_MS,
  suppressionsFor,
} from './page-pass-state';
export { FULL_PAGE_MAX_HEIGHT, FULL_PAGE_TIMEOUT_MS, MAX_PAGE_VERSION_CHARS, SNAPSHOT_MAX_CHARS, SNAPSHOT_TIMEOUT_MS } from './page-pass-reads';

/** One try and one retry (D139): a single slow or dropped first request must not gate a run. */
export const NAVIGATION_ATTEMPTS = 2;

export interface PagePassInput {
  browser: Browser;
  route: string;
  url: string;
  /** The run's base address, which may hold a password that the address of a crawled page does not (`isAnonymous`). */
  baseURL?: string;
  width: number;
  /** The browser's `prefers-color-scheme` (D572). Absent: light. */
  colorScheme?: 'dark';
  /** The run's screens: the pass opens its page at the height of the one with `width` (`viewportFor`). */
  screens?: readonly Screen[];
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
  /**
   * Where `redirectsTo` of the spec says this visit should be sent (D571). A page that ends there is not checked
   * (`page.redirect.expected`); one that ends anywhere else is a finding. Absent: nothing is expected.
   */
  redirectsTo?: string;
  /** Whether a 405 at `url` is the site turning the crawl away and not a fault of the page (D570). Absent: it never is. */
  turnedAway?: (url: string) => Promise<boolean>;
  /** The auth state to name on a login redirect: see `LandingFindingOptions.signInAgain`. */
  signInAgain?: string;
  /**
   * The page would have been asked for with a sign-in that GitHub withheld (0.10.0), so a landing on the login page is no finding: the start
   * of the crawl is checked where it landed (`check`), and another page is left out (`leave`, `PagePassResult.needsSignIn`).
   */
  signedOut?: 'check' | 'leave';
  /** See `LandingFindingOptions.crawlSignIns`. */
  crawlSignIns?: readonly string[];
  /** Save `screenshots/<key>-full.png`, the whole page up to `FULL_PAGE_MAX_HEIGHT` px. Absent means off. */
  fullPage?: boolean;
  /** CSS selectors of boxes that the full-page picture and its slices leave out (`capture.hide`). */
  hide?: readonly string[];
  /** The widths of the run: with `fullPage`, slices are saved at the narrowest and the widest only. Absent: at this one. */
  runWidths?: readonly number[];
  /** Thresholds and whether this is the widest pass of the page, handed to the `perf` check. Absent: the check uses `DEFAULT_PERF`. */
  perf?: PerfContext;
  /** The rule switches handed to the `security` check. Absent: every rule is on. */
  security?: SecurityContext;
  /** `checks.a11y` of the config, handed to the `a11y` check. Absent: nothing of it gates. */
  a11y?: A11yContext;
  devServer: boolean;
  links: LinkStatusCache;
  excludes: string[];
  /** `crawl.excludeQuery`: the probe by hand also stops before a hash page whose query holds one of these (D438, D452). */
  excludeQuery?: string[];
  /**
   * The globs of `exclude` and `--exclude` (D412): a page that a redirect or a script moves to one of them is not checked
   * (`PagePassResult.movedTo`). A landing on the login page stays the finding it is.
   */
  leftOut?: string[];
  /**
   * Read the app's version off this page, after the checks (D347): the `content` of `meta[name="version"]`,
   * `meta[name="app-version"]` and `meta[name="build"]`, the `buildId` of `script#__NEXT_DATA__`, then the `x-app-version`
   * header of the document response. Only when the page loaded on its own origin and did not stall. The read makes no
   * request, and any failure of it gives no result and no warning. Absent means off. The same pass reads the title, the
   * description and the icon of the site (`site-mark.ts`), whose one request comes after the recording is saved.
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
  /** Applied to the strings of the request log and to the page text as they are saved (`RunDeps.scrubSaved`); findings are not touched. */
  scrub?: (text: string) => string;
  timeouts?: { navigationMs?: number; networkIdleMs?: number; settleMs?: number; readMs?: number; phaseMs?: number; passMs?: number; traceMs?: number; logReadMs?: number; iconMs?: number };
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
  /**
   * The path (masked) of the excluded page that this page moved to (`PagePassInput.leftOut`). The pass then checked
   * nothing: its page entry, findings and links are not to be recorded.
   */
  movedTo?: string;
  /** The login page (its path, masked) that a page with `signedOut: 'leave'` ended on: nothing of it is to be recorded either. */
  needsSignIn?: string;
  /** Set when `links` are not the page's links: it did not load, landed elsewhere, stalled, or the read failed. */
  linksUnread?: true;
  /** Set when a link of the page was too long to be kept in `links`. */
  longLinks?: true;
  /** The version `readAppVersion` found, already cleaned by `cleanAppVersion`. Absent when it was not asked for or nothing was found. */
  appVersion?: { version: string; source: 'meta' | 'next-data' | 'header' };
  /** The words and the icon of the site, read by the pass that reads the version (D543). Absent when it was not asked for or the page has none. */
  site?: RunSite;
  /** What the checks say this page shows about the run (`CheckPlugin.runRules`). Not part of the report. Absent when none. */
  runFacts?: string[];
  warnings: string[];
}

/** The pass asks its page by hand first when it carries credentials, then loads it, with one retry (D139). */
async function navigate(st: PagePassState): Promise<void> {
  const { input, warnings } = st;
  // A pass that carries credentials asks its page by hand first, hop by hop: the browser does not hand a redirect hop to the
  // guard, so a chain into a logout path, or off the origin and back, would otherwise run with the credentials (F4, D352).
  st.refused =
    st.guard && input.preLoadProbe !== false
      ? await refuseGuardedLoad(input.url, {
          ...(input.http ? { http: input.http } : {}),
          ...(input.storageState !== undefined ? { storageState: input.storageState } : {}),
          ...(input.crawl === true ? {} : { ownUrl: input.url }),
          ...(input.excludeQuery ? { excludeQuery: input.excludeQuery } : {}),
        })
      : undefined;
  if (st.refused?.kind === 'unreachable') {
    st.navigationError = st.refused.message;
    if (st.refused.stoppedPath !== undefined) st.skippedPaths.add(st.refused.stoppedPath);
  }
  for (let attempt = 1; attempt <= NAVIGATION_ATTEMPTS && !st.navigated && st.refused === undefined; attempt++) {
    try {
      const response = await st.page.goto(input.url, { waitUntil: 'load', timeout: st.navigationMs });
      st.status = response?.status() ?? null;
      st.navigated = true;
      if (input.readAppVersion === true) st.documentVersionHeader = response?.headers()['x-app-version'] ?? null;
      // a page that needed its retry is not clean: say so, the first error is otherwise lost (D207)
      if (st.navigationError !== null) {
        warnings.push(`navigation to ${input.url} failed once and succeeded on the retry: ${st.navigationError}`);
      }
    } catch (e) {
      st.navigationError = (e as Error).message.split('\n')[0] as string;
      if (attempt < NAVIGATION_ATTEMPTS) {
        await closeBeforeRetry(st.page, st.readMs, warnings);
        Object.assign(st, await startAttempt(st));
      }
    }
  }
  if (!st.navigated && st.refused === undefined) warnings.push(`navigation failed for ${input.url}: ${st.navigationError}`);
}

// A page that landed on another origin, or on the login page for a spec that signs in, is not the page
// the spec asked for: record that and run no check on it (D141).
const classify = (st: PagePassState): LandingProblem | null => {
  const problem = classifyLanding(st.input.url, st.page.url(), {
    loginPaths: st.input.loginPaths ?? DEFAULT_LOGIN_PATHS,
    signedIn: signedInOf(st.input),
  });
  return problem === 'redirected-to-login' && st.input.signedOut === 'check' ? null : problem;
};

/** Where a page without its withheld sign-in was sent to log in, as a message names it, or undefined: a login page, or another site. */
function signInWall(st: PagePassState): string | undefined {
  if (st.input.signedOut === undefined) return undefined;
  const landed = st.page.url();
  if (st.landing === 'redirected-to-login') return redirectPlace(landed);
  if (st.landing !== 'redirected-offsite' || isSameSiteMove(st.input.url, landed)) return undefined;
  return `${new URL(landed).origin}${maskPath(new URL(landed).pathname)}`;
}

/** Whether a landing on another path is the sign-in problem of a spec with `auth` (`PagePassInput.signedInBySpec`). */
const signedInOf = (input: PagePassInput): boolean => input.signedInBySpec ?? input.storageState !== undefined;

/** Where the page is, held against what the spec expects of this visit, when it expects a redirect (D571). */
const judgeLanding = (st: PagePassState): LandingProblem | null =>
  st.input.redirectsTo === undefined
    ? classify(st)
    : classifyExpectedLanding(st.input.url, st.page.url(), st.input.redirectsTo, { loginPaths: st.input.loginPaths ?? DEFAULT_LOGIN_PATHS, signedIn: signedInOf(st.input) });

/** Waits for the page to go idle and settle, looks at where it is again, and notes a canonical redirect. */
async function settleOnLanding(st: PagePassState): Promise<void> {
  const { input, warnings } = st;
  // an expected redirect may still be on its way right after load, so only a settled page is judged against it
  const atLoad = st.navigated && input.redirectsTo === undefined;
  st.landing = atLoad ? classify(st) : null;
  if (st.navigated && st.landing === null) {
    try {
      await st.page.waitForLoadState('networkidle', { timeout: st.networkIdleMs });
    } catch {
      st.idleTimedOut = true;
      warnings.push(idleWarning(input.url, st.networkIdleMs));
    }
    await pause(st.page, st.settleMs);
    // A script (a client-side auth guard) may send the page on after load, while the pass waited for it to settle.
    st.landing = judgeLanding(st);
  }
  // not a finding, but a reader should see it
  const note = st.navigated && st.landing === null && !endedAsExpected(st) ? landedNote(input.url, st.page.url()) : undefined;
  if (note !== undefined) warnings.push(note);
}

/** Whether the page is where its spec says it should be sent. An error page there is a page like any other, and is checked. */
const endedAsExpected = (st: PagePassState): boolean =>
  st.navigated && st.input.redirectsTo !== undefined && (st.status ?? 0) < 400 && isExpectedRedirect(st.input.url, st.page.url(), st.input.redirectsTo);

/**
 * The result of a page that ended where its spec says it should (D571): nothing on it is checked or measured, and its
 * destination is the one link it gives, so that a crawl still reads that page.
 */
async function redirectedAsExpected(st: PagePassState): Promise<PagePassResult | undefined> {
  const { input } = st;
  if (!endedAsExpected(st)) return undefined;
  const landed = st.page.url();
  const appVersion = await readAppVersion(st);
  const site = await siteOf(st, await readSite(st));
  const page: PageResult = { route: input.route, url: input.url, viewport: input.width, kind: 'page', status: st.status, durationMs: Date.now() - st.started, metrics: {}, redirect: { to: redirectPlace(landed), expected: true } };
  return { page, findings: [], links: [pageUrl(landed)], ...(appVersion ? { appVersion } : {}), ...(site ? { site } : {}), warnings: st.warnings };
}

/** A 405 that the site answers to an automated visit only (D570). It is said on the page, because nothing else of it is kept. */
async function turnedAway(st: PagePassState): Promise<boolean> {
  const { input } = st;
  if (st.status !== 405 || !isAnonymousCrawl(input) || (await input.turnedAway?.(st.page.url())) !== true) return false;
  st.warnings.push('not checked: the site turned this automated visit away (status 405)');
  return true;
}

/**
 * The result of a document that the site refused (D451). Its body is not the site's page: no check runs on it, and it
 * gives no finding, link, picture or metric. A refusal that sent the pass elsewhere stays the landing finding it is.
 */
async function refusedResult(st: PagePassState): Promise<PagePassResult | undefined> {
  const { input } = st;
  if (!st.navigated || classify(st) !== null || !(isRefusal(input, st.status) || (await turnedAway(st)))) return undefined;
  const page: PageResult = { route: input.route, url: input.url, viewport: input.width, kind: 'page', status: st.status, durationMs: Date.now() - st.started, metrics: {}, incomplete: [REFUSED] };
  return { page, findings: [], links: [], linksUnread: true, warnings: st.warnings };
}

/** One check's `collect`: a stall closes the page; one that needs no page answers from what it holds (D292). */
async function collectSession(st: PagePassState, plugin: CheckPlugin, session: PagePassState['sessions'][number]['session']): Promise<void> {
  // the page is closed: a check that reads it could only fail, or say nothing and look clean
  if (st.stalled && needsPage(plugin)) {
    unfinished(st, plugin.id);
    return;
  }
  try {
    await guarded(st, session.collect(st.page));
  } catch (e) {
    if (e instanceof ReadTimeout) {
      await stall(st, `check ${plugin.id}, collect`);
      // one that needs no page answers from what it holds, and says in its warnings what it did not read (D292)
      if (needsPage(plugin)) unfinished(st, plugin.id);
    } else {
      noteThrown(st, plugin.id, 'collect', e);
      if (e instanceof GaveUp) st.unread.add(plugin.id);
    }
  }
}

/** Lets the requests finish, then reads each check's `collect` from the page that landed where it should. */
async function collectChecks(st: PagePassState): Promise<void> {
  const { input } = st;
  if (!(st.navigated && st.landing === null)) return;
  // A page whose network never went idle may have a request still open that is about to pass the `slow-request`
  // limit: wait for each one that is not a stream and not a path of `perf.longRequests`, until it has ended or been
  // open for `slowFailMs` and a margin. Only the `perf` check reads the result, so only a pass that has it waits.
  if (st.idleTimedOut && input.checks.some((plugin) => plugin.id === 'perf')) {
    const longRequests = input.perf?.longRequests ?? [];
    const slowFailMs = (input.perf?.thresholds ?? DEFAULT_PERF).slowFailMs;
    await st.recorder.settlePending(slowFailMs, (entry) => isLongRequest(entry.url, longRequests));
  }
  // every request that finished by now has its sizes, headers and timing, and Resource Timing is joined on
  // before a check reads the log (it never rejects)
  await st.recorder.settle();
  await st.recorder.attachResourceTiming(st.page);
  for (const { plugin, session } of st.sessions) await collectSession(st, plugin, session);
}

/** The page's own findings: it was refused, did not load, or landed elsewhere. */
function pageFindings(st: PagePassState): Array<{ finding: RawFinding }> {
  const { input, refused, landing } = st;
  const raw: Array<{ finding: RawFinding }> = [];
  const hints = { crawl: input.crawl === true, signInAgain: input.signInAgain, crawlSignIns: input.crawlSignIns, expected: input.redirectsTo };
  if (refused?.kind === 'redirected-offsite') {
    raw.push({ finding: landingFinding('redirected-offsite', input.url, refused.landed, hints) });
  } else if (!st.navigated) {
    raw.push({
      finding: {
        checkId: 'page',
        target: 'unreachable',
        severity: 'high',
        gating: true,
        message: `Page did not load: ${st.navigationError}`,
        details: { kind: 'unreachable' },
      },
    });
  }
  if (landing !== null) raw.push({ finding: landingFinding(landing, input.url, st.page.url(), hints) });
  return raw;
}

/** What each check found, its metrics and its warnings; a read that did not finish is half a number and goes on no page. */
async function evaluateChecks(st: PagePassState, raw: Array<{ finding: RawFinding }>): Promise<Record<string, number | null>> {
  const metrics: Record<string, number | null> = {};
  for (const { plugin, session } of st.landing === null ? st.sessions : []) {
    if (!st.unread.has(plugin.id)) {
      try {
        for (const finding of await guarded(st, session.evaluate())) raw.push({ finding });
      } catch (e) {
        if (e instanceof ReadTimeout) {
          await stall(st, `check ${plugin.id}, evaluate`);
          if (needsPage(plugin)) st.incomplete.add(plugin.id);
        } else noteThrown(st, plugin.id, 'evaluate', e);
      }
    }
    try {
      // what a check holds after a read that did not finish is half a number: it goes on no page
      if (!st.unread.has(plugin.id)) Object.assign(metrics, session.metrics?.() ?? {});
    } catch (e) {
      noteThrown(st, plugin.id, 'metrics', e);
    }
    try {
      st.warnings.push(...(session.warnings?.() ?? []));
    } catch (e) {
      noteThrown(st, plugin.id, 'warnings', e);
    }
    try {
      for (const fact of session.runFacts?.() ?? []) st.runFacts.add(fact);
    } catch (e) {
      noteThrown(st, plugin.id, 'runFacts', e);
    }
    for (const id of cappedMarks(plugin, session, st.stalled)) st.capped.add(id);
  }
  return metrics;
}

/** The evidence of each finding: the request log, the screenshot of the page and the trace. */
function attachEvidence(
  st: PagePassState,
  raw: Array<{ finding: RawFinding }>,
  rels: { screenshot: string | undefined; requestLog: string; trace: string },
  hasReal: boolean,
): RunOutcome['findings'] {
  const { input } = st;
  return raw.map(({ finding }) => {
    const evidence: Evidence = { requestLog: rels.requestLog };
    if (rels.screenshot) evidence.screenshot = rels.screenshot;
    if (hasReal) evidence.trace = rels.trace;
    return { ...finding, route: input.route, url: input.url, viewport: input.width, evidence };
  });
}

/**
 * Each finding that names an element gets its own picture (D410). This comes after the request log is written and the
 * trace is stopped, so that neither holds the marks or a request they made the page send.
 */
async function addPictures(st: PagePassState, findings: RunOutcome['findings']): Promise<RunOutcome['findings']> {
  const { input } = st;
  if (!st.navigated || st.stalled) return findings;
  return addFindingPictures(findings, {
    page: st.page,
    runDir: input.runDir,
    route: input.route,
    width: input.width,
    pass: input.key,
    suffix: '',
    readMs: st.readMs,
    onStall: () => stall(st, 'a picture of a finding'),
    warn: (message) => st.warnings.push(message),
  });
}

/** The errors of a file that cannot be written: its name, its folder, the disk or the rights. */
const UNWRITABLE = /\b(ENAMETOOLONG|ENOSPC|EDQUOT|EACCES|EPERM|EROFS|ENOENT|ENOTDIR|EISDIR|EMFILE|ENFILE)\b/;

/** Writes the request log. A file that cannot be written is one page's loss, never the end of the run: a warning. */
async function saveRequestLog(st: Recording, rel: string, entries: readonly RequestLogEntry[], findings: RunOutcome['findings']): Promise<boolean> {
  // outside the try: a fault in building the text is no file that cannot be written
  const text = requestLogText(entries, st.input.scrub);
  try {
    await writeFile(join(st.input.runDir, rel), text);
    return true;
  } catch (e) {
    st.warnings.push(`the request log could not be saved (${(e as NodeJS.ErrnoException).code ?? 'write error'})`);
    for (const finding of findings) delete finding.evidence.requestLog;
    return false;
  }
}

/** What writing the recording of a pass takes: a page pass and a flow pass both hold it. */
type Recording = Pick<PagePassState, 'recorder' | 'context' | 'warnings' | 'traceMs'> & { input: Pick<PagePassState['input'], 'runDir' | 'scrub'> };

/** Stops the trace, bounded by `traceMs`: a trace of a page that is stuck may never be written. Then no finding names it. */
async function saveTrace(st: Recording, rel: string, hasReal: boolean, findings: RunOutcome['findings']): Promise<boolean> {
  try {
    await bounded(st.context.tracing.stop(hasReal ? { path: join(st.input.runDir, rel) } : undefined), st.traceMs);
    return hasReal;
  } catch (e) {
    const unwritable = e instanceof ReadTimeout ? undefined : UNWRITABLE.exec((e as Error).message)?.[1];
    if (!(e instanceof ReadTimeout) && unwritable === undefined) throw e;
    // with no finding that names a trace, none was asked for: the page was not closed in time
    const why = unwritable === undefined ? `: no answer within ${st.traceMs / 1000} s` : ` (${unwritable})`;
    st.warnings.push(`the trace could not be ${hasReal ? 'saved' : 'closed'}${why}`);
    for (const finding of findings) delete finding.evidence.trace;
    return false;
  }
}

/** Writes the request log and the trace of a pass, and says which of them was saved. */
export async function saveRecording(
  st: Recording,
  rels: { requestLog: string; trace: string },
  hasReal: boolean,
  frozenLog: RequestLogEntry[] | undefined,
  findings: RunOutcome['findings'],
): Promise<{ logSaved: boolean; traceSaved: boolean }> {
  await st.recorder.settle();
  const logSaved = await saveRequestLog(st, rels.requestLog, frozenLog ?? st.recorder.entries, findings);
  return { logSaved, traceSaved: await saveTrace(st, rels.trace, hasReal, findings) };
}

/** The reads of the page after its checks: links, screenshots and text, in the order that keeps a stuck page from blocking the rest. */
async function readPage(st: PagePassState) {
  const links = await readLinks(st);
  const screenshot = await takePageScreenshot(st);
  const first = await readPlaces(st);
  const full = await takeFullPageScreenshot(st);
  // a page that moved on while it was pictured is not the one asked for: its text is not taken either
  const snapshot = full.moved ? undefined : await takeSnapshot(st);
  if (snapshot !== undefined) await savePlaces(st, { first: steadyRead(first, full.drawnPlaces), last: await readPlaces(st) }, { snapshot, screenshot, pictures: full.pictured ?? [] });
  return { ...links, screenshot, ...full, snapshot };
}

/** The excluded page that the loaded page moved to, or undefined (`movedToExcluded`). */
function movedToLeftOut(st: PagePassState): string | undefined {
  const { input } = st;
  if (!st.navigated || !input.leftOut?.length) return undefined;
  return movedToExcluded(input.url, st.page.url(), { globs: input.leftOut, ...(input.loginPaths ? { loginPaths: input.loginPaths } : {}), signedIn: signedInOf(input) });
}

async function runPhases(st: PagePassState): Promise<PagePassResult> {
  const { input } = st;
  await navigate(st);
  const refusal = await refusedResult(st);
  if (refusal !== undefined) return refusal;
  await settleOnLanding(st);
  const redirected = await redirectedAsExpected(st);
  if (redirected !== undefined) return redirected;
  const movedTo = movedToLeftOut(st);
  const needsSignIn = signInWall(st);
  // the start of a crawl is checked on the login page of the app; the page of another site is none of it
  if (needsSignIn !== undefined && input.signedOut === 'check') throw new InfraError(noPageWithoutSignIn(input.url, needsSignIn));
  if (movedTo !== undefined || needsSignIn !== undefined) {
    const page: PageResult = { route: input.route, url: input.url, viewport: input.width, kind: 'page', status: st.status, durationMs: Date.now() - st.started, metrics: {} };
    return { page, findings: [], links: [], ...(movedTo === undefined ? { needsSignIn } : { movedTo }), warnings: st.warnings };
  }
  await collectChecks(st);

  const raw = pageFindings(st);
  const metrics = await evaluateChecks(st, raw);
  const stopped = stoppedRequestWarning(st.stoppedRequests, raw.map((r) => r.finding));
  if (stopped !== undefined) st.warnings.push(stopped);
  const read = await readPage(st);

  const rels = { screenshot: read.screenshot, requestLog: `requests/${input.key}.json`, trace: `traces/${input.key}.zip` };
  // `security` is advisory and reads headers and text that the trace holds unmasked: alone, it saves none
  const hasReal = raw.some((r) => r.finding.suppressedBy === undefined && r.finding.checkId !== 'security');
  const unpictured = attachEvidence(st, raw, rels, hasReal);
  const appVersion = await readAppVersion(st);
  const siteRead = await readSite(st);
  const { logSaved, traceSaved } = await saveRecording(st, rels, hasReal, read.frozenLog, unpictured);
  const findings = await addPictures(st, unpictured);
  const site = await siteOf(st, siteRead);
  // last of all: a check that presses keys must not move what another read or pictured (D602)
  const probed = attachEvidence(st, await probeSessions(st), { ...rels, screenshot: read.screenshot }, false);
  if (!logSaved) for (const finding of probed) delete finding.evidence.requestLog;
  findings.push(...(await addPictures(st, probed)));

  const result: PageResult = {
    route: input.route,
    url: input.url,
    viewport: input.width,
    kind: 'page',
    status: st.status,
    durationMs: Date.now() - st.started,
    metrics,
  };
  if (logSaved) result.requestLog = rels.requestLog;
  if (read.screenshot) result.screenshot = read.screenshot;
  if (read.screenshotFull) result.screenshotFull = read.screenshotFull;
  if (read.screenshotParts.length > 0) result.screenshotParts = read.screenshotParts;
  if (read.innerScroller) result.innerScroller = true;
  if (read.slicesEnd) result.slicesEnd = read.slicesEnd;
  if (read.snapshot) result.snapshot = read.snapshot;
  if (traceSaved) result.trace = rels.trace;
  if (st.incomplete.size > 0) result.incomplete = [...st.incomplete];
  if (st.capped.size > 0) result.capped = [...st.capped].sort();
  const skipped = st.skippedPaths.list();
  if (skipped) result.skippedPaths = skipped;
  // the checks ran on another page than the one asked for: the report says so beside them (D571)
  const moved = st.navigated && st.landing === null ? movedPlace(input.url, st.page.url()) : undefined;
  if (moved !== undefined) result.redirect = { to: moved.to, expected: false };
  return {
    page: result,
    findings,
    links: read.pageLinks,
    ...(read.unread ? { linksUnread: true as const } : {}),
    ...(read.longLinks ? { longLinks: true as const } : {}),
    ...(read.excludedLinks.size > 0 ? { excludedPaths: [...read.excludedLinks].sort() } : {}),
    ...(appVersion ? { appVersion } : {}),
    ...(site ? { site } : {}),
    ...(st.runFacts.size > 0 ? { runFacts: [...st.runFacts].sort() } : {}),
    warnings: st.warnings,
  };
}

export async function runPagePass(input: PagePassInput): Promise<PagePassResult> {
  const env: PagePassEnv = await openPagePass(input);
  const { context } = env;
  try {
    // tracing first: sendAccessTo sets the credentials, and a trace writes the options it starts with out in clear
    await context.tracing.start({ screenshots: true, snapshots: true });
    await sendAccessTo(context, input.http, env.origin);
    // only a spec author chooses a page whose path looks destructive: nobody chose a URL that a crawl found
    if (env.guard) {
      const own = input.crawl === true ? {} : { allowNavigationTo: input.url };
      await guardDestructiveRequests(context, env.origin, env.skippedPaths, { ...own, stoppedRequests: env.stoppedRequests });
    }
    await input.onContext?.(context);
    const st: PagePassState = {
      ...env,
      ...(await startAttempt(env)),
      stalled: false,
      status: null,
      navigated: false,
      navigationError: null,
      documentVersionHeader: null,
      refused: undefined,
      landing: null,
      idleTimedOut: false,
    };
    return await runPhases(st);
  } finally {
    // a context of a page that is stuck may not close either: the pass ends without it rather than never
    await bounded(context.close(), env.readMs).catch((e: unknown) => {
      if (!(e instanceof ReadTimeout)) throw e;
    });
  }
}
