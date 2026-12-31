// The app that a CI job tests (`ci.app`, D676): started or served, waited for, and always stopped with everything it started: after a
// pass, a failure, a wait that ended and a signal. Only `smokejumper ci` uses this, so no other command runs what a config says.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { constants } from 'node:os';
import { delimiter, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { INTERRUPTS } from '../auth/interrupt';
import type { Io } from '../io';
import { plainLine } from '../text';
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
/** How long the app may take to end by itself before it is killed. */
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

const isUp = (status: number | null): boolean => status !== null && status >= 200 && status < 400;

/** Waits until `url` answers 2xx or 3xx. `failed` says why it never will, so that a crash does not cost the whole wait. */
async function waitFor(input: OpenAppInput, failed: () => string | null = () => null): Promise<string | null> {
  const { url, waitSeconds, pollMs = POLL_MS } = input;
  const end = Date.now() + waitSeconds * 1000;
  let last: number | null = null;
  for (;;) {
    const left = end - Date.now();
    if (left <= 0) break;
    const status = await statusOf(url, Math.min(left, REQUEST_MS), input);
    if (isUp(status)) return null;
    last = status ?? last;
    const why = failed();
    if (why !== null) return why;
    await sleep(Math.max(0, Math.min(pollMs, end - Date.now())));
  }
  return `${url} did not answer 2xx or 3xx within ${waitSeconds} s (${last === null ? 'nothing answered' : `last status: ${last}`})`;
}

/** The last lines of what the app printed: masked as one text, then split where a terminal starts a line, a carriage return included. */
function shownOutput(output: string, mask: (text: string) => string): string[] {
  const lines = mask(stripVTControlCharacters(output)).split(/\r\n|\r|\n/).map(plainLine);
  while (lines.at(-1)?.trim() === '') lines.pop();
  // GitHub reads a line that starts with `::` as a command of the job
  return lines.slice(-SHOWN_LINES).map((line) => line.replaceAll('::', ': :'));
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

/** Ends the process group of `child`: asked first, killed after the grace. Resolves when none of it is left. */
async function endGroup(child: ChildProcess): Promise<void> {
  if (isWindows) return void child.kill();
  if (!signalGroup(child.pid, 'SIGTERM')) return;
  for (const end = Date.now() + GRACE_MS; Date.now() < end; ) {
    if (!signalGroup(child.pid, 0)) return;
    await sleep(25);
  }
  signalGroup(child.pid, 'SIGKILL');
}

/**
 * Stops the app when this process ends in another way than by `stop`. A signal is waited for here, and `exit` kills at once:
 * Playwright's own handler ends the process on SIGINT while a browser is open, and then no `finally` runs.
 */
function guard(child: ChildProcess, stop: () => Promise<void>): () => void {
  const onExit = (): void => void (isWindows ? child.kill() : signalGroup(child.pid, 'SIGKILL'));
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

async function openCommand(command: string, input: OpenAppInput): Promise<RunningApp | Failed> {
  const child = startCommand(command, input.cwd, input.env);
  let output = '';
  let ended: string | null = null;
  const keep = (chunk: string): void => void (output = (output + chunk).slice(-KEPT_CHARS));
  child.stdout?.setEncoding('utf8').on('data', keep);
  child.stderr?.setEncoding('utf8').on('data', keep);
  child.on('error', (error) => (ended = `the command in ci.app.start could not be run: ${error.message}`));
  // its output has been read to the end by then; never when a process it left behind still holds the pipe
  const read = new Promise<void>((done) => child.once('close', () => done()));
  // a command that ends well may have left the app behind it, as `docker compose up -d` does
  child.on('exit', (code, signal) => {
    if (code !== 0) ended = `the command in ci.app.start ended with ${code === null ? `signal ${signal}` : `exit code ${code}`} before ${input.url} answered`;
  });

  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> => (stopping ??= endGroup(child).finally(() => release()));
  const release = guard(child, stop);

  const error = await waitFor(input, () => ended);
  if (error === null) return { stop };
  await stop();
  await Promise.race([read, sleep(1000)]);
  const lines = shownOutput(output, input.mask);
  if (lines.length > 0) input.say('the last lines that the app printed:');
  for (const line of lines) input.say(line);
  return { error };
}

async function openFolder(folder: string, input: OpenAppInput): Promise<RunningApp | Failed> {
  try {
    const server = await serveFolder({ folder, url: input.url });
    return { stop: () => server.close() };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** Brings the app of the job up at `url`. The caller stops it in a `finally`. */
export async function openApp(input: OpenAppInput): Promise<RunningApp | Failed> {
  const { plan, url } = input;
  if (plan.kind === 'running') {
    const error = await waitFor(input);
    return error === null ? { stop: async () => undefined } : { error };
  }
  // without the headers: nobody knows yet who answers there
  if ((await statusOf(url, PROBE_MS)) !== null) return { error: `something else already answers at ${url}; stop it, or leave ci.app out to test it` };
  return plan.kind === 'serve' ? openFolder(plan.folder, input) : openCommand(plan.command, input);
}
