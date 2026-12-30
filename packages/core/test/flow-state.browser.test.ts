// The journeys of one spec run in one browser context. What one of them leaves in the browser (a cookie choice, a filled
// cart) is gone for the next, which starts from what the first one started from.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';
import type { Spec } from '@smokejumper/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { startServer, type TestServer } from '../../../test/helpers/static-server';
import { runFlowPass } from '../src/flow-pass';
import { freshRunDir } from './run-harness';

let browser: Browser;
let site: TestServer;

beforeAll(async () => {
  browser = await connectBrowser();
  let sessions = 0;
  site = await startServer({
    routes: {
      // drops the connection, so the browser shows its own error page
      '/gone': (req) => void req.socket.destroy(),
      '/session': (req, res) => {
        const given = req.headers.cookie?.includes('session=') === true;
        res.writeHead(200, { 'content-type': 'text/html', ...(given ? {} : { 'set-cookie': `session=${++sessions}; Path=/` }) });
        res.end('<!doctype html><title>Shop</title><h1>Shop</h1>');
      },
      // counts its own loads, as a page does that shows a box once
      '/once': (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<!doctype html><title>Shop</title><h1>Shop</h1><script>localStorage.visits = Number(localStorage.visits || 0) + 1</script>');
      },
      '/': (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'visit=1; Path=/' });
        res.end('<!doctype html><title>Shop</title><h1>Shop</h1><script>localStorage.theme = "light"</script>');
      },
    },
  });
});
afterAll(async () => {
  await site.close();
  await browser.close();
});

interface Held {
  cookies: string[];
  local: Record<string, string>;
  session: Record<string, string>;
  databases: string[];
}

const held = (page: Page): Promise<Held> =>
  page.evaluate(async () => ({
    cookies: document.cookie.split('; ').filter(Boolean).sort(),
    local: { ...localStorage },
    session: { ...sessionStorage },
    databases: (await indexedDB.databases()).map((db) => db.name ?? '').sort(),
  }));

/** What a journey leaves behind, some of it only as its page is left. */
const leave = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    document.cookie = 'choice=all; Path=/';
    localStorage.cart = '1 lamp';
    sessionStorage.step = '2';
    addEventListener('pagehide', () => {
      localStorage.left = 'yes';
      sessionStorage.left = 'yes';
    });
    await new Promise((done, failed) => {
      const open = indexedDB.open('orders');
      open.onsuccess = () => done(open.result.close());
      open.onerror = () => failed(open.error);
    });
  });

interface Journeys {
  storageState?: string;
  route?: string;
  /** what each journey does last */
  end?: (page: Page) => Promise<void>;
  /** the journeys whose page never loads: the tab goes to the browser's own error page and no further */
  unloaded?: string[];
  /** each journey asks for a second attempt and records what it then finds */
  again?: boolean;
  /** what a judge finds on the page it is given */
  judged?: Held[];
}

/** What each journey of a spec with `ids` found when it started, each one loading the page and leaving something behind. */
async function seenBy(ids: string[], { storageState, route = '/', end, unloaded = [], again = false, judged }: Journeys = {}): Promise<{ seen: Held[]; warnings: string[] }> {
  const invariants = judged === undefined ? [] : ['the cart is empty'];
  const spec = { id: 'shop', relFile: 'shop.md', lines: {}, frontmatter: { route, flows: ids.map((id) => ({ id, steps: [] })), invariants, checks: {} } } as unknown as Spec;
  const seen: Held[] = [];
  const gone = (page: Page): Promise<void> => page.goto(`${site.url}/gone`).then(() => undefined, () => undefined);
  const result = await runFlowPass({
    browser,
    spec,
    baseURL: site.url,
    width: 1440,
    checks: [],
    devServer: false,
    links: { check: async () => ({ status: 200, method: 'HEAD' }) },
    excludes: [],
    runDir: await freshRunDir(),
    key: 'shop@1440',
    ...(storageState === undefined ? {} : { storageState }),
    ...(judged === undefined ? {} : { judge: { judge: async (page: Page) => (judged.push(await held(page)), []) } }),
    flows: {
      run: async (page, { flow, restart }) => {
        const attempt = async (): Promise<void> => {
          if (unloaded.includes(flow.id)) return gone(page);
          await page.goto(`${site.url}${route}`);
          seen.push(await held(page));
          await leave(page);
          await end?.(page);
        };
        await attempt();
        if (again && (await restart?.()) === true) await attempt();
        return { specId: 'shop', route: '/', flowId: flow.id, viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 0 };
      },
    },
    timeouts: { navigationMs: 3000, networkIdleMs: 2000, settleMs: 0 },
    onContext: blockNonLoopback,
  });
  return { seen, warnings: result.warnings };
}

