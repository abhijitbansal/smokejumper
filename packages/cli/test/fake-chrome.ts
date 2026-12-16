// A fake of what `connectOverCDP` gives: one default context with one tab of the person already open, and a log of what
// was done. The context has cookies() and no storageState(): the import reads storage through its own tab. The real CDP
// browser is in auth-from-chrome.browser.test.ts.
import type { CdpConnect, CdpRoute } from '../src/auth/chrome-attach';

export type FakeStage = 'connect' | 'contexts' | 'newPage' | 'route' | 'goto' | 'evaluate' | 'cookies' | 'close';

export interface FakeChromeOptions {
  cookies?: FakeCookie[];
  /** origin to the localStorage entries a page on it would show */
  storage?: Record<string, Array<{ name: string; value: string }>>;
  failAt?: FakeStage;
  /** the text of the error thrown at `failAt` */
  failWith?: string;
  hangAt?: 'connect' | 'goto';
}

export interface FakeCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
}

export interface FakeLog {
  connectOptions: unknown[];
  pagesOpened: number;
  pagesClosed: number;
  userTabClosed: number;
  browserClosed: number;
  routes: string[];
  visited: string[];
  routeHandler: ((route: CdpRoute) => unknown) | null;
}

const never = <T>(): Promise<T> => new Promise<T>(() => {});

export function fakeChrome(options: FakeChromeOptions = {}): { connect: CdpConnect; log: FakeLog } {
  const { cookies = [], storage = {}, failAt, failWith = 'the fake failed', hangAt } = options;
  const log: FakeLog = {
    connectOptions: [],
    pagesOpened: 0,
    pagesClosed: 0,
    userTabClosed: 0,
    browserClosed: 0,
    routes: [],
    visited: [],
    routeHandler: null,
  };
  const failIf = (stage: FakeStage): void => {
    if (failAt === stage) throw new Error(failWith);
  };

  function tab() {
    let at = '';
    return {
      route: async (pattern: string, handler: (route: CdpRoute) => unknown) => {
        failIf('route');
        log.routes.push(pattern);
        log.routeHandler = handler;
      },
      goto: async (url: string) => {
        failIf('goto');
        if (hangAt === 'goto') await never();
        log.visited.push(url);
        at = new URL(url).origin;
      },
      evaluate: async <T>(): Promise<T> => {
        failIf('evaluate');
        return (storage[at] ?? []) as T;
      },
      close: async () => {
        // over CDP nothing sent after the disconnect reaches Chrome: such a close does not happen
        if (log.browserClosed > 0) throw new Error('the connection is closed');
        log.pagesClosed += 1;
      },
    };
  }

  const context = {
    newPage: async () => {
      failIf('newPage');
      log.pagesOpened += 1;
      return tab();
    },
    cookies: async () => {
      failIf('cookies');
      return cookies;
    },
    pages: () => [
      {
        close: async () => {
          log.userTabClosed += 1;
        },
      },
    ],
  };

  const browser = {
    contexts: () => {
      failIf('contexts');
      return [context];
    },
    close: async () => {
      log.browserClosed += 1;
      failIf('close');
    },
  };

  return {
    log,
    connect: async (_endpoint, connectOptions) => {
      log.connectOptions.push(connectOptions);
      failIf('connect');
      if (hangAt === 'connect') await never();
      return browser;
    },
  };
}
