// Borrow the sign-in of the person's running Chrome (stable, default profile) over CDP, for the kept origins only (D275).
// Chrome shows its own Allow dialog before it answers. A port of make-demo's chrome-attach.mjs. Nothing here prints, and
// no error carries the text of a browser error: a protocol error can quote a cookie (D276).
import { readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { chromium } from 'playwright';
import type { StorageState } from '@smokejumper/core';

export const CHROME_NOT_OPEN =
  'Chrome is not open for this, or remote debugging is off: open chrome://inspect/#remote-debugging in Chrome 144 or later, turn it on, then run this again.';
export const CHROME_PORT_UNREADABLE =
  "this program may not read Chrome's DevToolsActivePort (permission denied; on a Mac a privacy or security setting can do this): ask the user for the port shown at chrome://inspect/#remote-debugging (usually 9222), then run this again with --endpoint ws://127.0.0.1:<port>/devtools/browser";
export const ALLOW_PROMPT = 'Chrome will ask to allow remote debugging: choose Allow.';
/** Printed after a refusal or a silence: Chrome shows its dialog in a window the person may not be looking at. */
export const NO_ANSWER = 'no answer from Chrome: look for the Allow dialog in a Chrome window, then run this again';
export const NOT_ALLOWED = 'Chrome did not allow the connection';
export const READ_TOO_SLOW = 'Chrome took too long to answer';
export const ENDPOINT_HINT =
  '--endpoint is a port, or a ws:// or http:// address on this computer (127.0.0.1, localhost or [::1])';
export const CONNECT_TIMEOUT_MS = 60_000;
/** After Allow, the whole read (tab, visits, cookies) gets this long; a tab that never settles must not hold the command forever. */
export const READ_TIMEOUT_MS = 30_000;
/** How long the end of the read waits for its tab to open and close before Chrome is disconnected all the same. */
const TAB_CLOSE_WAIT_MS = 5_000;

/** Nothing was saved. `message` is fixed text only. `pending`: the connection to Chrome may still be open. */
export class NothingSaved extends Error {
  readonly why: string;
  readonly pending: boolean;
  constructor(why: string, options: { pending?: boolean } = {}) {
    super(`${why}; nothing saved`);
    this.name = 'NothingSaved';
    this.why = why;
    this.pending = options.pending ?? false;
  }
}

/** Nothing listens on the port (Chrome is closed, a stale DevToolsActivePort, remote debugging off). */
export class ChromeNotOpen extends Error {
  constructor() {
    super(CHROME_NOT_OPEN);
    this.name = 'ChromeNotOpen';
  }
}

/** DevToolsActivePort is there but the operating system will not let this program read it. */
export class PortFileUnreadable extends Error {
  constructor() {
    super(CHROME_PORT_UNREADABLE);
    this.name = 'PortFileUnreadable';
  }
}

/** The `--endpoint` value is not a port or an address on this computer. */
export class EndpointError extends Error {
  constructor() {
    super(ENDPOINT_HINT);
    this.name = 'EndpointError';
  }
}

const BROWSER_PATH = '/devtools/browser/';
const LOOPBACK: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);
const MAX_PORT = 65535;

/**
 * Chrome stable's default user-data folder. Home comes from the environment given (HOME; LOCALAPPDATA on win32), never
 * from the OS: null when it is unset or empty.
 */
export function chromeUserDataDir(input: { platform: NodeJS.Platform; env: Record<string, string | undefined> }): string | null {
  const { platform, env } = input;
  if (platform === 'win32') return env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data') : null;
  if (!env.HOME) return null;
  if (platform === 'darwin') return join(env.HOME, 'Library', 'Application Support', 'Google', 'Chrome');
  return join(env.HOME, '.config', 'google-chrome');
}

/** Whether `address` is a URL whose host is this computer (127.0.0.1, localhost or [::1]). */
export function isLoopbackAddress(address: string): boolean {
  try {
    return LOOPBACK.has(new URL(address).hostname);
  } catch {
    return false;
  }
}

const isPort = (port: number): boolean => Number.isInteger(port) && port >= 1 && port <= MAX_PORT;

