// `smokejumper auth`: save a signed-in browser state for specs that set `auth`, with no setup script. This file is the
// only one that prints; every outcome is a fixed sentence and an exit code (D274, D276).
import { lstatSync } from 'node:fs';
import type { Command } from 'commander';
import type { Browser, Page } from 'playwright';
import { writeStorageState, type StorageState } from '@smokejumper/core';
import {
  ALLOW_PROMPT,
  CHROME_NOT_OPEN,
  ChromeNotOpen,
  chromeUserDataDir,
  CONNECT_TIMEOUT_MS,
  EndpointError,
  endpointOf,
  importFromChrome,
  INTERRUPTED,
  NO_ANSWER,
  NOT_ALLOWED,
  NothingSaved,
  PortFileUnreadable,
  READ_TIMEOUT_MS,
  type CdpConnect,
  type ChromeRead,
} from '../auth/chrome-attach';
import { isProxiedByNode } from '../auth/cdp';
import { isExposedToGit } from '../auth/git-ignore';
import { authSetup, type AuthTarget } from '../auth/setup';
import { cutState, emptyStateSentence, hasSignIn, savedLine } from '../auth/state';
import { keptSentence, refusalSentence, shouldVerify, unloadableSentence, verifyBeforeSave, warningSentence } from '../auth/verify';
import {
  canOpenWindow,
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
import type { Io } from '../io';
import { plainLine } from '../text';
import { guarded, launchBrowser, type GlobalOptions } from './shared';

export interface AuthOptions extends GlobalOptions {
  origin?: string[];
  baseUrl?: string;
}
export interface FromChromeOptions extends AuthOptions {
  endpoint?: string;
}
/** Tests pass these; the defaults are the real browser, the real file and the real process. */
export interface AuthDeps {
  connect?: CdpConnect;
  /** reads DevToolsActivePort */
  readFile?: (path: string) => string;
  /** the browser of the check */
  launch?: () => Promise<Browser>;
  openWindow?: () => Promise<Browser>;
  untilDone?: (page: Page) => Promise<void>;
  exit?: (code: number) => void;
  timeouts?: { connectMs?: number; readMs?: number; loginMs?: number };
}

export const NOTHING_SAVED_EXIT = 1;
const USAGE_EXIT = 2;
/** Ctrl-C, a command's time limit (an agent's sends SIGTERM) and a closed terminal. */
const INTERRUPTS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
export const DEBUG_REFUSAL =
  'unset DEBUG, DEBUG_FILE and PWDEBUG first: with them set, the browser driver would log every cookie it reads or open its inspector on your session';
export const TURN_OFF_HINT = 'You can turn remote debugging off again at chrome://inspect/#remote-debugging';
export const BROWSER_WS_REFUSAL =
  'auth from-chrome checks your sign-in in a browser it starts itself and does not hand it to the one of SMOKEJUMPER_BROWSER_WS: unset it';

export const PROXY_REFUSAL =
  'unset NODE_USE_ENV_PROXY and --use-env-proxy first: with them, Node sends the connection to Chrome, and your sign-in with it, through your proxy';

/** Ends the process once both streams are written out: the socket to Chrome would keep it alive. */
const exitOnceDrained = (code: number): void =>
  void process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));

function refuse(io: Io, message: string, code: number): number {
  io.err(`error: ${message}\n`);
  return code;
}

const nothingSaved = (io: Io, why: string): number => refuse(io, `${why}; nothing saved`, NOTHING_SAVED_EXIT);

const debugIsSet = (env: Io['env']): boolean => DEBUG_VARIABLES.some((name) => Boolean(env[name]));

