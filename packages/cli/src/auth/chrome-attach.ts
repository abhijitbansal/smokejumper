// Borrow the sign-in of the person's running Chrome (stable, default profile) over CDP, for the kept origins only (D275).
// Chrome shows its own Allow dialog before it answers. A port of make-demo's chrome-attach.mjs. Nothing here prints, and
// no error carries the text of a browser error: a protocol error can quote a cookie (D276).
import { readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import type { StorageState } from '@smokejumper/core';
import { browserAddressAt, connectCdp, type CdpConnect, type CdpConnection, type CdpMessage } from './cdp';
import { isId, MAX_KEPT_LOADS, refusal, type Refusal } from './peer-values';
import { failureCode } from './ws-client';

export type { CdpConnect } from './cdp';

export const CHROME_NOT_OPEN =
  'Chrome is not open for this, or remote debugging is off: open chrome://inspect/#remote-debugging in Chrome 144 or later, turn it on, then run this again.';
export const CHROME_PORT_UNREADABLE =
  "this program may not read Chrome's DevToolsActivePort (permission denied; on a Mac a privacy or security setting can do this): ask the user for the port shown at chrome://inspect/#remote-debugging (usually 9222), then run this again with --endpoint ws://127.0.0.1:<port>/devtools/browser";
export const ALLOW_PROMPT = 'Chrome will ask to allow remote debugging: choose Allow.';
/** Printed after a refusal or a silence: Chrome shows its dialog in a window the person may not be looking at. */
export const NO_ANSWER = 'no answer from Chrome: look for the Allow dialog in a Chrome window, then run this again';
export const NOT_ALLOWED = 'Chrome did not allow the connection';
export const READ_TOO_SLOW = 'Chrome took too long to answer';
export const NOT_LOCAL = 'the endpoint did not give a Chrome address on this computer';
export const NOT_THE_PORT_ASKED = 'the endpoint named a Chrome on another port than the one asked';
export const ENDPOINT_HINT =
  '--endpoint is a port, or a ws:// or http:// address on this computer (127.0.0.1, localhost or [::1])';
export const CONNECT_TIMEOUT_MS = 60_000;
/** After Allow, the whole read (tab, visits, cookies) gets this long; a tab that never settles must not hold the command forever. */
export const READ_TIMEOUT_MS = 30_000;
/** How long the end of the read waits for its tab to open and close before Chrome is disconnected all the same. */
const TAB_CLOSE_WAIT_MS = 5_000;
/** How long the disconnect may take before the process is ended by hand. */
const DISCONNECT_WAIT_MS = 5_000;
export const INTERRUPTED = 'interrupted';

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
    // the form meant for Chrome's remote-debugging toggle, used when the port gives no address over http (openConnection)
    return `ws://127.0.0.1:${port}/devtools/browser`;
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

/** Whether `origin` belongs to `site` (a partition key, `scheme://domain`): the same scheme, that host or one under it. */
function isInSite(origin: URL, site: string): boolean {
  if (!URL.canParse(site)) return false;
  const { protocol, hostname } = new URL(site);
  return origin.protocol === protocol && (origin.hostname === hostname || origin.hostname.endsWith(`.${hostname}`));
}

/**
 * The cookies the kept origins would be sent: a domain cookie (".example.test") covers that host and its subdomains, a
 * host-only cookie (no leading dot) only its exact host. No path rule (a sign-in cookie may sit under /admin) and no
 * port rule. A partitioned cookie is kept only when the site it was set in is that of a kept origin. Playwright's
 * context.cookies(urls) also lets a parent's host-only cookie through, so it is not used.
 */
export function cookiesOf<C extends { domain?: string; partitionKey?: string }>(
  cookies: readonly C[],
  origins: readonly string[],
): C[] {
  const kept = origins.map((origin) => new URL(origin));
  const hosts = kept.map((url) => url.hostname);
  return cookies.filter((cookie) => {
    if (cookie.partitionKey !== undefined && !kept.some((url) => isInSite(url, cookie.partitionKey as string))) return false;
    const domain = cookie.domain ?? '';
    if (domain === '' || domain === '.') return false;
    if (!domain.startsWith('.')) return hosts.includes(domain);
    const bare = domain.slice(1);
    return hosts.some((host) => host === bare || host.endsWith(domain));
  });
}

/**
 * `work`, or the error `cut` makes: after `ms`, or as soon as `stop` is aborted. The timer and the listener are removed on
 * every path.
 */
async function within<T>(
  work: Promise<T>,
  ms: number,
  cut: (interrupted: boolean) => NothingSaved,
  stop?: AbortSignal,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let interrupt = (): void => {};
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(cut(false)), ms);
    interrupt = () => reject(cut(true));
    if (stop?.aborted) interrupt();
    else stop?.addEventListener('abort', interrupt);
  });
  try {
    return await Promise.race([work, tooLate]);
  } finally {
    clearTimeout(timer);
    stop?.removeEventListener('abort', interrupt);
  }
}