/** `DevToolsActivePort` of a user-data folder: the port, then the browser path. Null unless both lines look right. */
export function readActivePort(
  dir: string,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): { port: number; path: string } | null {
  let text: string;
  try {
    text = readFile(join(dir, 'DevToolsActivePort'));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'EPERM' || code === 'EACCES') throw new PortFileUnreadable();
    return null;
  }
  const [portLine = '', pathLine = ''] = text.split(/\r?\n/);
  const port = /^\d+$/.test(portLine.trim()) ? Number(portLine.trim()) : 0;
  const path = pathLine.trim();
  return isPort(port) && path.startsWith(BROWSER_PATH) ? { port, path } : null;
}

/** The address to connect to, or null when Chrome left none. An `endpoint` is a port or a ws/http address on this computer. */
export function endpointOf(input: { endpoint?: string; dir: string | null; readFile?: (path: string) => string }): string | null {
  if (input.endpoint !== undefined) return checkEndpoint(input.endpoint);
  if (!input.dir) return null;
  const found = readActivePort(input.dir, input.readFile);
  return found ? `ws://127.0.0.1:${found.port}${found.path}` : null;
}

function checkEndpoint(endpoint: string): string {
  if (/^\d+$/.test(endpoint)) {
    const port = Number(endpoint);
    if (!isPort(port)) throw new EndpointError();
    return `http://127.0.0.1:${port}`;
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new EndpointError();
  }
  if (!['ws:', 'http:'].includes(url.protocol) || !LOOPBACK.has(url.hostname)) throw new EndpointError();
  return endpoint;
}

/**
 * The cookies the kept origins would be sent: a domain cookie (".example.test") covers that host and its subdomains, a
 * host-only cookie (no leading dot) only its exact host. No path rule (a sign-in cookie may sit under /admin) and no
 * port rule. Playwright's context.cookies(urls) also lets a parent's host-only cookie through, so it is not used.
 */
export function cookiesOf<C extends { domain?: string }>(cookies: readonly C[], origins: readonly string[]): C[] {
  const hosts = origins.map((origin) => new URL(origin).hostname);
  return cookies.filter((cookie) => {
    const domain = cookie.domain ?? '';
    if (domain === '' || domain === '.') return false;
    if (!domain.startsWith('.')) return hosts.includes(domain);
    const bare = domain.slice(1);
    return hosts.some((host) => host === bare || host.endsWith(domain));
  });
}

// The members of Playwright's Browser, BrowserContext and Page that the import uses, so a fake needs no cast.
export interface CdpPage {
  route(url: string, handler: (route: CdpRoute) => unknown): Promise<unknown>;
  goto(url: string, options: { waitUntil: 'domcontentloaded' }): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
  close(): Promise<void>;
}
export interface CdpRoute {
  fulfill(response: { status: number; contentType: string; body: string }): Promise<void>;
}
export interface CdpContext {
  newPage(): Promise<CdpPage>;
  cookies(): Promise<StorageState['cookies']>;
}
export interface CdpBrowser {
  contexts(): CdpContext[];
  close(): Promise<void>;
}
export type CdpConnect = (endpoint: string, options: { timeout: 0; noDefaults: true }) => Promise<CdpBrowser>;

const connectOverCdp: CdpConnect = (endpoint, options) => chromium.connectOverCDP(endpoint, options);

/** `work`, or the error `onTimeout` makes after `ms`. The timer is cleared on every path. */
async function within<T>(work: Promise<T>, ms: number, onTimeout: () => NothingSaved): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  try {
    return await Promise.race([work, tooLate]);
  } finally {
    clearTimeout(timer);
  }
}

const isRefused = (error: unknown): boolean => {
  const failed = error as { code?: unknown; message?: unknown } | null | undefined;
  return failed?.code === 'ECONNREFUSED' || String(failed?.message).includes('ECONNREFUSED');
};

/** connect() raced against our own timer. Playwright's 30 s would fire before a person finds the Allow dialog, so it is off. */
async function connectWithin(connect: CdpConnect, endpoint: string, timeoutMs: number): Promise<CdpBrowser> {
  let gaveUp = false;
  // noDefaults: this is the person's everyday browser, so Playwright must not redirect its downloads or force focus and media settings.
  const pending = connect(endpoint, { timeout: 0, noDefaults: true });
  // An answer after we gave up is disconnected, never used.
  pending.then(
    (late) => (gaveUp ? late.close().catch(() => {}) : undefined),
    () => {},
  );
  try {
    return await within(pending, timeoutMs, () => {
      gaveUp = true;
      return new NothingSaved(NOT_ALLOWED, { pending: true });
    });
  } catch (error) {
    if (error instanceof NothingSaved) throw error;
    // The error is looked at here and never passed on. Refused outright means nothing is listening.
    if (isRefused(error)) throw new ChromeNotOpen();
    throw new NothingSaved(NOT_ALLOWED);
  }
}