/** Whether something is at `path`. A link that points at nothing is something: a save would replace the link. */
const isThere = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Cuts a sign-in to the kept origins, checks it and writes it. Both commands end here. */
async function save(target: AuthTarget, read: StorageState, source: 'chrome' | 'window', io: Io, deps: AuthDeps): Promise<number> {
  const { config, name, baseURL, origins } = target;
  const state = cutState(read, origins);
  // an empty state would replace a working file with nothing
  if (!hasSignIn(state)) return nothingSaved(io, emptyStateSentence(origins, source));
  const outcome = await verifyBeforeSave({
    launch: deps.launch ?? (() => launchBrowser(io)),
    baseURL,
    state,
    loginPaths: config.loginPaths,
    http: config.http,
    // `login` reads IndexedDB and `from-chrome` does not (D278)
    indexedDB: source === 'window',
  });
  const origin = new URL(baseURL).origin;
  if (outcome.kind === 'refused') return nothingSaved(io, refusalSentence(source, outcome.why, origin));
  if (outcome.kind === 'unloadable') return nothingSaved(io, unloadableSentence(origin));
  // only a sign-in that passed the check may replace a file that is there
  if (outcome.kind !== 'ok' && isThere(target.statePath)) {
    return nothingSaved(io, keptSentence(outcome, origin, plainLine(target.stateFile)));
  }
  // after a passed check the state of the check is saved: a site that rotates its session has spent the one read before
  const saved = outcome.kind === 'ok' ? cutState(outcome.state, origins) : state;
  if (!hasSignIn(saved)) return nothingSaved(io, `the check of ${origin} left no sign-in for ${origins.join(', ')}`);
  await writeStorageState(target.statePath, saved);
  io.out(`${savedLine(name, target.stateFile, saved, origins)}\n`);
  if (outcome.kind !== 'ok') io.err(`warning: ${warningSentence(outcome, origin)}\n`);
  if (await isExposedToGit(target.statePath, { env: io.env })) {
    const file = plainLine(target.stateFile);
    io.err(`warning: git does not ignore everything that holds your session: add ${file} and ${file}.*.tmp to .gitignore\n`);
  }
  return 0;
}

/** Where Chrome listens, or the exit code after saying why it cannot be told. */
function findEndpoint(typed: string | undefined, io: Io, deps: AuthDeps): string | number {
  try {
    const dir = chromeUserDataDir({ platform: io.platform, env: io.env });
    return endpointOf({ endpoint: typed, dir, readFile: deps.readFile }) ?? refuse(io, CHROME_NOT_OPEN, NOTHING_SAVED_EXIT);
  } catch (e) {
    if (e instanceof EndpointError) return refuse(io, e.message, USAGE_EXIT);
    if (e instanceof PortFileUnreadable) return refuse(io, e.message, NOTHING_SAVED_EXIT);
    throw e;
  }
}

/**
 * The lines and the exit code of a read that failed. Only fixed texts: an unknown error is not looked at. A connection was
 * tried, so remote debugging is likely still on and the hint to turn it off is said here too.
 */
function readFailed(error: unknown, io: Io, deps: AuthDeps): number {
  if (error instanceof ChromeNotOpen) io.err(`error: ${CHROME_NOT_OPEN}\n`);
  else io.err(`error: ${error instanceof NothingSaved ? error.message : 'Chrome could not be read; nothing saved'}\n`);
  if (error instanceof NothingSaved && error.why === NOT_ALLOWED) io.err(`${NO_ANSWER}\n`);
  io.err(`${TURN_OFF_HINT}\n`);
  // the socket to Chrome is still open, waiting for its dialog or for the close, and would keep the process alive
  if (error instanceof NothingSaved && error.pending) (deps.exit ?? exitOnceDrained)(NOTHING_SAVED_EXIT);
  return NOTHING_SAVED_EXIT;
}

