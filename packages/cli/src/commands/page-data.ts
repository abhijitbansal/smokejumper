import {
  addressPaths,
  bounded,
  captureAriaSnapshot,
  createSkippedPaths,
  guardDestructiveRequests,
  guardOrigin,
  hasHttpAccess,
  httpContextOptions,
  destructiveRoute,
  isDestructivePath,
  maskPath,
  READ_TIMEOUT_MS,
  ReadTimeout,
  redactText,
  redirectIntoLeftOut,
  refuseBeforeLoad,
  skipDestructiveHop,
  routeOfUrl,
  sendAccessTo,
} from '@smokejumper/core';
import { matchesExcludeGlobs, type HttpOptions, type Screen } from '@smokejumper/spec';
import type { Browser, BrowserContext, CDPSession, Frame, Page, Request } from 'playwright';

export interface Crawled {
  url: string;
  pathname: string;
  title: string;
  ariaSnapshot: string;
  links: string[];
  screenshot?: Buffer;
  /** the page at the narrow screen, when that is another width */
  narrowScreenshot?: Buffer;
  /** those of `links` that open a new tab; read with `screens` */
  newTabLinks?: string[];
  /** those of `links` that the wide page shows and the page at the narrow screen does not */
  narrowHiddenLinks?: string[];
}

/** The start of the `error` of a page that was refused because it ended on, or was sent to, another origin. */
export const OFF_ORIGIN_ERROR = 'redirected to another origin';

/**
 * Why a page is not visited when `http.headers` or `http.credentials` go with the request: a run that sends them never
 * requests a logout or delete path (D304), and `plan` and the drafts of `run --changed` are part of it.
 */
export const DESTRUCTIVE_WITH_ACCESS = 'it is a logout or delete path, which a run that sends http.headers or http.credentials never requests';

/** The start of the `error` of a page whose redirect chain leads into a logout or delete path (R1); the path follows, masked. */
export const REDIRECTS_INTO_DESTRUCTIVE = 'it redirects to a logout or delete path';
const redirectsIntoDestructive = (pathname: string): string =>
  `${REDIRECTS_INTO_DESTRUCTIVE} (${maskPath(pathname)}), which a run that sends http.headers or http.credentials never requests`;

/** The start of the `error` of a page whose redirect chain leads to a query that acts; the route follows, masked, and no value of the query. */
export const REDIRECTS_INTO_ACTING = 'it redirects to an address that acts by its query';
const redirectsIntoActing = (route: string): string =>
  `${REDIRECTS_INTO_ACTING} (${maskPath(route)}, crawl.excludeQuery), which a run that sends http.headers or http.credentials never requests`;

/** The start of the `error` of a page that a redirect (a hop of the chain, or where it lands) leads into an excluded path; the path follows, redacted. */
export const REDIRECTS_INTO_EXCLUDED = 'redirected to the excluded path';
export const redirectsIntoExcluded = (pathname: string): string => `${REDIRECTS_INTO_EXCLUDED} ${redactText(pathname)}`;
export const EXCLUDED_BESIDE = 'it has a frame or opens a window on the excluded path';
const excludedBeside = (pathname: string): string => `${EXCLUDED_BESIDE} ${redactText(pathname)}`;

/**
 * The start of the `error` of a page whose redirect chain the probe could not follow to its end (more than 5 redirects, a
 * timeout or a network error): the browser would follow it, with the header on every hop, so the page is not loaded (B1).
 * The probe's own error is not repeated: it quotes the address.
 */
export const REDIRECT_CHAIN_NOT_FOLLOWED = 'its redirect chain could not be followed to its end';
const REDIRECT_CHAIN_UNSEEN = `${REDIRECT_CHAIN_NOT_FOLLOWED}, and a run that sends http.headers or http.credentials never loads a page it cannot see the end of`;

/**
 * Why `url` is not loaded when a redirect from it leads into a logout or delete path, or cannot be shown not to, else
 * undefined. The browser does not hand a redirect hop to a route, so the guard of the context cannot stop it: the page is
 * asked by hand first, hop by hop, with the same probe `run` uses for a link (`createLinkStatusCache` with the core list).
 * The probe sends the page's origin its `http` options, never a request to a hop on the list, and leaves the chain at the
 * first other origin. A chain that leaves the origin is not loaded either: the headers are re-applied on every later hop,
 * so it could come back into a logout path through a hop the probe never sees (B2). A probe that cannot finish refuses.
 */