const isRefused = (error: unknown): boolean => {
  const failed = error as { message?: unknown } | null | undefined;
  return failureCode(error) === 'ECONNREFUSED' || String(failed?.message).includes('ECONNREFUSED');
};

/**
 * `named`, the address a browser gave over http, or an error when it is not a ws: one on this computer, at the port that
 * was asked. A Chrome names the port it was reached on (it takes it from the Host header), so another port is a program
 * on this computer that points at a Chrome it is not, which could then show its Allow dialog (F7).
 */
function onThisComputer(named: string | undefined, asked: string): string {
  if (!named?.startsWith('ws:') || !isLoopbackAddress(named)) throw new NothingSaved(NOT_LOCAL);
  if (new URL(named).port !== new URL(asked).port) throw new NothingSaved(NOT_THE_PORT_ASKED);
  return named;
}

/** The path of a `ws:` address that names no browser: what a bare port stands for (checkEndpoint). */
const PATH_WITHOUT_ID = '/devtools/browser';

/**
 * A connection to `endpoint`, with one WebSocket only: after a refusal there is no second one, because Chrome may show
 * its dialog again after a Deny, and a Deny cannot be told from a path that is not there. So an address is settled
 * first. An http: one is asked for its ws: address. A ws: one without a browser id is asked the same way, because a
 * browser started with --remote-debugging-port refuses it, and is used as it is when that gives nothing.
 */
async function openConnection(connect: CdpConnect, endpoint: string, stop?: AbortSignal): Promise<CdpConnection> {
  const { protocol, host, pathname } = new URL(endpoint);
  if (protocol === 'http:') return connect(onThisComputer(await browserAddressAt(endpoint), endpoint), stop);
  if (pathname !== PATH_WITHOUT_ID) return connect(endpoint, stop);
  const asked = `http://${host}`;
  const named = await browserAddressAt(asked).catch((error: unknown) => {
    // nothing listens: there is nothing to connect to either
    if (isRefused(error)) throw error;
    return undefined;
  });
  return connect(named === undefined ? endpoint : onThisComputer(named, asked), stop);
}

/** The connection raced against our own timer: a person may take a while to find the Allow dialog. */
async function connectWithin(
  connect: CdpConnect,
  endpoint: string,
  timeoutMs: number,
  stop?: AbortSignal,
): Promise<CdpConnection> {
  let gaveUp = false;
  const pending = openConnection(connect, endpoint, stop);
  // An answer after we gave up is disconnected, never used.
  pending.then(
    (late) => (gaveUp ? late.close() : undefined),
    () => {},
  );
  try {
    const cut = (interrupted: boolean): NothingSaved => {
      gaveUp = true;
      return new NothingSaved(interrupted ? INTERRUPTED : NOT_ALLOWED, { pending: true });
    };
    return await within(pending, timeoutMs, cut, stop);
  } catch (error) {
    if (error instanceof NothingSaved) throw error;
    // The error is looked at here and never passed on. Refused outright means nothing is listening.
    if (isRefused(error)) throw new ChromeNotOpen();
    throw new NothingSaved(NOT_ALLOWED);
  }
}

/** `step`, with any error it throws replaced by the fixed sentence `why`. */
async function orNothingSaved<T>(why: string, step: () => T | Promise<T>): Promise<T> {
  try {
    return await step();
  } catch {
    throw new NothingSaved(why);
  }
}

const EMPTY_ANSWER = {
  responseCode: 200,
  responseHeaders: [{ name: 'content-type', value: 'text/html' }],
  // with an icon of its own, so Chrome does not go to the site for /favicon.ico
  body: Buffer.from('<!doctype html><link rel="icon" href="data:,"><title></title>').toString('base64'),
};

/**
 * Attaches to the tab of the read and to no other, and keeps it from the site: a service worker of the site is bypassed
 * and every request of the tab is answered here with an empty document, so no script of the site runs and a redirect
 * never happens.
 */
