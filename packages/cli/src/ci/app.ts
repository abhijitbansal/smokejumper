// The app that a CI job tests (`ci.app`, D676): started or served, waited for, and always stopped with everything it started: after a
// pass, a failure, a wait that ended and a signal. Only `smokejumper ci` uses this, so no other command runs what a config says.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import { constants } from 'node:os';
import { delimiter, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { INTERRUPTS } from '../auth/interrupt';
import type { Io } from '../io';
import { plainLine, redactTyped } from '../text';
import { withoutJobCommands } from './github';
import { serveFolder } from './serve';
import type { AppPlan } from './settings';

export interface RunningApp {
  stop(): Promise<void>;
}

export interface OpenAppInput {
  plan: AppPlan;
  url: string;
  waitSeconds: number;
  /** sent with each request of the wait, for a protected preview */
  headers: Readonly<Record<string, string>>;
  ignoreHTTPSErrors?: boolean;
  cwd: string;
  /** what the command gets: `appEnv` */
  env: Io['env'];
  /** takes the known secrets out of what the app printed */
  mask: (text: string) => string;
  say: (line: string) => void;
  pollMs?: number;
}

type Failed = { error: string };

const POLL_MS = 500;
/** One request of the wait may take this long: an app that builds a page on its first visit is slow once. */
const REQUEST_MS = 30_000;
const PROBE_MS = 2_000;
/** What is left of the output once the app has ended is read within this time. */
const READ_MS = 1_000;
/** How long the app may take to end by itself before it is killed, and its command when the app is already gone. */
const GRACE_MS = 5_000;
/** The last lines of the app's output that an error shows, and how much of the output is kept. */
const SHOWN_LINES = 50;
const KEPT_CHARS = 200_000;

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The status `url` answers with, a redirect not followed; null when nothing answered in time. */
function statusOf(url: string, ms: number, { headers = {}, ignoreHTTPSErrors = false }: Partial<Pick<OpenAppInput, 'headers' | 'ignoreHTTPSErrors'>> = {}): Promise<number | null> {
  return new Promise((done) => {
    const send = url.startsWith('https:') ? httpsRequest : httpRequest;
    const sent = send(url, { headers: { accept: 'text/html,*/*', ...headers }, agent: false, signal: AbortSignal.timeout(ms), rejectUnauthorized: !ignoreHTTPSErrors }, (res) => {
      res.on('error', () => undefined);
      done(res.statusCode ?? null);
      res.destroy();
    });
    sent.on('error', () => done(null));
    sent.end();
  });
}

/** What a connection to `url` meets. `silent`: neither, so somebody may be there who is too busy to take it. */
function knock(url: string): Promise<'taken' | 'refused' | 'silent'> {
  const { hostname, port, protocol } = new URL(url);
  return new Promise((done) => {
    const socket = connect({ host: hostname.replace(/^\[|\]$/g, ''), port: Number(port || (protocol === 'https:' ? 443 : 80)), timeout: PROBE_MS });
    const say = (met: 'taken' | 'refused' | 'silent'): void => {
      socket.destroy();
      done(met);
    };
    socket.once('connect', () => say('taken')).once('timeout', () => say('silent')).once('error', (error: NodeJS.ErrnoException) => say(error.code === 'ECONNREFUSED' ? 'refused' : 'silent'));
  });
}

/** Whether a program takes connections at `url`, whatever it would answer: a slow page or a refused certificate is somebody all the same. */
const isTaken = async (url: string): Promise<boolean> => (await knock(url)) === 'taken';

const isUp = (status: number | null): boolean => status !== null && status >= 200 && status < 400;

/** What is known of a command that was started: `failed` ends the wait, `ended` is only told when the time is over. */
interface Watched {
  failed: string | null;
  ended: string | null;
}

/** Waits until `url` answers 2xx or 3xx; resolves to why it did not. A command that failed is a failure whoever answers. */
async function waitFor(input: OpenAppInput, watched: Watched = { failed: null, ended: null }): Promise<string | null> {
  const { url, waitSeconds, pollMs = POLL_MS } = input;
  const end = Date.now() + waitSeconds * 1000;
  let last: number | null = null;
  for (;;) {
    const left = end - Date.now();
    if (left <= 0) break;
    let status: number | null;
    try {
      status = await statusOf(url, Math.min(left, REQUEST_MS), input);
    } catch (error) {
      // a header that HTTP cannot carry: asking again changes nothing
      return `${url} could not be asked: ${(error as Error).message}`;
    }
    if (watched.failed !== null) return watched.failed;
    if (isUp(status)) return null;
    last = status ?? last;
    await sleep(Math.max(0, Math.min(pollMs, end - Date.now())));
  }
  const answer = last === null ? 'nothing answered' : `last status: ${last}`;
  return `${url} did not answer 2xx or 3xx within ${waitSeconds} s (${answer}${watched.ended === null ? '' : `; the command in ci.app.start had ended ${watched.ended}`})`;
}

/** The last lines of what the app printed: masked as one text, then split where a terminal starts a line, a carriage return included. */
function shownOutput(output: string, mask: (text: string) => string): string[] {
  const lines = mask(stripVTControlCharacters(output)).split(/\r\n|\r|\n/).map(plainLine);
  while (lines.at(-1)?.trim() === '') lines.pop();
  return lines.slice(-SHOWN_LINES).map(withoutJobCommands);
}

/** Sends `signal` to the group of `pid`; false when no process of it is left. Group 0 is our own and 1 is every process: never those. */
function signalGroup(pid: number | undefined, signal: NodeJS.Signals | 0): boolean {
  if (pid === undefined || pid <= 1) return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    // gone, or only processes that have ended and wait to be collected
    return false;
  }
}