describe('the journeys of one spec', () => {
  it('each start from what the first started from, whatever the one before left', async () => {
    const { seen, warnings } = await seenBy(['add', 'check-out', 'again']);
    const clean: Held = { cookies: ['visit=1'], local: { theme: 'light' }, session: {}, databases: [] };
    expect(seen).toEqual([clean, clean, clean]);
    expect(warnings).toEqual([]);
  });

  // a server keeps a cart under the session cookie it gave: the next journey must be a new visitor to it
  it('are each a new visitor to a server that hands out sessions', async () => {
    const { seen } = await seenBy(['add', 'check-out'], { route: '/session' });
    const sessions = seen.map((found) => found.cookies.find((cookie) => cookie.startsWith('session=')));
    expect(sessions).toEqual([expect.stringMatching(/^session=\d+$/), expect.stringMatching(/^session=\d+$/)]);
    expect(sessions[1]).not.toBe(sessions[0]);
  });

  // a browser's own error page has no storage of its own to clear: the rest is cleared all the same
  it('clear what is left also after a journey that ends on a page that did not load', async () => {
    const { seen, warnings } = await seenBy(['add', 'check-out'], { end: (page) => page.goto(`${site.url}/gone`).then(() => undefined, () => undefined) });
    expect(seen[1]).toMatchObject({ cookies: ['visit=1'], local: { theme: 'light' }, databases: [] });
    // the session storage of the app cannot be reached from there, and the next journey may find it: that is said
    expect(warnings).toEqual([expect.stringMatching(/^flow check-out of shop may see what the flow before it left in the browser: session storage was not cleared/)]);
  });

  // the tab was cleared before it, and nothing of the app has been in it since
  it('give no warning after a journey whose page never loaded', async () => {
    const { seen, warnings } = await seenBy(['add', 'no-load', 'check-out'], { unloaded: ['no-load'] });
    const clean: Held = { cookies: ['visit=1'], local: { theme: 'light' }, session: {}, databases: [] };
    expect(seen).toEqual([clean, clean]);
    expect(warnings).toEqual([]);
  });

  // the pass itself loaded the app in the tab before the first journey, so what that wrote may still be there
  it('say that session storage may be left when the first journey never loaded its page', async () => {
    const { warnings } = await seenBy(['no-load', 'check-out'], { unloaded: ['no-load'] });
    expect(warnings).toEqual([expect.stringMatching(/^flow check-out of shop may see what the flow before it left in the browser: session storage was not cleared/)]);
  });

  it('start a second attempt as they started the first', async () => {
    const { seen, warnings } = await seenBy(['add', 'check-out'], { again: true });
    const clean: Held = { cookies: ['visit=1'], local: { theme: 'light' }, session: {}, databases: [] };
    expect(seen).toEqual([clean, clean, clean, clean]);
    expect(warnings).toEqual([]);
  });

  // the pass loaded the page before the first journey, so that journey is not a first visit: its second attempt and the
  // judge are none either
  it('start a second attempt of the first journey from what the first attempt started from', async () => {
    const { seen } = await seenBy(['add', 'check-out'], { route: '/once', again: true });
    expect(seen.map((found) => found.local.visits)).toEqual(['2', '2', '1', '1']);
  });

  it('give the judge what the first journey started from', async () => {
    const judged: Held[] = [];
    await seenBy(['add', 'check-out'], { route: '/once', judged });
    expect(judged.map((found) => [found.local.visits, found.local.cart])).toEqual([['2', undefined]]);
  });

  it('leave a spec with a saved sign-in as it is for a second attempt and for the judge', async () => {
    const state = join(await freshRunDir(), 'state.json');
    await writeFile(state, JSON.stringify({ cookies: [], origins: [] }));
    const judged: Held[] = [];
    const { seen } = await seenBy(['add'], { storageState: state, again: true, judged });
    expect(seen.map((found) => found.local.cart)).toEqual([undefined, '1 lamp']);
    expect(judged.map((found) => found.local.cart)).toEqual(['1 lamp']);
  });

  it('leave nothing on the page that is judged', async () => {
    const judged: Held[] = [];
    const { warnings } = await seenBy(['add', 'check-out'], { judged });
    expect(judged).toEqual([{ cookies: ['visit=1'], local: { theme: 'light' }, session: {}, databases: [] }]);
    expect(warnings).toEqual([]);
  });

  it('keep the saved sign-in of the spec, every one of them', async () => {
    const state = join(await freshRunDir(), 'state.json');
    const origin = new URL(site.url).origin;
    await writeFile(
      state,
      JSON.stringify({
        cookies: [{ name: 'sid', value: 'abc', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
        origins: [{ origin, localStorage: [{ name: 'token', value: 't1' }] }],
      }),
    );
    const { seen } = await seenBy(['add', 'check-out'], { storageState: state });
    const signedIn: Held = { cookies: ['sid=abc', 'visit=1'], local: { theme: 'light', token: 't1' }, session: {}, databases: [] };
    expect(seen).toEqual([signedIn, signedIn]);
  });
});
