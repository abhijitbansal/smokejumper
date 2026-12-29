import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { matchesExcludeGlobs } from '@smokejumper/spec';
import { captureAriaSnapshot } from './aria';
import { readPlaces, type PlacedPicture, type PlacesRead } from './page-places';
import { savedPageText } from './page-text';
import { cleanAppVersion } from './app-version';
import { destructiveRoute, maskPath } from './destructive-paths';
import { addressPaths, isHashPage, routeOfUrl } from './hash-page';
import type { PagePassResult } from './page-pass';
import { bounded, ReadTimeout, stall, type PagePassState } from './page-pass-state';
import { drawSkipped, findScroller, FULL_PAGE_MAX_HEIGHT, hiddenIn, scrollThrough, sliceHeightOf, takeScrollerSlices, takeSlices, hasDrawn, undraw, type Slices } from './page-slices';
import type { RequestLogEntry } from './request-log';

/** The page text saved with each page pass (D232): at most this many characters, and this long to capture. */
export const SNAPSHOT_MAX_CHARS = 200_000;
export const SNAPSHOT_TIMEOUT_MS = 10_000;
/** A full-page picture is cut to this size (defined beside the slices, which end where it does). */
export { FULL_PAGE_MAX_HEIGHT };
export const FULL_PAGE_MAX_WIDTH = 4_000;
export const FULL_PAGE_TIMEOUT_MS = 15_000;
/** With less of the run's time left than this, a page is not scrolled or sliced for its full-page picture. */
const SCROLL_MIN_TIME_LEFT_MS = 30_000;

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

/** A longer link is not followed: nothing else limits what a page writes behind a `#`, and each link is read many times. */
const MAX_LINK_CHARS = 8000;

/**
 * The same-origin links the page lists, without fragments except one that names a page (`#/…`, D452); a logout or delete
 * link and an excluded one are named, not kept. `longLinks` says that one was too long to keep.
 */
