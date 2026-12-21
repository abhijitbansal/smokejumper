// A fake of the DevTools connection to Chrome: one tab of the person already open, and a log of what was sent and done.
// It answers the commands the read sends; anything else is refused. The real CDP browser is in
// auth-from-chrome.browser.test.ts and chrome-read.browser.test.ts.
import type { CdpConnect, CdpConnection, CdpMessage } from '../src/auth/cdp';

export type FakeStage =
  | 'connect'
  | 'createTarget'
  | 'attach'
  | 'intercept'
  | 'fulfill'
  | 'navigate'
  | 'evaluate'
  | 'cookies'
  | 'closeTarget'
  | 'close';

export interface FakeChromeOptions {
  cookies?: FakeCookie[];
  /** origin to the localStorage entries a page on it would show */
  storage?: Record<string, Array<{ name: string; value: string }>>;
  /** origin asked for to the origin the page says it is, when that differs */
  movedTo?: Record<string, string>;
  failAt?: FakeStage;
  /** the text of the error thrown at `failAt` */
  failWith?: string;
  hangAt?: 'connect' | 'createTarget' | 'navigate' | 'close';
  /** the session the load events come from, when it is not the tab of the read */
  loadsFrom?: string;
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
  partitionKey?: { topLevelSite: string; hasCrossSiteAncestor: boolean };
  /** set instead of `partitionKey` for a partition the protocol cannot name */
  partitionKeyOpaque?: boolean;
}

export interface FakeLog {
  addresses: string[];
  sent: Array<{ method: string; params: CdpMessage; sessionId?: string }>;
  pagesOpened: number;
  pagesClosed: number;
  userTabClosed: number;
  browserClosed: number;
  visited: string[];
  /** lets a createTarget that hangs answer */
  openHeldTab: () => void;
  /** an event of the tab of the read */
  emit: (method: string, params: CdpMessage, sessionId?: string) => void;
}

const USER_TAB = 'the-person-own-tab';
const OWN_TAB = 'tab-of-the-read';
const SESSION = 'session-of-the-read';
const never = <T>(): Promise<T> => new Promise<T>(() => {});

/** What the fake keeps while a read goes on: the log, the options and where the tab is. */
interface FakeState {
  options: FakeChromeOptions;
  log: FakeLog;
  /** the origin the tab of the read is at */
  at: string;
  navigations: number;
  failIf: (stage: FakeStage) => void;
}

/** The answers of the calls that set a tab up and have nothing to report. */
function setupAnswers(failIf: (stage: FakeStage) => void): Record<string, () => CdpMessage> {
  return {
    'Network.enable': () => ({}),
    'Network.setBypassServiceWorker': () => ({}),
    'Fetch.enable': () => {
      failIf('intercept');
      return {};
    },
    'Fetch.fulfillRequest': () => {
      failIf('fulfill');
      return {};
    },
    'Page.enable': () => ({}),
    'Page.setLifecycleEventsEnabled': () => ({}),
  };
}

function answersOf(state: FakeState): Record<string, (params: CdpMessage) => CdpMessage | Promise<CdpMessage>> {
  const { cookies = [], storage = {}, movedTo = {}, hangAt, loadsFrom } = state.options;
  const { log, failIf } = state;
  const open = (): CdpMessage => {
    log.pagesOpened += 1;
    return { targetId: OWN_TAB };
  };

  return {
    'Target.createTarget': () => {
      failIf('createTarget');
      if (hangAt !== 'createTarget') return open();
      return new Promise((resolve) => (log.openHeldTab = () => resolve(open())));
    },
    'Target.attachToTarget': () => {
      failIf('attach');
      return { sessionId: SESSION };
    },
    ...setupAnswers(failIf),
    // every tab of the profile, so that code which closes "all the pages" would close the person's too
    'Target.getTargets': () => ({ targetInfos: [{ targetId: USER_TAB, type: 'page' }] }),
    'Page.navigate': async ({ url }) => {
      failIf('navigate');
      if (hangAt === 'navigate') await never();
      log.visited.push(String(url));
      state.at = new URL(String(url)).origin;
      state.navigations += 1;
      const loaderId = `load-${state.navigations}`;
      queueMicrotask(() => log.emit('Page.lifecycleEvent', { name: 'load', loaderId }, loadsFrom));
      return { loaderId };
    },
    'Runtime.evaluate': () => {
      failIf('evaluate');
      return { result: { value: { origin: movedTo[state.at] ?? state.at, entries: storage[state.at] ?? [] } } };
    },
    'Storage.getCookies': () => {
      failIf('cookies');
      return { cookies };
    },
    'Target.closeTarget': ({ targetId }) => {
      failIf('closeTarget');
      // over CDP nothing sent after the disconnect reaches Chrome: such a close does not happen
      if (log.browserClosed > 0) throw new Error('the connection is closed');
      if (targetId === USER_TAB) log.userTabClosed += 1;
      else log.pagesClosed += 1;
      return { success: true };
    },
  };
}

export function fakeChrome(options: FakeChromeOptions = {}): { connect: CdpConnect; log: FakeLog } {
  const { failAt, failWith = 'the fake failed', hangAt } = options;
  const listeners = new Map<string, Array<(params: CdpMessage, sessionId?: string) => void>>();
  const log: FakeLog = {
    addresses: [],
    sent: [],
    pagesOpened: 0,
    pagesClosed: 0,
    userTabClosed: 0,
    browserClosed: 0,
    visited: [],
    openHeldTab: () => {},
    emit: (method, params, sessionId = SESSION) => {
      for (const handler of listeners.get(method) ?? []) handler(params, sessionId);
    },
  };
  const failIf = (stage: FakeStage): void => {
    if (failAt === stage) throw new Error(failWith);
  };
  const answer = answersOf({ options, log, at: '', navigations: 0, failIf });

  const connection: CdpConnection = {
    send: async (method, params = {}, sessionId) => {
      log.sent.push({ method, params, sessionId });
      const handle = answer[method];
      if (!handle) throw new Error(`the fake has no ${method}`);
      return handle(params);
    },
    on: (method, handler) => void listeners.set(method, [...(listeners.get(method) ?? []), handler]),
    close: async () => {
      log.browserClosed += 1;
      failIf('close');
      if (hangAt === 'close') await never();
    },
  };

  return {
    log,
    connect: async (address) => {
      log.addresses.push(address);
      failIf('connect');
      if (hangAt === 'connect') await never();
      return connection;
    },
  };
}
