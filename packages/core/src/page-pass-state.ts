import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { CHECK_KEYS, matchesExcludeGlobs, type ChecksConfig, type Suppression } from '@smokejumper/spec';
import { createSkippedPaths, isDestructivePath, recordSkippedProbes } from './destructive-paths';
import { httpContextOptions } from './http-access';
import type { LandingProblem } from './landing';
import { STALL_WARNING_PREFIX } from './pass-warnings';
import type { PagePassInput } from './page-pass';
import type { refuseGuardedLoad } from './pre-load-probe';
import { recordRequests, type RequestRecorder } from './request-log';
import { NETWORK_IDLE_MS } from './timeouts';
import { viewportFor } from './viewport';
import type { CheckPlugin, CheckSession, LinkStatusCache } from './types';

// The most one read of the page may take (D291). A page that stops its own main thread answers no read at all, and a
// read through Playwright has no limit of its own, so each read of the pass (the links, a crop, the size of the page) is
// raced against this. A check's `collect` and `evaluate` may legitimately be long (links are probed), so after this long
// a trivial read of the page is asked for, and only the lack of an answer to that, within this time, is a stall.
export const READ_TIMEOUT_MS = 20_000;

export const DEFAULT_EXCLUDES = ['**/logout*', '**/log-out*', '**/signout*', '**/sign-out*'];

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

/** Whether an address holds a user or a password before its host (`https://ann:pw@preview.test`), which a browser signs in with. */
export function addressHasUserInfo(address: string | undefined): boolean {
  if (address === undefined || !URL.canParse(address)) return false;
  const { username, password } = new URL(address);
  return username !== '' || password !== '';
}

/**
 * Nothing in the pass could sign the visitor in: no saved sign-in, no spec that signs in, no header or password of `http`
 * (`ignoreHTTPSErrors` alone is no access) and none in the address. A check is told so, and only then may it take a 401 for
 * expected (D455).
 */
export function isAnonymous({ storageState, signedInBySpec, http, url, baseURL }: Pick<PagePassInput, 'storageState' | 'signedInBySpec' | 'http' | 'baseURL'> & { url?: string }): boolean {
  if (storageState !== undefined || signedInBySpec === true || addressHasUserInfo(url) || addressHasUserInfo(baseURL)) return false;
  return Object.keys(http?.headers ?? {}).length === 0 && http?.credentials === undefined;
}

export class ReadTimeout extends Error {}
/** A wait that ended without a stall: the page was closed, or a check is still running after `phaseMs` on a page that answers. */
export class GaveUp extends Error {}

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
export async function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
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

/**
 * Closes the page of a failed first load: that cancels a navigation that is still pending, which would swallow the retry.
 * The retry has a page of its own, so a close that never answers (Playwright sometimes gives none right after a navigation)
 * is waited for `readMs` and then left behind, with a warning.
 */
export async function closeBeforeRetry(page: Page, readMs: number, warnings: string[]): Promise<void> {
  await bounded(page.close(), readMs).catch((closeError: unknown) => {
    warnings.push(`could not close the page before the navigation retry: ${(closeError as Error).message.split('\n')[0]}`);
  });
}

type Sessions = Array<{ plugin: CheckPlugin; session: CheckSession }>;

/** What a page pass holds from the moment its browser context is open: its inputs, its bounds and the sets its phases share. */
export interface PagePassEnv {
  input: PagePassInput;
  started: number;
  warnings: string[];
  navigationMs: number;
  networkIdleMs: number;
  settleMs: number;
  readMs: number;
  phaseMs: number;
  passMs: number;
  passUntil: number;
  traceMs: number;
  viewport: ReturnType<typeof viewportFor>;
  excludes: string[];
  origin: string;
  guard: boolean;
  skippedPaths: ReturnType<typeof createSkippedPaths>;
  /** The paths (masked) of the `fetch` and script requests the guard stopped: see `stoppedRequestWarning`. */
  stoppedRequests: Set<string>;
  links: LinkStatusCache;
  isSkippedPath: (pathname: string) => boolean;
  context: BrowserContext;
  /** Checks that threw: the page may not be called clean for them (D140). */
  incomplete: Set<string>;
  /** Checks whose `collect` did not finish: their `evaluate` would work from half a read, so it is not called. */
  unread: Set<string>;
  /** Rule ids and check ids whose findings on this page are not all there (`CheckSession.capped`; a check that answered after a stall). */
  capped: Set<string>;
  /** What the checks say this page shows about the run (`CheckSession.runFacts`). */
  runFacts: Set<string>;
}

