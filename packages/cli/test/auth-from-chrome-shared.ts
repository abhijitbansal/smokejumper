// `auth from-chrome` against a fake CDP connection. The real CDP browser is in auth-from-chrome.browser.test.ts.

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Browser } from 'playwright';
import { makeTempDir } from '../../../test/helpers/tmp';
import { type AddressAt, type CdpConnect } from '../src/auth/chrome-attach';
import { register, type AuthDeps } from '../src/commands/auth';
import { fakeChrome } from './fake-chrome';
import { programWith, type FakeIo } from './fake-io';
import { configYaml } from './helpers';

export const ORIGIN = 'http://127.0.0.1:1';

/**
 * An address with a browser id, which is connected to as it is. A bare port is first asked for its address over a real
 * socket, so no test here may give one: 9222 may be the developer's own Chrome.
 */
export const ENDPOINT = 'ws://127.0.0.1:1/devtools/browser/x';

export const MARKER = 'SJ-MARKER-7f3a9c';

/** How long a poll waits for a command, a state of a fake or an exit: vitest's default of 1 s is too short for a loaded CI runner. */
export const EVENT_WAIT_MS = 10_000;

export const OLD = '{"old":true}';

export const cookie = (domain: string, value: string, name = 'sid') => ({
  name,
  value,
  domain,
  path: '/',
  expires: -1,
  httpOnly: true,
  secure: false,
  sameSite: 'Lax' as const,
});

export const signedIn = () => fakeChrome({ cookies: [cookie('127.0.0.1', 'v1')] });

export const USER = { user: { storageState: '.auth/user.json' } };

/** What a run without --default-port tells the agent when it found no Chrome of the port file, with the real default port. */
export const HINT_9222 =
  'If a browser with remote debugging listens on port 9222, ask the user, then run again with --default-port (that browser may copy the sign-in with no Allow dialog).';

/** Why the file cannot be read, said beside the --default-port hint: no second route (--endpoint, 9222) that skips the user's yes. */
export const UNREADABLE_REASON =
  "this program may not read Chrome's DevToolsActivePort (permission denied; on a Mac a privacy or security setting can do this).";

/** A project with a config whose `auth` block is `auth`. The default base URL is a login path, so the check is skipped and no browser is needed. */
export async function project(auth: Record<string, unknown> = USER, baseURL = `${ORIGIN}/login`): Promise<string> {
  const cwd = await makeTempDir('sj-auth-');
  await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL, auth }));
  return cwd;
}

export async function withOldState(cwd: string): Promise<string> {
  const file = join(cwd, '.auth', 'user.json');
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, OLD);
  return file;
}

/** The line said before Chrome is asked. */
export const reading = (cwd: string) => `reading the sign-in for ${ORIGIN} from your Chrome, to save it to ${join(cwd, '.auth', 'user.json')}\n`;

/** The line after a save with the default project, whose base URL is a login path. */
export const SKIPPED = `warning: saved, but did not check the sign-in: baseURL is itself a login page, so ${ORIGIN} was not visited\n`;

/** What the preflight says when no browser starts or the page does not load; every row below with a visited baseURL and `noBrowser` has it. */
export const NO_ANSWER_LINE = 'baseURL did not answer; continuing\n';

export const noBrowser = async (): Promise<Browser> => {
  throw new Error('no browser in a unit test');
};

/**
 * The `/json/version` lookup of a browser that answers over http with no address: what Chrome's own remote-debugging toggle
 * does, and so the browser that asks for the Allow dialog. A typed `--endpoint` asks it before the copy (D323), and no
 * test asks a real port.
 */
export const toggleAddressAt: AddressAt = async () => ({});

export const run = (args: string[], deps: AuthDeps, f: FakeIo): Promise<number> =>
  programWith(
    // no app to ask by hand in a unit test: the redirect chain is asked in auth-verify.browser.test.ts (F4)
    (program, io, setCode) => register(program, io, setCode, { launch: noBrowser, addressAt: toggleAddressAt, refuseBeforeLoad: async () => undefined, ...deps }),
    f.io,
  ).run([
    'auth',
    'from-chrome',
    ...args,
  ]);