async function prepareTab(connection: CdpConnection, targetId: string, peer: Refusal): Promise<string> {
  const { sessionId } = await connection.send('Target.attachToTarget', { targetId, flatten: true });
  if (!isId(sessionId)) throw new NothingSaved('Chrome could not be read');
  connection.on('Fetch.requestPaused', (paused, from) => {
    if (from !== sessionId) return;
    if (!isId(paused.requestId)) return peer.refuse();
    // the tab may be closing: an answer that is no longer wanted is not an error
    connection.send('Fetch.fulfillRequest', { requestId: paused.requestId, ...EMPTY_ANSWER }, sessionId).catch(() => {});
  });
  await connection.send('Network.enable', {}, sessionId);
  await connection.send('Network.setBypassServiceWorker', { bypass: true }, sessionId);
  await connection.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
  await connection.send('Page.enable', {}, sessionId);
  await connection.send('Page.setLifecycleEventsEnabled', { enabled: true }, sessionId);
  return sessionId;
}

/** Run in the page: its origin, and its localStorage as Playwright saves it (null where storage may not be used). */
const READ_STORAGE = `(() => {
  let entries = null;
  try { entries = Object.keys(localStorage).map((name) => ({ name, value: localStorage.getItem(name) ?? '' })); } catch {}
  return { origin: location.origin, entries };
})()`;

interface PageStorage {
  origin: string;
  entries: Array<{ name: string; value: string }> | null;
}

/**
 * localStorage of each kept origin, read in the tab of `sessionId`, which visits `<origin>/`. What a page says is another
 * origin is not filed under the one asked for. `unread` counts the origins that could not be read. IndexedDB is not read.
 */
async function readStorage(
  connection: CdpConnection,
  sessionId: string,
  origins: readonly string[],
  peer: Refusal,
): Promise<{ origins: StorageState['origins']; unread: number }> {
  const loads = new Set<unknown>();
  let wake = (): void => {};
  connection.on('Page.lifecycleEvent', (event, from) => {
    if (from !== sessionId || event.name !== 'load') return;
    if (!isId(event.loaderId) || loads.size >= MAX_KEPT_LOADS) return peer.refuse();
    loads.add(event.loaderId);
    wake();
  });
  const found: StorageState['origins'] = [];
  let unread = 0;
  for (const origin of origins) {
    const { loaderId, errorText } = await orNothingSaved('the page did not open in Chrome', () =>
      connection.send('Page.navigate', { url: `${origin}/` }, sessionId),
    );
    if (errorText) throw new NothingSaved('the page did not open in Chrome');
    // the load of this navigation, not one still on its way from the page before
    while (!loads.has(loaderId)) await new Promise<void>((done) => (wake = done));
    loads.clear();
    const page = await connection.send('Runtime.evaluate', { expression: READ_STORAGE, returnByValue: true }, sessionId).then(
      (reply) => (reply.result as { value?: PageStorage }).value,
      () => undefined,
    );
    if (page?.origin !== origin || !page.entries) unread += 1;
    else if (page.entries.length > 0) found.push({ origin, localStorage: page.entries });
  }
  return { origins: found, unread };
}

type StateCookie = StorageState['cookies'][number];
type CdpCookie = Omit<StateCookie, 'sameSite' | 'partitionKey'> & {
  sameSite?: StateCookie['sameSite'];
  partitionKey?: { topLevelSite: string; hasCrossSiteAncestor: boolean };
  /** the cookie is partitioned by a key the protocol cannot give, such as an opaque origin's */
  partitionKeyOpaque?: boolean;
};

/**
 * True for a cookie with no partition key, and for one whose key has the shape this code reads. A key of another shape
 * (a string, as an older Chrome sent it, or a null) cannot be told from "partitioned", so its cookie is not kept (F6).
 */
function hasReadablePartition({ partitionKey }: CdpCookie): boolean {
  if (partitionKey === undefined) return true;
  return typeof partitionKey === 'object' && partitionKey !== null && typeof partitionKey.topLevelSite === 'string';
}

/** A cookie of `Storage.getCookies` in the shape of a Playwright storage state. */
function toStateCookie(read: CdpCookie): StateCookie {
  const { name, value, domain, path, expires, httpOnly, secure, sameSite = 'Lax', partitionKey } = read;
  const cookie = { name, value, domain, path, expires, httpOnly, secure, sameSite };
  if (!partitionKey) return cookie;
  const partitioned = { ...cookie, partitionKey: partitionKey.topLevelSite, _crHasCrossSiteAncestor: partitionKey.hasCrossSiteAncestor };
  return partitioned;
}