/** The page pass as it goes: the environment, the attempt's page, and what the phases found. */
export interface PagePassState extends PagePassEnv {
  page: Page;
  recorder: RequestRecorder;
  sessions: Sessions;
  /**
   * A page that gave no answer to a read within `readMs` is stuck (a loop on its main thread): every other read would
   * wait behind it too. It is closed, which ends what is pending, and the rest of the pass reads nothing from it. A
   * warning says so. Every check that needs the page and could not finish is `incomplete`, as one that threw is (D140,
   * D291, D292): the one that stalled, and each one that needs the page and runs after it. A check that says it needs no
   * page (`needsPage: false`) is not, and is asked for what it holds. The exit code follows the rule for `incomplete`.
   */
  stalled: boolean;
  status: number | null;
  navigated: boolean;
  navigationError: string | null;
  /** The `x-app-version` header of the document response, read only when the pass was asked for the app's version. */
  documentVersionHeader: string | null;
  /** The pre-load probe's refusal, when the guard refused the page. */
  refused: Awaited<ReturnType<typeof refuseGuardedLoad>> | undefined;
  landing: LandingProblem | null;
  idleTimedOut: boolean;
}

/** Everything before the first request: the inputs and bounds, the output folders and a browser context. */
export async function openPagePass(input: PagePassInput): Promise<PagePassEnv> {
  const started = Date.now();
  const readMs = input.timeouts?.readMs ?? READ_TIMEOUT_MS;
  const passMs = input.timeouts?.passMs ?? PASS_ROUNDS * readMs;
  const excludes = [...DEFAULT_EXCLUDES, ...input.excludes];
  const guard = input.guardDestructive === true;
  const viewport = viewportFor(input.width, input.screens);
  const skippedPaths = createSkippedPaths();
  const env = {
    input,
    started,
    warnings: [] as string[],
    navigationMs: input.timeouts?.navigationMs ?? 30_000,
    networkIdleMs: input.timeouts?.networkIdleMs ?? NETWORK_IDLE_MS,
    settleMs: input.timeouts?.settleMs ?? 500,
    readMs,
    phaseMs: input.timeouts?.phaseMs ?? PHASE_ROUNDS * readMs,
    passMs,
    passUntil: started + passMs,
    // saving a trace of a healthy page can take longer than one read, so it has a bound of its own
    traceMs: input.timeouts?.traceMs ?? Math.max(readMs, READ_TIMEOUT_MS),
    viewport,
    excludes,
    origin: new URL(input.url).origin,
    guard,
    skippedPaths,
    stoppedRequests: new Set<string>(),
    links: recordSkippedProbes(input.links, skippedPaths),
    isSkippedPath: (pathname: string): boolean => matchesExcludeGlobs(excludes, pathname) || (guard && isDestructivePath(pathname)),
    incomplete: new Set<string>(),
    unread: new Set<string>(),
    capped: new Set<string>(),
    runFacts: new Set<string>(),
  };
  await Promise.all(['screenshots', 'requests', 'traces'].map((d) => mkdir(join(input.runDir, d), { recursive: true })));
  const context = await input.browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    isMobile: viewport.isMobile,
    hasTouch: viewport.isMobile,
    ...(input.colorScheme ? { colorScheme: input.colorScheme } : {}),
    ...(input.storageState !== undefined ? { storageState: input.storageState } : {}),
    ...httpContextOptions(input.http),
  });
  return { ...env, context };
}

export function noteThrown(env: PagePassEnv, checkId: string, phase: string, e: unknown): void {
  env.warnings.push(`check ${checkId} failed during ${phase}: ${(e as Error).message.split('\n')[0]}`);
  env.incomplete.add(checkId);
}

export const unfinished = (env: PagePassEnv, checkId: string): void => {
  env.incomplete.add(checkId);
  env.unread.add(checkId);
};