function pageLinksOf(st: PagePassState, hrefs: string[], excludedLinks: Set<string>): { links: string[]; longLinks?: true } {
  const { input, excludes, guard } = st;
  const pageOrigin = new URL(st.page.url()).origin;
  const seen = new Set<string>();
  let long = false;
  for (const href of hrefs) {
    let u: URL;
    try {
      u = new URL(href);
    } catch {
      continue;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
    if (u.origin !== pageOrigin && !input.linkOrigins?.includes(u.origin)) continue;
    if (!isHashPage(u)) u.hash = '';
    if (u.href.length > MAX_LINK_CHARS) {
      long = true;
      continue;
    }
    const paths = addressPaths(u);
    // a link to a logout or delete path is neither probed nor crawled by a pass with credentials; the report names it
    // on the safety list, also when a built-in exclude matches it too (D304): that list is checked first
    if (guard && destructiveRoute(u) !== undefined) {
      st.skippedPaths.add(routeOfUrl(u));
      continue;
    }
    if (paths.some((path) => matchesExcludeGlobs(excludes, path))) {
      excludedLinks.add(maskPath(routeOfUrl(u)));
      continue;
    }
    seen.add(u.href);
  }
  return { links: [...seen], ...(long ? { longLinks: true as const } : {}) };
}

/**
 * The page's links, and the paths of the links an exclude glob dropped. Nothing from a page that did not load, landed
 * elsewhere or stalled, or whose read failed: `unread` says so.
 */
export async function readLinks(st: PagePassState): Promise<{ pageLinks: string[]; excludedLinks: Set<string>; unread: boolean; longLinks?: true }> {
  let pageLinks: string[] = [];
  let longLinks: true | undefined;
  const excludedLinks = new Set<string>();
  let unread = true;
  if (st.navigated && st.landing === null && !st.stalled) {
    try {
      const hrefs = await bounded(
        st.page.evaluate(() => Array.from(document.querySelectorAll('a[href]')).map((a) => (a as HTMLAnchorElement).href)),
        st.readMs,
      );
      ({ links: pageLinks, longLinks } = pageLinksOf(st, hrefs, excludedLinks));
      unread = false;
    } catch (e) {
      if (e instanceof ReadTimeout) await stall(st, 'the links');
      else if (!st.stalled) st.warnings.push(`could not read links: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  return { pageLinks, excludedLinks, unread, ...(longLinks ? { longLinks } : {}) };
}

/** The screenshot of the page, relative to the run folder. */
export async function takePageScreenshot(st: PagePassState): Promise<string | undefined> {
  if (!(st.navigated && !st.stalled)) return undefined;
  const rel = `screenshots/${st.input.key}.png`;
  try {
    await st.page.screenshot({ path: join(st.input.runDir, rel), timeout: 10_000 });
    return rel;
  } catch (e) {
    st.warnings.push(`screenshot failed: ${(e as Error).message.split('\n')[0]}`);
    return undefined;
  }
}

/** What the full-page capture of one pass gives: the whole page, its slices and the request log as it stood before. */
export interface FullPageCapture {
  screenshotFull: string | undefined;
  screenshotParts: string[];
  frozenLog: RequestLogEntry[] | undefined;
  /** a box scrolls inside the page: the full picture is its first screen, and slices are of the box */
  innerScroller?: true;
  /** where the slices stop short of the page */
  slicesEnd?: Slices['end'];
  /** the part of the page that each picture shows; none when a box scrolls inside the page, whose slices are of the box */
  pictured?: PlacedPicture[];
  /** where the texts stood while the pictures were taken, when blocks were drawn for them that the page draws only in view */
  drawnPlaces?: PlacesRead;
  /** the page is no longer the one that was asked for: no picture of it was kept, and its text is not taken either */
  moved?: true;
}

/** Where a page is now, when that is not the origin and path it had: in words for the warning, the path masked. */
function movedTo(before: URL, now: string): string | undefined {
  const at = new URL(now);
  if (at.origin !== before.origin) return 'to another origin';
  const place = (url: URL): string => (isHashPage(before) ? routeOfUrl(url) : url.pathname);
  return place(at) === place(before) ? undefined : `to ${maskPath(place(at))}`;
}

/** The warning and the capture of a page that moved: what was written of it is removed, so that no zip of the run takes it. */
async function dropMoved(st: PagePassState, where: string, files: readonly string[], frozenLog: RequestLogEntry[]): Promise<FullPageCapture> {
  for (const file of files) await rm(join(st.input.runDir, file), { force: true });
  st.warnings.push(`the full-page picture, its slices and the page text were dropped: the page moved ${where} while they were taken`);
  return { screenshotFull: undefined, screenshotParts: [], frozenLog, moved: true };
}

/** Whether this pass is at the narrowest or the widest width of the run: only those save slices. With no widths given, it is. */
const atAnEnd = ({ runWidths, width }: PagePassState['input']): boolean =>
  runWidths === undefined || runWidths.length === 0 || width === Math.min(...runWidths) || width === Math.max(...runWidths);

/** The whole page as it stands, at most `FULL_PAGE_MAX_WIDTH` by `FULL_PAGE_MAX_HEIGHT`; its size is what was taken. */
async function takeWholePage(st: PagePassState, rel: string): Promise<{ width: number; height: number; pageHeight: number }> {
  const doc = await bounded(
    st.page.evaluate(() => ({
      width: Math.max(document.documentElement.scrollWidth, window.innerWidth),
      height: Math.max(document.documentElement.scrollHeight, window.innerHeight),
    })),
    st.readMs,
  );
  const shown = { width: Math.min(doc.width, FULL_PAGE_MAX_WIDTH), height: Math.min(doc.height, FULL_PAGE_MAX_HEIGHT) };
  await st.page.screenshot({ path: join(st.input.runDir, rel), fullPage: true, scale: 'css', clip: { x: 0, y: 0, ...shown }, timeout: FULL_PAGE_TIMEOUT_MS, ...hiddenIn(st) });
  return { ...shown, pageHeight: doc.height };
}

/**
 * The whole page and its slices, taken only on the page the spec asked for, like the text snapshot below. The page is
 * scrolled first so lazy content is there, and a full-page capture resizes the viewport, which starts lazy loads too:
 * the request log is frozen before both, so what they caused is in no request log entry (a deep copy, because a late
 * response would still write into the live entries). Near the end of the run's time it is neither scrolled nor sliced.
 * A page that moves to another origin or path while it is scrolled or pictured keeps no picture of the other one.
 */
export async function takeFullPageScreenshot(st: PagePassState): Promise<FullPageCapture> {
  const { input } = st;
  if (!(input.fullPage === true && st.navigated && st.landing === null && !st.stalled)) return { screenshotFull: undefined, screenshotParts: [], frozenLog: undefined };
  const fullRel = `screenshots/${input.key}-full.png`;
  let screenshotFull: string | undefined;
  let taken: Slices = { parts: [] };
  let pictured: PlacedPicture[] = [];
  let drawnPlaces: PlacesRead | undefined;
  await st.recorder.settle();
  const frozenLog = structuredClone(st.recorder.entries);
  const before = new URL(st.page.url());
  const deadline = input.perf?.deadline;
  const short = deadline !== undefined && deadline - Date.now() < SCROLL_MIN_TIME_LEFT_MS;
  if (short) st.warnings.push(`the page was not scrolled or sliced for its full-page picture: under ${SCROLL_MIN_TIME_LEFT_MS / 1000} s of the run is left`);
  // looked for also when nothing is scrolled: a reader must know that the full picture of such a page is its first screen
  const box = await findScroller(st);
  if (!short && !st.stalled) await scrollThrough(st, box, atAnEnd(input));
  if (st.stalled) return { screenshotFull, screenshotParts: taken.parts, frozenLog };
  const scrolledAway = movedTo(before, st.page.url());
  if (scrolledAway !== undefined) return dropMoved(st, scrolledAway, [], frozenLog);
  const drawn = await drawSkipped(st);
  if (st.stalled) return { screenshotFull, screenshotParts: taken.parts, frozenLog };
  try {
    const shown = await takeWholePage(st, fullRel);
    screenshotFull = fullRel;
    if (!short && atAnEnd(input)) taken = box ? await takeScrollerSlices(st, box) : await takeSlices(st, shown, shown.pageHeight, join(input.runDir, fullRel));
    const high = sliceHeightOf(st);
    const slices = taken.parts.map((path, i) => ({ path, x: 0, y: i * high, width: shown.width, height: Math.min(high, shown.height - i * high) }));
    // a block at its real height moves what stands below it: the places in the pictures are those of now
    if (await hasDrawn(st, drawn)) drawnPlaces = await readPlaces(st);
    if (!box) pictured = [...slices, { path: fullRel, x: 0, y: 0, width: shown.width, height: shown.height }];
  } catch (e) {
    if (e instanceof ReadTimeout) await stall(st, 'the size of the page');
    else if (!st.stalled) st.warnings.push(`full-page screenshot failed: ${(e as Error).message.split('\n')[0]}`);
  } finally {
    await undraw(st, drawn);
  }
  // again after the last picture: a timer, or a scroll of the slices, may have moved the page on while they were taken
  const away = movedTo(before, st.page.url());
  if (away !== undefined) return dropMoved(st, away, [...(screenshotFull === undefined ? [] : [screenshotFull]), ...taken.parts], frozenLog);
  const boxed = box ? { innerScroller: true as const } : {};
  return { screenshotFull, screenshotParts: taken.parts, frozenLog, pictured, ...(drawnPlaces === undefined ? {} : { drawnPlaces }), ...boxed, ...(taken.end === undefined ? {} : { slicesEnd: taken.end }) };
}

/**
 * The page text for the review pack (D232). Not taken on a page that landed elsewhere (another origin, the login
 * page): that is not the page the spec asked for. The same redaction as every other run artifact (D178).
 */
export async function takeSnapshot(st: PagePassState): Promise<string | undefined> {
  if (!(st.navigated && st.landing === null && !st.stalled)) return undefined;
  const rel = `snapshots/${st.input.key}.yml`;
  try {
    const text = savedPageText(await captureAriaSnapshot(st.page, Infinity, SNAPSHOT_TIMEOUT_MS), SNAPSHOT_MAX_CHARS, st.input.scrub);
    await mkdir(join(st.input.runDir, 'snapshots'), { recursive: true });
    await writeFile(join(st.input.runDir, rel), text);
    return rel;
  } catch (e) {
    st.warnings.push(`snapshot failed: ${(e as Error).message.split('\n')[0]}`);
    return undefined;
  }
}

/**
 * The app's version (D347), the last read before the trace stops; only the pictures of the findings come after it, and a
 * page which makes this read hang is closed and has none. The read is an array of four values, each cut in the page and tested again in Node (`firstAppVersion`);
 * the header of the document response needs no page. It makes no request. It is optional, so it has one read bound and
 * not the stall guard's patience: a page can make this one read, and no other, wait for ever while it answers every probe
 * (a `then` method that only an array of four entries has), and `guarded` would wait for a phase. A failure, a stall
 * included, gives no result, no warning and no `incomplete` entry; a read that did not end closes the page.
 */
export async function readAppVersion(st: PagePassState): Promise<PagePassResult['appVersion']> {
  if (!(st.input.readAppVersion === true && st.navigated && st.landing === null && !st.stalled && new URL(st.page.url()).origin === st.origin)) return undefined;
  try {
    const fromPage = await bounded(
      st.page.evaluate((max): Array<string | null> => {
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
      st.readMs,
    );
    return firstAppVersion(fromPage, st.documentVersionHeader);
  } catch (e) {
    // the page is stuck, or answers this read with a promise that never ends: close it, as a stall does, but record nothing
    if (e instanceof ReadTimeout) await bounded(st.page.close(), st.readMs).catch(() => undefined);
    return undefined;
  }
}