export async function runAuthFromChrome(name: string, options: FromChromeOptions, io: Io, deps: AuthDeps = {}): Promise<number> {
  /** the read succeeded and the socket to Chrome did not close */
  let hung = false;
  const code = await guarded(io, options, async () => {
    const target = await authSetup(name, options, io);
    if ('error' in target) return refuse(io, target.error, USAGE_EXIT);
    if (debugIsSet(io.env)) return refuse(io, DEBUG_REFUSAL, USAGE_EXIT);
    if (isProxiedByNode(io.env)) return refuse(io, PROXY_REFUSAL, USAGE_EXIT);
    // the check before saving would hand the sign-in to that browser, and the handshake to it follows a redirect: an
    // address on this computer can send it anywhere. So the check always launches its own.
    if (io.env.SMOKEJUMPER_BROWSER_WS) return refuse(io, BROWSER_WS_REFUSAL, USAGE_EXIT);
    const endpoint = findEndpoint(options.endpoint, io, deps);
    if (typeof endpoint === 'number') return endpoint;
    // said before the Allow dialog: the origins come from the repository's config, so the person can still choose no
    io.err(`reading the sign-in for ${target.origins.join(', ')} from your Chrome, to save it to ${plainLine(target.statePath)}\n`);
    io.err(`${ALLOW_PROMPT}\n`);
    // the first signal closes the tab the read opened; a second one ends the process as usual
    const interrupt = new AbortController();
    const stopListening = (): void => INTERRUPTS.forEach((signal) => process.removeListener(signal, onInterrupt));
    const onInterrupt = (): void => {
      stopListening();
      interrupt.abort();
    };
    INTERRUPTS.forEach((signal) => process.on(signal, onInterrupt));
    let read: ChromeRead & { hung: boolean };
    try {
      read = await importFromChrome({
        connect: deps.connect,
        endpoint,
        origins: target.origins,
        timeoutMs: deps.timeouts?.connectMs ?? CONNECT_TIMEOUT_MS,
        readTimeoutMs: deps.timeouts?.readMs ?? READ_TIMEOUT_MS,
        signal: interrupt.signal,
      });
    } catch (e) {
      return readFailed(e, io, deps);
    } finally {
      stopListening();
    }
    hung = read.hung;
    io.err(`${TURN_OFF_HINT}\n`);
    // a signal that arrived after the read, while the tab was closed or Chrome disconnected: no still means no
    if (interrupt.signal.aborted) return nothingSaved(io, INTERRUPTED);
    if (read.unread > 0) io.err(`warning: the localStorage of ${read.unread} kept origin(s) could not be read\n`);
    return save(target, read, 'chrome', io, deps);
  });
  // out here, so the process is also ended when the save failed, and only once `guarded` has said why
  if (hung) (deps.exit ?? exitOnceDrained)(code);
  return code;
}

/** Why no window may be opened here (exit 2), or null. */
function noWindowHere(io: Io): string | null {
  if (io.env.SMOKEJUMPER_BROWSER_WS) return WS_REFUSAL;
  if (!canOpenWindow(io)) return NO_DISPLAY;
  return debugIsSet(io.env) ? DEBUG_REFUSAL : null;
}

export function runAuthLogin(name: string, options: AuthOptions, io: Io, deps: AuthDeps = {}): Promise<number> {
  return guarded(io, options, async () => {
    const target = await authSetup(name, options, io);
    if ('error' in target) return refuse(io, target.error, USAGE_EXIT);
    const refusal = noWindowHere(io);
    if (refusal !== null) return refuse(io, refusal, USAGE_EXIT);
    // known before the person signs in: with no check nothing replaces the file, whatever they do in the window
    if (!shouldVerify(target.baseURL, target.config.loginPaths) && isThere(target.statePath)) {
      const { origin } = new URL(target.baseURL);
      return refuse(io, keptSentence({ kind: 'skipped' }, origin, plainLine(target.stateFile)), USAGE_EXIT);
    }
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
    return save(target, read, 'window', io, deps);
  });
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
    .option(...BASE_URL_FLAG)
    .action(async (name: string, _opts: FromChromeOptions, cmd: Command) => {
      setCode(await runAuthFromChrome(name, cmd.optsWithGlobals<FromChromeOptions>(), io, deps));
    });
  subcommand(auth, 'login', 'open a browser window to sign in by hand, and save the state when you close the window')
    .option(...BASE_URL_FLAG)
    .action(async (name: string, _opts: AuthOptions, cmd: Command) => {
      setCode(await runAuthLogin(name, cmd.optsWithGlobals<AuthOptions>(), io, deps));
    });
}
