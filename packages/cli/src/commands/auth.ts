// `smokejumper auth`: save a signed-in browser state for specs that set `auth`, with no setup script. This file is the
// only one that prints; every outcome is a fixed sentence and an exit code (D274, D276).
import { lstatSync } from 'node:fs';
import type { Command } from 'commander';
import type { Browser, Page } from 'playwright';
import { redactText, writeStorageState, type refuseBeforeLoad, type StorageState } from '@smokejumper/core';
import { browserVersionAt, type BrowserVersion } from '../auth/cdp';
import {
  ALLOW_PROMPT,
  CHROME_NOT_OPEN,
  ChromeNotOpen,
  chromeUserDataDir,
  CONNECT_TIMEOUT_MS,
  DEFAULT_DEBUG_PORT,
  EndpointError,
  endpointOf,
  importFromChrome,
  INTERRUPTED,
  isRefused,
  NO_ANSWER,
  NOT_ALLOWED,
  NothingSaved,
  onThisComputer,
  PortFileUnreadable,
  READ_TIMEOUT_MS,
  versionAddress,
  type AddressAt,
  type CdpConnect,
  type ChromeRead,
} from '../auth/chrome-attach';
import { isExposedToGit } from '../auth/git-ignore';
import { listenForInterrupt } from '../auth/interrupt';
import { preflightLine, preflightSignIn } from '../auth/preflight';
import { authSetup, type AuthTarget } from '../auth/setup';
import { cutState, emptyStateSentence, hasSignIn, savedLine } from '../auth/state';
import { specCountOf } from './spec-count';
import {
  keptSentence,
  lostSentence,
  refusalSentence,
  shouldVerify,
  unloadableSentence,
  verifyBeforeSave,
  warningSentence,
} from '../auth/verify';
import {
  canOpenWindow,
  launchCheckBrowser,
  LOGIN_TIMEOUT_MS,
  NO_DISPLAY,
  NO_WINDOW,
  openSignInWindow,
  readWindowState,
  untilClosed,
  WINDOW_OPENED,
  WS_REFUSAL,
} from '../auth/window';
import { DEBUG_VARIABLES } from '../debug-env';
import { givenFlags, type GivenFlag } from '../given-flags';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { plainLine } from '../text';
import { withSession } from '../session';
import type { GlobalOptions } from './shared';

export interface AuthOptions extends GlobalOptions {
  origin?: string[];
  baseUrl?: string;
}
export interface FromChromeOptions extends AuthOptions {
  endpoint?: string;
  defaultPort?: boolean;
}
/** Tests pass these; the defaults are the real browser, the real file and the real process. */
export interface AuthDeps {
  connect?: CdpConnect;
  /** the port `--default-port` uses (default DEFAULT_DEBUG_PORT): a test gives one no real browser holds */
  defaultPort?: number;
  /** the `/json/version` lookup (default: over http) */
  addressAt?: AddressAt;
  /** reads DevToolsActivePort */
  readFile?: (path: string) => string;
  /** the browser of the check */
  launch?: () => Promise<Browser>;
  /** the asks by hand of baseURL's redirect chain before the check and the preflight load it (default: real requests) */
  refuseBeforeLoad?: typeof refuseBeforeLoad;
  openWindow?: () => Promise<Browser>;
  untilDone?: (page: Page) => Promise<void>;
  exit?: (code: number) => void;
  timeouts?: { connectMs?: number; readMs?: number; loginMs?: number };
}

export const NOTHING_SAVED_EXIT = 1;
/** Saved, but the check could not tell whether the sign-in works (D277, D293): not 0, so an agent does not take it for a pass. */
export const NOT_CONFIRMED_EXIT = 3;
const USAGE_EXIT = 2;
export const DEBUG_REFUSAL =
  'unset DEBUG, DEBUG_FILE and PWDEBUG first: with them set, the browser driver would log every cookie it reads or open its inspector on your session';