/**
 * Each attempt gets its own page and its own check sessions, so a request that failed during a
 * discarded attempt never reaches a check's findings or the request log (D139).
 */
export async function startAttempt(env: PagePassEnv): Promise<{ page: Page; recorder: RequestRecorder; sessions: Sessions }> {
  const { input } = env;
  const attemptPage = await env.context.newPage();
  // the recorder comes first: a check reads this attempt's log through `requests` once collect() runs
  const attemptRecorder = recordRequests(attemptPage, undefined, input.scrub, input.timeouts?.logReadMs);
  const attemptSessions: Sessions = input.checks.map((plugin) => ({
    plugin,
    session: plugin.create({
      route: input.route,
      url: input.url,
      origin: env.origin,
      viewport: env.viewport,
      suppressions: suppressionsFor(input.checksConfig, plugin.id),
      devServer: input.devServer,
      phase: () => 'load',
      links: env.links,
      excludes: env.excludes,
      isSkippedPath: env.isSkippedPath,
      ...(input.apiOrigins ? { apiOrigins: input.apiOrigins } : {}),
      ...(duplicateCrossOriginFor(input.checksConfig) ? { duplicateCrossOrigin: true } : {}),
      ...(isAnonymous(input) ? { anonymous: true } : {}),
      ...(input.excludeQuery ? { excludeQuery: input.excludeQuery } : {}),
      ...(input.loginPaths ? { loginPaths: input.loginPaths } : {}),
      requests: () => attemptRecorder.entries,
      ...(input.perf ? { perf: input.perf } : {}),
      ...(input.security ? { security: input.security } : {}),
      ...(input.a11y ? { a11y: input.a11y } : {}),
    }),
  }));
  // a check whose setup threw is dropped from this attempt and counted incomplete (D140, D207)
  const ready: Sessions = [];
  for (const entry of attemptSessions) {
    try {
      await entry.session.setup(attemptPage);
      ready.push(entry);
    } catch (e) {
      noteThrown(env, entry.plugin.id, 'setup', e);
    }
  }
  return { page: attemptPage, recorder: attemptRecorder, sessions: ready };
}

/**
 * `work` (a check's phase, a read), bounded by the page's answers and not by its own length: a check may take long
 * (it probes links, it waits to settle). When `work` is still pending after `readMs`, a trivial read of the page is
 * asked for, one that returns an array, as a check's reads do. An answer, or an error that is no hang (the page is
 * navigating), means the wait goes on; none within `readMs` is a stall and throws `ReadTimeout`. A page that is
 * closed, a wait of `phaseMs` for this check, or one of `passMs` for the whole pass, that the page keeps answering,
 * throws `GaveUp`.
 */
export async function guarded<T>(st: PagePassState, work: Promise<T>): Promise<T> {
  const { readMs, phaseMs, passMs } = st;
  const until = Date.now() + phaseMs;
  for (;;) {
    try {
      return await bounded(work, readMs);
    } catch (e) {
      if (!(e instanceof ReadTimeout)) throw e;
      if (st.page.isClosed()) throw new GaveUp('the page was closed while the check ran');
      // An array: Playwright waits for a result that has a `then` method, and a page can give every object, or every
      // array, one. A read that returns a plain value would answer on such a page while every read of a check hangs.
      const stuck = await bounded(st.page.evaluate(() => [0]), readMs).then(
        () => false,
        (error: unknown) => error instanceof ReadTimeout,
      );
      if (stuck) throw e;
      if (Date.now() >= st.passUntil) throw new GaveUp(`the page pass did not finish within ${passMs / 1000} s although the page answers`);
      if (Date.now() >= until) throw new GaveUp(`the check did not finish within ${phaseMs / 1000} s although the page answers`);
    }
  }
}

/** The page did not answer a read: close it, say so once, and let the rest of the pass read nothing from it. */
export async function stall(st: PagePassState, what: string): Promise<void> {
  if (st.stalled) return;
  st.stalled = true;
  st.warnings.push(`${STALL_WARNING_PREFIX} within ${st.readMs / 1000} s (${what}); it was closed and its other reads were skipped`);
  await bounded(st.page.close(), st.readMs).catch(() => undefined);
}