async function refusalBeforeLoad(url: string, http: HttpOptions | undefined, excludes: readonly string[], excludeQuery: readonly string[]): Promise<string | undefined> {
  // an exclude glob is the user's never-visit list: the chain stops before such a hop as before a logout path (D352)
  // a hop into a hash page is judged by the path behind its hash too: the server never sees it, a client router acts on it
  const asked = new URL(url);
  const isExcluded = (hop: URL): boolean => addressPaths(hop).some((path) => matchesExcludeGlobs(excludes, path));
  // as a pass of `run`: a hop behind a hash whose query holds a parameter of `crawl.excludeQuery` acts too (D438)
  const acts = skipDestructiveHop(url, excludeQuery);
  const refusal = await refuseBeforeLoad(url, { ...(http ? { http } : {}), skip: (hop) => destructiveRoute(hop, asked) !== undefined || isExcluded(hop) || acts(hop) });
  if (refusal === undefined) return undefined;
  if (refusal.kind === 'stopped') {
    const stopped = new URL(refusal.at);
    const destructive = destructiveRoute(stopped, asked);
    if (destructive !== undefined) return redirectsIntoDestructive(destructive);
    return isExcluded(stopped) ? redirectsIntoExcluded(routeOfUrl(stopped)) : redirectsIntoActing(routeOfUrl(stopped));
  }
  // the origin only: an identity provider's address carries state, nonce and client_id (D178)
  if (refusal.kind === 'left-origin') return `${OFF_ORIGIN_ERROR} (${new URL(refusal.landed).origin})`;
  return REDIRECT_CHAIN_UNSEEN;
}

/**
 * The start of the `error` of a page that loaded and could not be read. Fixed words follow it, never the browser's own: the
 * error goes into the report and the copy that is sent, and a message of the browser may quote the page or a path.
 */
export const PAGE_NOT_READ = 'the page could not be read';
function notRead(e: unknown): string {
  if (e instanceof ReadTimeout) return `${PAGE_NOT_READ}: it gave no answer in time`;
  const moved = /context was destroyed|navigat/i.test((e as Error).message);
  return `${PAGE_NOT_READ}: ${moved ? 'it reloaded or moved while it was read' : 'the browser reported an error'}`;
}

/** A visit that gives no page. `opened`: the app answered and the page loaded, and was refused after that (D427). */
export interface NotCrawled {
  status: number | null;
  error?: string;
  opened?: true;
}

/** One read of the page, given at most this long: the page may keep its own thread busy without end. */
type Read = <T>(work: Promise<T>) => Promise<T>;

/** The addresses of the links that are drawn, at the size the page has now. */
const shownLinks = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('a[href]'))
      .filter((a) => a.getClientRects().length > 0 && getComputedStyle(a).visibility !== 'hidden')
      .map((a) => (a as HTMLAnchorElement).href),
  );

/** The screens of a config that a planner needs a page at: flows are played at the widest, and an invariant is judged at both. */
export interface PlanScreens {
  wide: Screen;
  narrow: Screen;
}

/** The picture of a page that was made narrow; none when the page went elsewhere at that size, or will not be read. */
async function narrowPicture(page: Page, address: string, read: Read): Promise<Pick<Crawled, 'narrowScreenshot'>> {
  try {
    // the new layout is drawn first, and a page that scrolled as it was made narrow shows its top again
    await read(page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => (window.scrollTo(0, 0), done()))))));
    const narrowScreenshot = await read(page.screenshot({ type: 'png', animations: 'disabled' }));
    return page.url() === address ? { narrowScreenshot } : {};
  } catch {
    return {};
  }
}

/**
 * What a pack says of a page beyond its text and its links' addresses: the marks of the links, and the picture at the narrow
 * screen. It narrows the page, so it is read last. A page that will not say costs these, never the page.
 */
async function narrowed(page: Page, { wide: { width }, narrow: size }: PlanScreens, read: Read): Promise<Pick<Crawled, 'newTabLinks' | 'narrowHiddenLinks' | 'narrowScreenshot'>> {
  const address = page.url();
  try {
    const newTabLinks = await read(page.evaluate(() => Array.from(document.querySelectorAll('a[href][target="_blank"]')).map((a) => (a as HTMLAnchorElement).href)));
    const wide = await read(shownLinks(page));
    await read(page.setViewportSize({ width: size.width, height: size.height }));
    const narrow = new Set(await read(shownLinks(page)));
    const picture = size.width === width ? {} : await narrowPicture(page, address, read);
    return { newTabLinks, narrowHiddenLinks: wide.filter((link) => !narrow.has(link)), ...picture };
  } catch {
    return {};
  }
}