/** Node reads NODE_DEBUG when it starts, so unlike the three above it cannot be cleared by `bin.ts` (P23). */
export const NODE_DEBUG_REFUSAL = 'unset NODE_DEBUG first: with it set, Node may print parts of your cookies as they are read';
export const TURN_OFF_HINT = 'You can turn remote debugging off again at chrome://inspect/#remote-debugging';
export const BROWSER_WS_REFUSAL =
  'auth from-chrome checks your sign-in in a browser it starts itself and does not hand it to the one of SMOKEJUMPER_BROWSER_WS: unset it';

/** Ends the process once both streams are written out: the socket to Chrome would keep it alive. */
const exitOnceDrained = (code: number): void =>
  void process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));

function refuse(io: Io, message: string, code: number): number {
  io.err(`error: ${message}\n`);
  return code;
}

const nothingSaved = (io: Io, why: string): number => refuse(io, `${why}; nothing saved`, NOTHING_SAVED_EXIT);

/** Why the environment would have secrets printed (exit 2), or null. */
function debugRefusal(env: Io['env']): string | null {
  if (DEBUG_VARIABLES.some((name) => Boolean(env[name]))) return DEBUG_REFUSAL;
  return env.NODE_DEBUG ? NODE_DEBUG_REFUSAL : null;
}

/** Whether something is at `path`. A link that points at nothing is something: a save would replace the link. */
const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/**
 * The check browser, closed as soon as `signal` aborts so that its visit fails at once. One that starts after the abort
 * is closed here and never used.
 */
function launchedUntil(signal: AbortSignal, launch: () => Promise<Browser>): () => Promise<Browser> {
  return async () => {
    const browser = await launch();
    const close = (): void => void browser.close().catch(() => {});
    if (signal.aborted) {
      close();
      throw new Error('interrupted');
    }
    signal.addEventListener('abort', close, { once: true });
    return browser;
  };
}

/**
 * Cuts a sign-in to the kept origins, checks it and writes it. Both commands end here. Aborting `signal` ends the check and
 * nothing is written: no answer of the check is looked at after it.
 */
async function save(
  target: AuthTarget,
  read: StorageState,
  source: 'chrome' | 'window',
  io: Io,
  deps: AuthDeps,
  signal: AbortSignal,
): Promise<number> {
  const { config, name, baseURL, origins } = target;
  const state = cutState(read, origins);
  // an empty state would replace a working file with nothing
  if (!hasSignIn(state)) return nothingSaved(io, emptyStateSentence(origins, source));
  if (signal.aborted) return nothingSaved(io, INTERRUPTED);
  const outcome = await verifyBeforeSave({
    launch: launchedUntil(signal, deps.launch ?? launchCheckBrowser),
    baseURL,
    state,
    loginPaths: config.loginPaths,
    http: config.http,
    excludeQuery: config.crawl.excludeQuery,
    // `login` reads IndexedDB and `from-chrome` does not (D278)
    indexedDB: source === 'window',
    ...(deps.refuseBeforeLoad ? { refuse: deps.refuseBeforeLoad } : {}),
  });
  // "no" still means "no": a check that ended because the browser was closed under it is not an answer, and with no file
  // there it would be saved as "could not confirm". No await lies between this line and the write.
  if (signal.aborted) return nothingSaved(io, INTERRUPTED);
  const origin = new URL(baseURL).origin;
  const checked = refusedBy(outcome, target, source, io);
  if (typeof checked === 'number') return checked;
  // after a passed check the state of the check is saved: a site that rotates its session has spent the one read before
  const saved = checked.kind === 'ok' ? cutState(checked.state, origins) : state;
  if (!hasSignIn(saved)) return nothingSaved(io, `the check of ${origin} left no sign-in for ${origins.join(', ')}`);
  await writeStorageState(target.statePath, saved);
  setOutcome(io, 'auth', { saved: true, specs: await specCountOf(config, name) });
  io.out(`${savedLine(name, target.stateFile, saved, origins)}\n`);
  return warnAfterSave(checked, target, origin, io);
}

type Outcome = Awaited<ReturnType<typeof verifyBeforeSave>>;
/** What the check may say of a sign-in that is saved. */
type Passable = Exclude<Outcome, { kind: 'refused' | 'unloadable' | 'lost' }>;

