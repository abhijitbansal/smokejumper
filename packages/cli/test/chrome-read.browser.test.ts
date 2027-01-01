// What reading Chrome may not do to the person's browser, over real CDP: answer a dialog of another tab, or run a site's
// service worker. The "person's Chrome" is the default context of a browser of this file.
import { chromium, type Browser, type BrowserContext, type Dialog, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { launchOwnBrowser, OWN_BROWSER_HOOK_MS, type OwnBrowser } from '../../../test/helpers/own-browser';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { connectCdp, type CdpConnect } from '../src/auth/cdp';
import { endpointOf, importFromChrome } from '../src/auth/chrome-attach';

let started: OwnBrowser;
let chrome: Browser;
let person: BrowserContext;
let endpoint: string;
beforeAll(async () => {
  started = await launchOwnBrowser();
  endpoint = `http://127.0.0.1:${started.cdpPort}`;
  chrome = await chromium.connectOverCDP(endpoint, { noDefaults: true });
  person = chrome.contexts()[0]!;
}, OWN_BROWSER_HOOK_MS);
afterAll(async () => {
  // over CDP this only disconnects; there is nothing to close when the attach failed
  try {
    await chrome?.close();
  } finally {
    await started?.close();
  }
}, OWN_BROWSER_HOOK_MS);

const servers: TestServer[] = [];
const tabs: Page[] = [];
afterEach(async () => {
  await Promise.all(tabs.splice(0).map((tab) => tab.close()));
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function openTab(url: string): Promise<Page> {
  const tab = await person.newPage();
  tabs.push(tab);
  await tab.goto(url);
  return tab;
}

/** Answers every navigation to `/` itself, with a page that leaves a mark and calls the app. */
const WORKER = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate' || new URL(event.request.url).pathname !== '/') return;
  const body = "<script>localStorage.setItem('worker_ran', '1'); fetch('/beacon')</script>";
  event.respondWith(new Response(body, { headers: { 'content-type': 'text/html' } }));
});
`;

describe('reading the person’s Chrome', () => {
  it('leaves a dialog of another tab for the person to answer', async () => {
    const server = await startServer({ routes: { '/seed': respond.html('<h1>seed</h1>') } });
    servers.push(server);
    const own = await openTab(`${server.url}/seed`);
    // with a listener the test's own connection leaves the dialog open: only the code under test could answer it
    const held: Dialog[] = [];
    own.on('dialog', (dialog) => held.push(dialog));
    let answered: Promise<boolean> | undefined;
    const connect: CdpConnect = async (address) => {
      const connection = await connectCdp(address);
      answered = own.evaluate(() => confirm('keep?'));
      await expect.poll(() => held.length).toBe(1);
      return connection;
    };

    // another site than the tab with the dialog, so that tab's dialog does not hold up the read
    await importFromChrome({ connect, endpoint, origins: [`http://localhost:${server.port}`] });

    await held[0]!.accept();
    expect(await answered).toBe(true);
  });

  it('reads a browser started with --remote-debugging-port through its bare port', async () => {
    const server = await startServer({ routes: { '/seed': respond.html('<h1>seed</h1>') } });
    servers.push(server);
    const own = await openTab(`${server.url}/seed`);
    await own.evaluate(() => localStorage.setItem('sj_tok', 'v1'));

    // this browser refuses the address without a browser id: the one with it, asked for over http, is used
    const bare = endpointOf({ endpoint: String(started.cdpPort), dir: null })!;
    const read = await importFromChrome({ endpoint: bare, origins: [server.url] });

    expect(read.origins).toEqual([{ origin: server.url, localStorage: [{ name: 'sj_tok', value: 'v1' }] }]);
  });

  it('does not let a service worker of the site answer its tab', async () => {
    const server = await startServer({
      routes: {
        '/seed': respond.html('<h1>seed</h1>'),
        '/sw.js': (_req, res) => void res.writeHead(200, { 'content-type': 'text/javascript' }).end(WORKER),
        '/beacon': respond.status(200, 'ok'),
      },
    });
    servers.push(server);
    const own = await openTab(`${server.url}/seed`);
    await own.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      localStorage.setItem('sj_tok', 'v1');
    });
    // control: the worker does answer a navigation of the person's browser
    const control = await openTab(`${server.url}/`);
    expect(await control.evaluate(() => localStorage.getItem('worker_ran'))).toBe('1');
    await own.evaluate(() => localStorage.removeItem('worker_ran'));
    const beacons = server.requests.filter((request) => request.url === '/beacon').length;
    await control.close();
    tabs.splice(tabs.indexOf(control), 1);

    const read = await importFromChrome({ endpoint, origins: [server.url] });

    await own.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.unregister());
    expect(read.origins).toEqual([{ origin: server.url, localStorage: [{ name: 'sj_tok', value: 'v1' }] }]);
    expect(server.requests.filter((request) => request.url === '/beacon')).toHaveLength(beacons);
  });
});