const isWindows = process.platform === 'win32';

/** `bash` when the machine has it, since a command written for a workflow step may use its words; else the system's own shell. */
function startCommand(command: string, cwd: string, env: Io['env']): ChildProcess {
  const options = { cwd, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'] };
  if (isWindows) return spawn(command, { ...options, shell: true });
  const hasBash = (env.PATH ?? '').split(delimiter).some((folder) => folder !== '' && existsSync(join(folder, 'bash')));
  // a group of its own, so that `stop` reaches the servers that `npm run` starts below the shell
  return spawn(hasBash ? 'bash' : '/bin/sh', ['-c', command], { ...options, detached: true });
}

/** Waits until no process of the group is left; false when some is after `ms`. */
async function isGone(pid: number | undefined, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (!signalGroup(pid, 0)) return true;
  return false;
}

/** Ends the process group of `child`: asked first, killed after the grace. */
async function endGroup(child: ChildProcess): Promise<void> {
  if (isWindows) return void child.kill();
  if (!signalGroup(child.pid, 'SIGTERM')) return;
  if (await isGone(child.pid, GRACE_MS)) return;
  signalGroup(child.pid, 'SIGKILL');
  await isGone(child.pid, GRACE_MS);
}

/**
 * Stops the app when this process ends in another way than by `stop`. A signal is waited for here, and `exit` kills at once:
 * Playwright's own handler ends the process on SIGINT while a browser is open, and then no `finally` runs. Its handler of SIGTERM only
 * closes the browser, so without this one a cancelled job would go on to its next run, whatever kind of app it has.
 */
function guard(stop: () => Promise<void>, killNow: () => void = () => undefined): () => void {
  const onExit = (): void => killNow();
  const onSignal = (signal: NodeJS.Signals): void => {
    void stop().finally(() => process.exit(128 + constants.signals[signal]));
  };
  process.on('exit', onExit);
  for (const name of INTERRUPTS) process.on(name, onSignal);
  return () => {
    process.removeListener('exit', onExit);
    for (const name of INTERRUPTS) process.removeListener(name, onSignal);
  };
}

/** An app that `stop` ends once, however often it is called, and that a signal ends too. */
function runningApp(end: () => Promise<void>, killNow?: () => void): RunningApp {
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => (stopping ??= end().finally(() => release()));
  const release = guard(stop, killNow);
  return { stop };
}

/** Starts the command and keeps what it prints and how it ends. */
function startWatched(command: string, { cwd, env, url }: OpenAppInput): { child: ChildProcess; watched: Watched; output: () => string; exited: Promise<void>; read: Promise<void> } {
  const child = startCommand(command, cwd, env);
  const watched: Watched = { failed: null, ended: null };
  let output = '';
  const keep = (chunk: string): void => void (output = (output + chunk).slice(-KEPT_CHARS));
  child.stdout?.setEncoding('utf8').on('data', keep);
  child.stderr?.setEncoding('utf8').on('data', keep);
  child.on('error', (error) => (watched.failed = `the command in ci.app.start could not be run: ${error.message}`));
  child.on('exit', (code, signal) => {
    watched.ended = code === null ? `with signal ${signal}` : `with exit code ${code}`;
    // a command that ends well may have left the app behind it, as `docker compose up -d` does
    if (code !== 0) watched.failed ??= `the command in ci.app.start ended ${watched.ended} before ${url} answered`;
  });
  // after the handler above, so `watched` says how by then
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  // the output has been read to the end by then; never when a process it left behind still holds the pipe
  return { child, watched, output: () => output, exited, read: new Promise((done) => child.once('close', () => done())) };
}

/**
 * How an app that was up had ended before anything stopped it; null when it had not. An app that died a moment ago is gone from its
 * address before its exit is heard here, and the command around it (`npm start`) ends later still, so the address is asked first.
 */
async function endedByItself(url: string, shownUrl: string, watched: Watched, exited: Promise<void>): Promise<string | null> {
  const isGone = (await knock(url)) === 'refused';
  if (isGone && watched.ended === null) await Promise.race([exited, sleep(GRACE_MS)]);
  // a command may start the app beside it and fail later: the app is then stopped here, and did not end
  if (watched.failed !== null) return isGone ? `the app ended while it was tested, ${watched.ended}` : `the command in ci.app.start ended while the app was tested, ${watched.ended}; the app was still there`;
  return isGone ? `the app ended while it was tested: nothing answered at ${shownUrl} when it was to be stopped` : null;
}

async function openCommand(command: string, input: OpenAppInput): Promise<RunningApp | Failed> {
  const { child, watched, output, exited, read } = startWatched(command, input);
  const tell = (): void => {
    const lines = shownOutput(output(), input.mask);
    if (lines.length > 0) input.say('the last lines that the app printed:');
    for (const line of lines) input.say(line);
  };
  const shownUrl = input.mask(redactTyped(input.url));
  let isReady = false;
  const end = async (): Promise<void> => {
    const crash = isReady ? await endedByItself(input.url, shownUrl, watched, exited) : null;
    await endGroup(child);
    await Promise.race([read, sleep(READ_MS)]);
    // a process that left the group may hold the pipes for ever, and with them this process
    child.stdout?.destroy();
    child.stderr?.destroy();
    child.unref();
    if (crash !== null) {
      input.say(crash);
      tell();
    }
    if (await isTaken(input.url)) {
      input.say(`${shownUrl} still answers after the app was stopped. A program that ci.app.start leaves behind outside its own processes, such as a container or a daemon, needs a step that stops it`);
    }
  };
  const app = runningApp(end, () => void (isWindows ? child.kill() : signalGroup(child.pid, 'SIGKILL')));

  const error = await waitFor(input, watched);
  isReady = error === null;
  if (error === null) return app;
  await app.stop();
  tell();
  return { error };
}

async function openFolder(folder: string, input: OpenAppInput): Promise<RunningApp | Failed> {
  try {
    const server = await serveFolder({ folder, url: input.url });
    // its own server is up at once, so one look says whether the site has a page there
    const status = await statusOf(input.url, REQUEST_MS);
    if (isUp(status)) return runningApp(() => server.close());
    await server.close();
    return { error: `ci.app.serve: ${folder} has no page for ${input.url} (status ${status ?? 'none'}). Correct ci.app.url or the folder` };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** Brings the app of the job up at `url`. The caller stops it in a `finally`. An error names the address, so it is masked as well. */
export async function openApp(input: OpenAppInput): Promise<RunningApp | Failed> {
  const opened = await bringUp(input);
  return 'error' in opened ? { error: input.mask(opened.error) } : opened;
}

async function bringUp(input: OpenAppInput): Promise<RunningApp | Failed> {
  const { plan, url } = input;
  if (plan.kind === 'running') {
    const error = await waitFor(input);
    return error === null ? runningApp(async () => undefined) : { error };
  }
  if (await isTaken(url)) return { error: `something else already answers at ${url}; stop it, or leave ci.app out to test it` };
  return plan.kind === 'serve' ? openFolder(plan.folder, input) : openCommand(plan.command, input);
}