/** The exit code, after saying why, when the check says the sign-in must not be saved (and not replace a file that is there); else the outcome. */
function refusedBy(outcome: Outcome, target: AuthTarget, source: 'chrome' | 'window', io: Io): Passable | number {
  const origin = new URL(target.baseURL).origin;
  if (outcome.kind === 'refused') return nothingSaved(io, refusalSentence(source, outcome.why, origin, outcome.landed, target.origins, outcome.via));
  if (outcome.kind === 'unloadable') return nothingSaved(io, unloadableSentence(origin));
  if (outcome.kind === 'lost') return nothingSaved(io, lostSentence(origin));
  // only a sign-in that passed the check may replace a file that is there
  if (outcome.kind !== 'ok' && isThere(target.statePath)) {
    return nothingSaved(io, keptSentence(outcome, origin, plainLine(target.stateFile)));
  }
  return outcome;
}

/** The warnings after a save (a check that did not pass, a file git would commit) and the exit code. */
async function warnAfterSave(outcome: Passable, target: AuthTarget, origin: string, io: Io): Promise<number> {
  // a check that did not run at all (baseURL is a login page) is the person's config, not a failed check: exit 0
  const isUnconfirmed = outcome.kind === 'unconfirmed';
  if (outcome.kind !== 'ok') {
    io.err(`warning: ${warningSentence(outcome, origin)}${isUnconfirmed ? ` (exit ${NOT_CONFIRMED_EXIT})` : ''}\n`);
  }
  if (await isExposedToGit(target.statePath, { env: io.env })) {
    const file = plainLine(target.stateFile);
    io.err(`warning: git does not ignore everything that holds your session: add ${file} and ${file}.*.tmp to .gitignore\n`);
  }
  return isUnconfirmed ? NOT_CONFIRMED_EXIT : 0;
}

/**
 * Exit 2, after saying why, when the check would be skipped (`baseURL` is a login path) and a state file is there: only a
 * passed check replaces a file, so nothing the person does next could be saved. Null otherwise. Said before Chrome is
 * asked or a window opens (F5).
 */
function unreplaceable(target: Extract<Awaited<ReturnType<typeof authSetup>>, { baseURL: string }>, io: Io): number | null {
  if (shouldVerify(target.baseURL, target.config.loginPaths) || !isThere(target.statePath)) return null;
  const { origin } = new URL(target.baseURL);
  return refuse(io, keptSentence({ kind: 'skipped' }, origin, plainLine(target.stateFile)), USAGE_EXIT);
}

/** Told to the agent when no Chrome was found of the port file: it asks the user, then adds the flag (D306). */
const defaultPortHint = (port: number): string =>
  `If a browser with remote debugging listens on port ${port}, ask the user, then run again with --default-port (that browser may copy the sign-in with no Allow dialog).`;
/**
 * Said beside that hint instead of CHROME_PORT_UNREADABLE, which sends the agent to `--endpoint` and "usually 9222": a typed
 * endpoint on a debugging port would skip the user's yes, and the copy would start with no Allow dialog (the line before
 * it now says so, `typedEndpointLine`).
 */
const UNREADABLE_REASON =
  "this program may not read Chrome's DevToolsActivePort (permission denied; on a Mac a privacy or security setting can do this).";
const NO_DIALOG ='This browser may show no Allow dialog; the copy starts now.';
const MAX_PRODUCT_LENGTH = 80;

/** The name a browser gave itself, for one line: redacted, cut, and with no line break. */
function productName(product: string | undefined): string {
  const name = product === undefined ? '' : plainLine(redactText(product).slice(0, MAX_PRODUCT_LENGTH)).trim();
  return name === '' ? 'a browser that gave no name' : name;
}

/**
 * What is said before the copy starts at the default port, which opens no Allow dialog that this program can count on, or
 * null when nothing listens there. `lead` says why that port is used.
 */
async function defaultPortLine(addressAt: AddressAt, port: number, lead: string): Promise<string | null> {
  const version = await addressAt(`http://127.0.0.1:${port}`).catch((error: unknown): BrowserVersion | null =>
    isRefused(error) ? null : {},
  );
  return version === null ? null : `Chrome: ${lead}: ${productName(version.product)}. ${NO_DIALOG}`;
}