/** `connect`, and a promise that resolves when it was called: from then on the command's timer exists. */
export function reached(connect: CdpConnect): { connect: CdpConnect; called: Promise<void> } {
  let hit = (): void => {};
  const called = new Promise<void>((resolve) => (hit = resolve));
  return {
    called,
    connect: (address) => {
      hit();
      return connect(address);
    },
  };
}

/** A browser whose page answers `status` and ends up at `landedUrl`; `contexts` lists the options of each context made. */
export function visiting(landedUrl: string, status = 200): { launch: () => Promise<Browser>; contexts: Array<Record<string, unknown>> } {
  const contexts: Array<Record<string, unknown>> = [];
  const page = { goto: async () => ({ status: () => status }), url: () => landedUrl, waitForLoadState: async () => {} };
  return {
    contexts,
    launch: async () =>
      ({
        newContext: async (options: Record<string, unknown>) => {
          contexts.push(options);
          return { route: async () => {}, newPage: async () => page, storageState: async () => ({ cookies: [], origins: [] }), close: async () => {} };
        },
        close: async () => {},
        isConnected: () => true,
      }) as unknown as Browser,
  };
}

/** A check browser whose page answers 200 and ends up at `landedUrl`, as when the app sends the visit on. */
export const landingAt =
  (landedUrl: string) =>
  async (): Promise<Browser> => {
    const page = {
      goto: async () => ({ status: () => 200 }),
      url: () => landedUrl,
      waitForLoadState: async () => {},
    };
    return {
      newContext: async () => ({
        route: async () => {},
        newPage: async () => page,
        storageState: async () => ({ cookies: [], origins: [] }),
        close: async () => {},
      }),
      close: async () => {},
      isConnected: () => true,
    } as unknown as Browser;
  };

/**
 * A check browser that counts the loads of the check after the copy (its context holds the saved state): the preflight's own
 * visit has none. A baseURL that the probe refuses must never be loaded with the person's session.
 */
export function countingLoads(): { launch: () => Promise<Browser>; loads: () => number } {
  let loads = 0;
  return {
    loads: () => loads,
    launch: async () =>
      ({
        newContext: async (options: Record<string, unknown>) => ({
          route: async () => {},
          newPage: async () => ({
            goto: async () => {
              if ('storageState' in options) loads += 1;
              return { status: () => 200 };
            },
            url: () => `${ORIGIN}/app`,
            waitForLoadState: async () => {},
          }),
          storageState: async () => ({ cookies: [cookie('127.0.0.1', 'after')], origins: [] }),
          close: async () => {},
        }),
        close: async () => {},
        isConnected: () => true,
      }) as unknown as Browser,
  };
}

/** What the asks by hand of baseURL's chain answer when it reaches `/logout` (a hop the check never requests). */
export const stoppedAtLogout: NonNullable<AuthDeps['refuseBeforeLoad']> = async () => ({ kind: 'stopped', at: `${ORIGIN}/logout` });

/** A check browser whose page does not load. */
export const unreachable = async (): Promise<Browser> => {
  const page = {
    goto: async () => {
      throw new Error(`net::ERR_CONNECTION_REFUSED ${MARKER}`);
    },
  };
  return {
    newContext: async () => ({ route: async () => {}, newPage: async () => page, close: async () => {} }),
    close: async () => {},
    isConnected: () => true,
  } as unknown as Browser;
};

/** A check browser whose page answers `status` and stays on the address asked. */
export const answering =
  (status: number, held: unknown = { cookies: [cookie('127.0.0.1', 'after')], origins: [] }) =>
  async (): Promise<Browser> => {
    const page = {
      goto: async () => ({ status: () => status }),
      url: () => `${ORIGIN}/app`,
      waitForLoadState: async () => {},
    };
    return {
      newContext: async () => ({ route: async () => {}, newPage: async () => page, storageState: async () => held, close: async () => {} }),
      close: async () => {},
      isConnected: () => true,
    } as unknown as Browser;
  };

/**
 * The first browser (the preflight's) answers at once with a page of baseURL; the next ones (the check after the copy) are
 * `next`. For a test of what a signal does to the check, which would otherwise end in the preflight.
 */
export const afterPreflight = (next: () => Promise<Browser>): (() => Promise<Browser>) => {
  let launches = 0;
  return () => (++launches === 1 ? answering(200)() : next());
};