/**
 * Closes the tab of the read, waiting for one Chrome is still opening: after the disconnect nothing can reach it. Given
 * up after TAB_CLOSE_WAIT_MS, and then the tab may stay open.
 */
async function closeTab(connection: CdpConnection, opening: Promise<string> | undefined): Promise<void> {
  if (!opening) return;
  const closed = opening.then((targetId) => connection.send('Target.closeTarget', { targetId }));
  await within(closed, TAB_CLOSE_WAIT_MS, () => new NothingSaved(READ_TOO_SLOW)).catch(() => {});
}

export type ChromeRead = Pick<StorageState, 'cookies' | 'origins'> & {
  /** kept origins whose localStorage could not be read */
  unread: number;
};

/**
 * What the read through one tab gives: cookies from the browser and localStorage through a tab opened and closed here,
 * both cut down to `origins`. The whole read, the tab included, is cut at `readTimeoutMs` or when `stop` is aborted.
 */
async function readThroughTab(
  connection: CdpConnection,
  origins: readonly string[],
  readTimeoutMs: number,
  stop?: AbortSignal,
): Promise<ChromeRead> {
  let opening: Promise<string> | undefined;
  let over = false;
  const peer = refusal(new NothingSaved('Chrome could not be read'));
  const open = async (): Promise<string> => {
    const { targetId } = await connection.send('Target.createTarget', { url: 'about:blank', background: true });
    if (!isId(targetId)) throw new NothingSaved('Chrome did not open a tab for the page');
    return targetId;
  };
  const read = async (): Promise<ChromeRead> => {
    const targetId = await orNothingSaved('Chrome did not open a tab for the page', () => (opening = open()));
    // a tab that opened after the time ran out is closed below, not used
    if (over) throw new NothingSaved(READ_TOO_SLOW);
    const sessionId = await orNothingSaved('Chrome could not be read', () => prepareTab(connection, targetId, peer));
    const storage = await readStorage(connection, sessionId, origins, peer);
    const { cookies } = await orNothingSaved('Chrome could not be read', () => connection.send('Storage.getCookies'));
    // without its key, or with one this code cannot read, a partitioned cookie would be taken for an ordinary one of its host
    const named = (cookies as CdpCookie[]).filter((cookie) => !cookie.partitionKeyOpaque && hasReadablePartition(cookie));
    return { ...storage, cookies: cookiesOf(named.map(toStateCookie), origins) };
  };
  const work = Promise.race([read(), peer.refused]);
  work.catch(() => {}); // when the timer wins, closing the tab ends this too
  try {
    return await within(work, readTimeoutMs, (interrupted) => new NothingSaved(interrupted ? INTERRUPTED : READ_TOO_SLOW), stop);
  } finally {
    over = true;
    await closeTab(connection, opening);
  }
}

/** Closes the connection. True when it has not closed after DISCONNECT_WAIT_MS and would keep the process alive. */
const disconnect = (connection: CdpConnection): Promise<boolean> =>
  within(connection.close().catch(() => {}), DISCONNECT_WAIT_MS, () => new NothingSaved(READ_TOO_SLOW)).then(
    () => false,
    () => true,
  );

/**
 * Reads the default profile of the connected Chrome, cut down to `origins`, and disconnects, which leaves Chrome running.
 * No tab but the one opened here is attached, opened or closed. Aborting `signal` ends the read and closes that tab.
 * `hung`: the connection did not close; on a failure the same is said by `NothingSaved.pending`.
 */
export async function importFromChrome(input: {
  connect?: CdpConnect;
  endpoint: string;
  origins: readonly string[];
  timeoutMs?: number;
  readTimeoutMs?: number;
  signal?: AbortSignal;
}): Promise<ChromeRead & { hung: boolean }> {
  const { connect = connectCdp, endpoint, origins, signal } = input;
  const connection = await connectWithin(connect, endpoint, input.timeoutMs ?? CONNECT_TIMEOUT_MS, signal);
  let read: ChromeRead;
  try {
    read = await readThroughTab(connection, origins, input.readTimeoutMs ?? READ_TIMEOUT_MS, signal);
  } catch (error) {
    // an error that is not ours (a reply in another shape) may quote what Chrome sent, and says nothing of the socket
    const failed = error instanceof NothingSaved ? error : new NothingSaved('Chrome could not be read');
    const hung = await disconnect(connection);
    throw hung ? new NothingSaved(failed.why, { pending: true }) : failed;
  }
  return { ...read, hung: await disconnect(connection) };
}