const UNKNOWN_DIALOG = 'This browser did not say whether it shows an Allow dialog; the copy starts now.';

/**
 * What is said before the copy for a typed `--endpoint`, in every form (a port, an http: or ws: address, with or without a
 * browser id): `/json/version` of its host and port is asked, for this line only (the connection stays one WebSocket to the
 * typed address). A port that gives a `ws:` address on this computer at that port belongs to a browser started with
 * `--remote-debugging-port`, which hands the session over with no Allow dialog: the line says so. A browser that answers
 * with a readable version and no address is Chrome's own remote-debugging toggle, which asks: null, and the caller prints
 * ALLOW_PROMPT. Every other case (nothing answered, an answer that cannot be read) is not known to go through that dialog,
 * so the line says that and promises none. An address on another host or port is a program that points at a Chrome it is
 * not (F7): it throws NothingSaved, as the connect does for the other forms, so no WebSocket opens to it (B8).
 */
async function typedEndpointLine(addressAt: AddressAt, endpoint: string): Promise<string | null> {
  const asked = versionAddress(endpoint);
  const host = new URL(endpoint).host;
  const version = await addressAt(asked).catch((): null => null);
  if (version === null || version.unreadable === true) return `Chrome: --endpoint at ${host}: ${UNKNOWN_DIALOG}`;
  if (version.ws === undefined) return null;
  onThisComputer(version.ws, asked);
  return `Chrome: --endpoint answers at ${host}: ${productName(version.product)}. ${NO_DIALOG}`;
}

/** Where Chrome listens, and how that was found; or the exit code after saying why it cannot be told. */
function findEndpoint(
  typed: string | undefined,
  io: Io,
  deps: AuthDeps,
  opts: { defaultPort: boolean },
): { endpoint: string; via: 'typed' | 'port-file' | 'default-port'; why?: 'missing' | 'unreadable' } | number {
  const port = deps.defaultPort ?? DEFAULT_DEBUG_PORT;
  let why: 'missing' | 'unreadable' = 'missing';
  try {
    const dir = chromeUserDataDir({ platform: io.platform, env: io.env });
    const endpoint = endpointOf({ endpoint: typed, dir, readFile: deps.readFile });
    if (endpoint !== null) return { endpoint, via: typed === undefined ? 'port-file' : 'typed' };
  } catch (e) {
    if (e instanceof EndpointError) return refuse(io, e.message, USAGE_EXIT);
    if (!(e instanceof PortFileUnreadable)) throw e;
    why = 'unreadable';
  }
  // the form of a bare port (chrome-attach.ts checkEndpoint): it is asked for its address first
  if (opts.defaultPort) return { endpoint: `ws://127.0.0.1:${port}/devtools/browser`, via: 'default-port', why };
  const hint = defaultPortHint(port);
  return refuse(
    io,
    why === 'missing'
      ? `DevToolsActivePort was not found. ${hint} ${CHROME_NOT_OPEN}`
      : `DevToolsActivePort could not be read. ${hint} Reason: ${UNREADABLE_REASON}`,
    NOTHING_SAVED_EXIT,
  );
}

/**
 * The lines and the exit code of a read that failed. Only fixed texts: an unknown error is not looked at. A connection was
 * tried, so remote debugging is likely still on and the hint to turn it off is said here too. `hint`: one more line, for a
 * Chrome that was not open at the port of the port file.
 */
function readFailed(error: unknown, io: Io, deps: AuthDeps, hint?: string): number {
  if (error instanceof ChromeNotOpen) io.err(`error: ${CHROME_NOT_OPEN}\n${hint === undefined ? '' : `${hint}\n`}`);
  else io.err(`error: ${error instanceof NothingSaved ? error.message : 'Chrome could not be read; nothing saved'}\n`);
  if (error instanceof NothingSaved && error.why === NOT_ALLOWED) io.err(`${NO_ANSWER}\n`);
  io.err(`${TURN_OFF_HINT}\n`);
  // the socket to Chrome is still open, waiting for its dialog or for the close, and would keep the process alive
  if (error instanceof NothingSaved && error.pending) (deps.exit ?? exitOnceDrained)(NOTHING_SAVED_EXIT);
  return NOTHING_SAVED_EXIT;
}