/** What the planner reads of a loaded page: its URL, title, the whole accessibility snapshot, its links and, when asked, a screenshot. */
async function readCrawled(page: Page, final: URL, links: string[], withScreenshot: boolean, read: Read): Promise<Crawled> {
  return {
    url: page.url(),
    pathname: final.pathname.length > 1 ? final.pathname.replace(/\/+$/, '') : final.pathname,
    title: await read(page.title()),
    // the whole text: a caller that writes it somewhere redacts first and cuts after (a cut first can split user info before its "@", D232); the planner prompts cut it themselves
    ariaSnapshot: await read(captureAriaSnapshot(page, Infinity)),
    links,
    ...(withScreenshot ? { screenshot: await read(page.screenshot({ type: 'png' })) } : {}),
  };
}

/** How often the browser is asked again for the windows it has. */
const WINDOWS_POLL_MS = 25;

/**
 * How many windows beside `page` have an address that was not told yet. The browser has an entry for a window before the script that
 * opened it goes on, and tells of its first request when it comes to it; the entry has no address until the window shows a page, so
 * one whose request was answered with nothing stays without (D693).
 */
async function windowsWithNoAddress(session: CDPSession): Promise<number> {
  const { targetInfo: own } = await session.send('Target.getTargetInfo');
  const { targetInfos } = await session.send('Target.getTargets');
  return targetInfos.filter((t) => t.type === 'page' && t.browserContextId === own.browserContextId && t.targetId !== own.targetId && t.url === '').length;
}

/** What `keepOffExcluded` gives: `settle` waits until every window the page opened has asked for its address, `ms` at most. */
interface KeptOff {
  watch(page: Page): void;
  settle(page: Page, ms: number): Promise<void>;
  refusal(): string | undefined;
}

/**
 * Keeps a visit off the excluded paths of `origin` (D424). No document of one is loaded, in the page or a frame; and the
 * first one that was asked for, or that the page showed as its address, is remembered, so a script cannot hide it again with
 * `history.replaceState`. A redirect hop reaches no route, so every request is looked at as well. A `fetch` or an image is no
 * document and stays as it was (D412).
 */
async function keepOffExcluded(context: BrowserContext, origin: string, globs: readonly string[]): Promise<KeptOff> {
  let first: string | undefined;
  let visited: Page | undefined;
  // `beside`: the page did not go there itself; it holds it in a frame or opened a window on it (D427)
  const isExcluded = (address: string, beside: boolean): boolean => {
    if (!URL.canParse(address)) return false;
    const at = new URL(address);
    if (at.origin !== origin || !matchesExcludeGlobs(globs, at.pathname)) return false;
    first ??= beside ? excludedBeside(at.pathname) : redirectsIntoExcluded(at.pathname);
    return true;
  };
  /** The frame of a request; null for the first one of a new window, until the window shows a page. */
  const frameOf = (request: Request): Frame | null => {
    try {
      return request.frame();
    } catch {
      return null;
    }
  };
  const isBeside = (request: Request): boolean => {
    const frame = frameOf(request);
    return frame === null || frame.parentFrame() !== null || frame.page() !== visited;
  };
  /** The first requests of new windows that were heard. */
  const firstRequests = new Set<Request>();
  const isRefused = (request: Request): boolean => request.resourceType() === 'document' && isExcluded(request.url(), isBeside(request));
  context.on('request', (request) => {
    if (frameOf(request) === null) firstRequests.add(request);
    isRefused(request);
  });
  // registered last, so asked first; an empty answer leaves the page or the frame as it was
  await context.route('**/*', (route) => (isRefused(route.request()) ? route.fulfill({ status: 204 }) : route.fallback()));
  return {
    watch: (page) => {
      visited = page;
      page.on('framenavigated', (frame) => isExcluded(frame.url(), frame.parentFrame() !== null));
    },
    settle: async (page, ms) => {
      if (globs.length === 0) return;
      const session = await context.newCDPSession(page);
      const end = Date.now() + ms;
      const heard = (): number => [...firstRequests].filter((request) => frameOf(request) === null).length;
      while (first === undefined && (await windowsWithNoAddress(session)) > heard() && Date.now() < end) await new Promise((done) => setTimeout(done, WINDOWS_POLL_MS));
    },
    refusal: () => first,
  };
}

/**
 * Loads `url` in a context of its own. With `http.headers` or `http.credentials` the page is never a logout or delete path
 * (the caller refuses it first, and it is refused here too) and the context never requests one for the page, as a pass of
 * `run` does (D304): a script that fetches or navigates to such a path gets an empty answer.
 */