const EMPTY_PAGE = { status: 200, contentType: 'text/html', body: '<!doctype html><title></title>' };

/** localStorage of the page's origin as Playwright saves it; a page that may not use storage gives none. Runs in the page. */
const readLocalStorage = (): Array<{ name: string; value: string }> => {
  try {
    return Object.keys(localStorage).map((name) => ({ name, value: localStorage.getItem(name) ?? '' }));
  } catch {
    return [];
  }
};

/** `step`, with any error it throws replaced by the fixed sentence `why`. */
async function orNothingSaved<T>(why: string, step: () => T | Promise<T>): Promise<T> {
  try {
    return await step();
  } catch {
    throw new NothingSaved(why);
  }
}

/**
 * Storage of each kept origin, read in `page`: it visits `<origin>/` and reads localStorage there. Every request of the
 * page is answered with an empty document, so no request reaches the site, no script of the site runs, and a redirect
 * never happens. Not covered: page.route does not see what a service worker the site installed in this Chrome answers.
 * IndexedDB is not read.
 */
async function readStorage(page: CdpPage, origins: readonly string[]): Promise<StorageState['origins']> {
  await orNothingSaved('Chrome could not be read', () => page.route('**/*', (route) => route.fulfill(EMPTY_PAGE)));
  const found: StorageState['origins'] = [];
  for (const origin of origins) {
    await orNothingSaved('the page did not open in Chrome', () => page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' }));
    // storage that cannot be read counts as none
    const entries = await page.evaluate(readLocalStorage).catch(() => []);
    if (entries.length > 0) found.push({ origin, localStorage: entries });
  }
  return found;
}

/**
 * Closes the tab of the read, waiting for one Chrome is still opening: after the disconnect nothing can reach it. Given
 * up after TAB_CLOSE_WAIT_MS, and then the tab may stay open.
 */
async function closeTab(opening: Promise<CdpPage> | undefined): Promise<void> {
  if (!opening) return;
  const closed = opening.then((page) => page.close());
  await within(closed, TAB_CLOSE_WAIT_MS, () => new NothingSaved(READ_TOO_SLOW)).catch(() => {});
}

/**
 * Reads the default context of the connected Chrome through one tab, opened and closed here, and returns cookies and
 * localStorage cut down to `origins`. No other tab is opened or closed. The whole read, the tab included, is cut at
 * `readTimeoutMs`. `browser.close()` over CDP disconnects; Chrome keeps running.
 */
export async function importFromChrome(input: {
  connect?: CdpConnect;
  endpoint: string;
  origins: readonly string[];
  timeoutMs?: number;
  readTimeoutMs?: number;
}): Promise<Pick<StorageState, 'cookies' | 'origins'>> {
  const { connect = connectOverCdp, endpoint, origins } = input;
  const browser = await connectWithin(connect, endpoint, input.timeoutMs ?? CONNECT_TIMEOUT_MS);
  try {
    const context = (await orNothingSaved('Chrome could not be read', () => browser.contexts()))[0];
    if (!context) throw new NothingSaved('Chrome gave no profile to read');
    let opening: Promise<CdpPage> | undefined;
    let over = false;
    const read = async () => {
      const page = await orNothingSaved('Chrome did not open a tab for the page', () => (opening = context.newPage()));
      // a tab that opened after the time ran out is closed below, not used
      if (over) throw new NothingSaved(READ_TOO_SLOW);
      const storage = await readStorage(page, origins);
      const cookies = await orNothingSaved('Chrome could not be read', () => context.cookies());
      return { origins: storage, cookies: cookiesOf(cookies, origins) };
    };
    const work = read();
    work.catch(() => {}); // when the timer wins, closing the tab ends this too
    try {
      return await within(work, input.readTimeoutMs ?? READ_TIMEOUT_MS, () => new NothingSaved(READ_TOO_SLOW));
    } finally {
      over = true;
      await closeTab(opening);
    }
  } finally {
    await browser.close().catch(() => {});
  }
}