/**
 * The read of Chrome, or the exit code after saying why it failed. With `--default-port`, a port file that named a port
 * where nothing listens (refused outright, not a Deny or a silence) gives one more read at the default port, so one
 * WebSocket is open at a time and no answer is ever asked for twice. A typed `--endpoint` never goes to another port.
 */
async function readChrome(
  found: Exclude<ReturnType<typeof findEndpoint>, number>,
  target: AuthTarget,
  useDefaultPort: boolean,
  io: Io,
  deps: AuthDeps,
  signal: AbortSignal,
): Promise<(ChromeRead & { hung: boolean }) | number> {
  const port = deps.defaultPort ?? DEFAULT_DEBUG_PORT;
  const attempt = (endpoint: string) =>
    importFromChrome({
      connect: deps.connect,
      addressAt: deps.addressAt,
      endpoint,
      origins: target.origins,
      timeoutMs: deps.timeouts?.connectMs ?? CONNECT_TIMEOUT_MS,
      readTimeoutMs: deps.timeouts?.readMs ?? READ_TIMEOUT_MS,
      signal,
    });
  const defaultEndpoint = `ws://127.0.0.1:${port}/devtools/browser`;
  try {
    return await attempt(found.endpoint);
  } catch (e) {
    const named = Number(new URL(found.endpoint).port);
    if (!(e instanceof ChromeNotOpen) || found.via !== 'port-file' || named === port) return readFailed(e, io, deps);
    if (!useDefaultPort) return readFailed(e, io, deps, defaultPortHint(port));
    // the prompt for the port file's Chrome was already printed: say that no dialog is coming from it
    const lead = `nothing listens on port ${named} from DevToolsActivePort, so no Allow dialog is coming from it; using port ${port}`;
    const line = await defaultPortLine(deps.addressAt ?? browserVersionAt, port, lead);
    if (line === null) return readFailed(e, io, deps);
    io.err(`${line}\n`);
  }
  try {
    return await attempt(defaultEndpoint);
  } catch (e) {
    return readFailed(e, io, deps);
  }
}

/** What is said of Chrome before the read: a browser on the default port may show no Allow dialog (D306). The exit code when Chrome is not there to be asked. */
async function expectationFor(found: Exclude<ReturnType<typeof findEndpoint>, number>, deps: AuthDeps, io: Io): Promise<string | number> {
  if (found.via === 'default-port') {
    const port = deps.defaultPort ?? DEFAULT_DEBUG_PORT;
    const why = found.why === 'unreadable' ? 'could not be read' : 'was not found';
    const line = await defaultPortLine(deps.addressAt ?? browserVersionAt, port, `using port ${port} (DevToolsActivePort ${why})`);
    return line === null ? refuse(io, CHROME_NOT_OPEN, NOTHING_SAVED_EXIT) : line;
  }
  if (found.via === 'typed') {
    try {
      return (await typedEndpointLine(deps.addressAt ?? browserVersionAt, found.endpoint)) ?? ALLOW_PROMPT;
    } catch (e) {
      // nothing was connected to: no hint to turn remote debugging off, and no line about reading the sign-in
      if (e instanceof NothingSaved) return nothingSaved(io, e.why);
      throw e;
    }
  }
  return ALLOW_PROMPT;
}