export async function visit(
  browser: Browser,
  url: string,
  withScreenshot: boolean,
  http?: HttpOptions,
  excludes: readonly string[] = [],
  leftOut: readonly string[] = [],
  /** `Date.now()` after which the probe of a redirect asks nothing; a caller that has the time budget of a run passes its end */
  deadline?: number,
  /** how long each read of the loaded page, and the close of its context, may take */
  readMs: number = READ_TIMEOUT_MS,
  /** `crawl.excludeQuery`: a visit with http access follows no redirect to a hash whose query holds one of these */
  excludeQuery: readonly string[] = [],
  /** the screens of the config, for a planner: the page is read at the wide one, then narrowed (`narrowed`) */
  screens?: PlanScreens,
): Promise<Crawled | NotCrawled> {
  const read: Read = (work) => bounded(work, readMs);
  const carriesAccess = hasHttpAccess(http);
  if (carriesAccess && addressPaths(new URL(url)).some(isDestructivePath)) return { status: null, error: DESTRUCTIVE_WITH_ACCESS };
  if (carriesAccess) {
    const refused = await refusalBeforeLoad(url, http, excludes, excludeQuery);
    if (refused !== undefined) return { status: null, error: refused };
  } else if (leftOut.length > 0) {
    // a page that `exclude` names is not requested through a redirect either (D412)
    const to = await redirectIntoLeftOut(url, { globs: leftOut, ...(http ? { http } : {}), ...(deadline !== undefined ? { deadline } : {}) });
    if (to !== undefined) return { status: null, error: redirectsIntoExcluded(to) };
  }
  // no service worker: its requests pass the guards below, and it may answer one address with another page (D427)
  const context = await browser.newContext({ viewport: { width: screens?.wide.width ?? 1440, height: screens?.wide.height ?? 900 }, serviceWorkers: 'block', ...httpContextOptions(http) });
  try {
    // the protected preview's headers and credentials go to the visited page's origin only (D154)
    await sendAccessTo(context, http, new URL(url).origin);
    if (carriesAccess) await guardDestructiveRequests(context, new URL(url).origin, createSkippedPaths());
    // a page that sends the visitor to another origin is never opened: the planner would draft the other site
    const guard = await guardOrigin(context, new URL(url).origin);
    // what no script may lead a draft or a planner to (D412): the pages `exclude` names, and, in a run that sends http access, every excluded one (D352)
    const kept = await keepOffExcluded(context, new URL(url).origin, carriesAccess ? [...leftOut, ...excludes] : leftOut);
    const excluded = (): { status: null; error: string } | undefined => {
      const error = kept.refusal();
      return error === undefined ? undefined : { status: null, error };
    };
    const page = await context.newPage();
    kept.watch(page);
    const elsewhere = (origin: string) => ({ status: null, error: `${OFF_ORIGIN_ERROR} (${origin})` });
    let response;
    try {
      response = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
    } catch (e) {
      const blocked = guard.takeBlocked();
      return excluded() ?? (blocked !== null ? elsewhere(blocked) : { status: null, error: (e as Error).message.split('\n')[0] as string });
    }
    /** The loaded page, read; or why nothing of it is handed on. */
    const readLoaded = async (): Promise<Crawled | NotCrawled> => {
      const status = response?.status() ?? null;
      const type = (response?.headers()['content-type'] ?? '').toLowerCase();
      if (status === null || status >= 400 || !type.includes('html')) return excluded() ?? { status };
      await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
      try {
        const links = await read(page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((a) => (a as HTMLAnchorElement).href)));
        // a script may have sent the page on while it settled; the check precedes any snapshot or screenshot
        const foreign = guard.foreignOrigin(page);
        if (foreign !== null) return elsewhere(foreign);
        const final = new URL(page.url());
        // a script that moved the page into a redirect chain is not seen by the probe above: the page is at least never taken as that path
        const destructive = carriesAccess ? destructiveRoute(final, new URL(url)) : undefined;
        if (destructive !== undefined) return { status: null, error: redirectsIntoDestructive(destructive) };
        const hidden = excluded();
        if (hidden !== undefined) return hidden;
        const crawled = await readCrawled(page, final, links, withScreenshot, read);
        const marks = screens === undefined ? {} : await narrowed(page, screens, read);
        // a window that the page opened may be told of only now: the page is judged once each has said where it goes (#36)
        // it ends by itself; the outer limit is for a browser that gives no answer at all
        await bounded(kept.settle(page, readMs), 2 * readMs);
        // a page that moved while it was read is not the one that was asked about: nothing of it is handed on
        return excluded() ?? { ...crawled, ...marks };
      } catch (e) {
        // one route that cannot be read is said so and costs nothing else: not the other routes, not the report of the run
        return { status: null, error: notRead(e) };
      }
    };
    const result = await readLoaded();
    // a server's redirect to another origin loads the other site: no page of the app was opened
    const loadedOwn = response !== null && new URL(response.url()).origin === new URL(url).origin;
    return 'title' in result || !loadedOwn ? result : { ...result, opened: true };
  } finally {
    // a page that is stuck may never let its context close: it is given the same time, and the browser takes it down later
    await bounded(context.close(), readMs).catch(() => undefined);
  }
}