/** The advice before the read, the read of Chrome and the save. `onRead` is told whether the socket to Chrome did not close. */
async function readAndSave(
  target: AuthTarget,
  found: Exclude<ReturnType<typeof findEndpoint>, number>,
  expectation: string,
  useDefaultPort: boolean,
  io: Io,
  deps: AuthDeps,
  signal: AbortSignal,
  onRead: (hung: boolean) => void,
): Promise<number> {
  // advice only, before the Allow dialog: what baseURL does with no sign-in (D306). A baseURL that is itself a login
  // page is not visited, as the check after the copy does not visit it either.
  if (shouldVerify(target.baseURL, target.config.loginPaths)) {
    const preflight = await preflightSignIn({
      baseURL: target.baseURL,
      loginPaths: target.config.loginPaths,
      http: target.config.http,
      excludeQuery: target.config.crawl.excludeQuery,
      launch: launchedUntil(signal, deps.launch ?? launchCheckBrowser),
      ...(deps.refuseBeforeLoad ? { refuse: deps.refuseBeforeLoad } : {}),
    });
    // no still means no: a signal in the preflight ends the command before Chrome is asked
    if (signal.aborted) return nothingSaved(io, INTERRUPTED);
    io.err(`${preflightLine(preflight, target.baseURL, target.origins)}\n`);
  }
  io.err(`${expectation}\n`);
  const read = await readChrome(found, target, useDefaultPort, io, deps, signal);
  if (typeof read === 'number') return read;
  onRead(read.hung);
  io.err(`${TURN_OFF_HINT}\n`);
  // a signal that arrived after the read, while the tab was closed or Chrome disconnected: no still means no
  if (signal.aborted) return nothingSaved(io, INTERRUPTED);
  if (read.unread > 0) io.err(`warning: the localStorage of ${read.unread} kept origin(s) could not be read\n`);
  return await save(target, read, 'chrome', io, deps, signal);
}

export async function runAuthFromChrome(name: string, options: FromChromeOptions, callerIo: Io, givenDeps: AuthDeps = {}, flags?: readonly GivenFlag[]): Promise<number> {
  /** the read succeeded and the socket to Chrome did not close */
  let hung = false;
  /** the exit a failed read asks for: made below, once the run log has its `end`, so a log is never cut off by the exit */
  let exitWith: number | undefined;
  const deps: AuthDeps = { ...givenDeps, exit: (exitCode) => void (exitWith = exitCode) };
  const code = await withSession(callerIo, options, 'auth from-chrome', async (session) => {
    // the session's io: what the body prints is also logged (a `warning: ` or `error: ` line)
    const { io } = session;
    setOutcome(io, 'auth', { name });
    const target = await authSetup(name, options, io, session);
    if ('error' in target) return refuse(io, target.error, USAGE_EXIT);
    const debugging = debugRefusal(io.env);
    if (debugging) return refuse(io, debugging, USAGE_EXIT);
    // the check before saving would hand the sign-in to that browser, and the handshake to it follows a redirect: an
    // address on this computer can send it anywhere. So the check always launches its own.
    if (io.env.SMOKEJUMPER_BROWSER_WS) return refuse(io, BROWSER_WS_REFUSAL, USAGE_EXIT);
    const kept = unreplaceable(target, io);
    if (kept !== null) return kept;
    const useDefaultPort = options.defaultPort === true;
    const found = findEndpoint(options.endpoint, io, deps, { defaultPort: useDefaultPort });
    if (typeof found === 'number') return found;
    const expectation = await expectationFor(found, deps, io);
    if (typeof expectation === 'number') return expectation;
    // said before the Allow dialog: the origins come from the repository's config, so the person can still choose no
    io.err(`reading the sign-in for ${target.origins.join(', ')} from your Chrome, to save it to ${plainLine(target.statePath)}\n`);
    // The first signal closes the preflight browser, then the tab the read opened, and later the check browser; a second
    // one ends the process as usual. The listeners stay until the save is over: a signal in the check must not end it as
    // "did not load".
    const interrupt = listenForInterrupt();
    try {
      return await readAndSave(target, found, expectation, useDefaultPort, io, deps, interrupt.signal, (isHung) => {
        hung = isHung;
      });
    } finally {
      interrupt.release();
    }
  }, flags === undefined ? {} : { given: flags });
  // out here, so the process is also ended when the save failed, and only once `guarded` has said why
  if (exitWith !== undefined) (givenDeps.exit ?? exitOnceDrained)(exitWith);
  else if (hung) (givenDeps.exit ?? exitOnceDrained)(code);
  return code;
}

/** Why no window may be opened here (exit 2), or null. */
function noWindowHere(io: Io): string | null {
  if (io.env.SMOKEJUMPER_BROWSER_WS) return WS_REFUSAL;
  if (!canOpenWindow(io)) return NO_DISPLAY;
  return debugRefusal(io.env);
}

export function runAuthLogin(name: string, options: AuthOptions, callerIo: Io, deps: AuthDeps = {}, flags?: readonly GivenFlag[]): Promise<number> {
  return withSession(callerIo, options, 'auth login', async (session) => {
    // the session's io: what the body prints is also logged (a `warning: ` or `error: ` line)
    const { io } = session;
    setOutcome(io, 'auth', { name });
    const target = await authSetup(name, options, io, session);
    if ('error' in target) return refuse(io, target.error, USAGE_EXIT);
    const refusal = noWindowHere(io);
    if (refusal !== null) return refuse(io, refusal, USAGE_EXIT);
    // known before the person signs in: with no check nothing replaces the file, whatever they do in the window
    const kept = unreplaceable(target, io);
    if (kept !== null) return kept;
    let browser: Browser;
    try {
      browser = await (deps.openWindow ?? openSignInWindow)();
    } catch {
      return refuse(io, NO_WINDOW, USAGE_EXIT);
    }
    io.err(`${WINDOW_OPENED}\n`);
    const timeoutMs = deps.timeouts?.loginMs ?? LOGIN_TIMEOUT_MS;
    let read: StorageState;
    try {
      read = await readWindowState({
        browser,
        baseURL: target.baseURL,
        http: target.config.http,
        untilDone: deps.untilDone ?? ((page) => untilClosed(page, { timeoutMs })),
      });
    } catch (e) {
      return nothingSaved(io, e instanceof NothingSaved ? e.why : 'the sign-in window could not be read');
    } finally {
      // closed before the check starts its own browser: one at a time
      await browser.close().catch(() => {});
    }
    // listened for from here: until now the window's own browser (with Playwright's handlers) was the one a signal reached
    const interrupt = listenForInterrupt();
    try {
      return await save(target, read, 'window', io, deps, interrupt.signal);
    } finally {
      interrupt.release();
    }
  }, flags === undefined ? {} : { given: flags });
}

const collect =(value: string, previous: string[] | undefined): string[] => [...(previous ?? []), value];

/** A subcommand with the name argument and the flags both `auth` commands take. */
function subcommand(auth: Command, name: string, description: string): Command {
  return auth
    .command(name)
    .description(description)
    .argument('<name>', "a key of the config's auth")
    .option('--origin <origin>', 'also keep the cookies and localStorage of this origin (repeat it for more)', collect);
}

const BASE_URL_FLAG = ['--base-url <url>', 'override baseURL from the config'] as const;

export function register(program: Command, io: Io, setCode: (code: number) => void, deps: AuthDeps = {}): void {
  const auth = program.command('auth').description('save a signed-in browser state for specs that set auth, with no setup script');
  subcommand(auth, 'from-chrome', "copy the sign-in of your running Chrome into an auth state's storageState file (Chrome asks you to allow it)")
    .option('--endpoint <address>', "Chrome's remote debugging port, or its ws:// or http:// address on this computer (default: Chrome's DevToolsActivePort file)")
    .option(
      '--default-port',
      `when DevToolsActivePort gives no Chrome, use a browser on port ${DEFAULT_DEBUG_PORT}; such a browser may copy with no Allow dialog`,
    )
    .option(...BASE_URL_FLAG)
    .action(async (name: string, _opts: FromChromeOptions, cmd: Command) => {
      setCode(await runAuthFromChrome(name, cmd.optsWithGlobals<FromChromeOptions>(), io, deps, givenFlags(cmd)));
    });
  subcommand(auth, 'login', 'open a browser window to sign in by hand, and save the state when you close the window')
    .option(...BASE_URL_FLAG)
    .action(async (name: string, _opts: AuthOptions, cmd: Command) => {
      setCode(await runAuthLogin(name, cmd.optsWithGlobals<AuthOptions>(), io, deps, givenFlags(cmd)));
    });
}
