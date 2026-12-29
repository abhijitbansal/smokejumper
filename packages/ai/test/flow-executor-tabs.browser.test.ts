import type { Browser } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { silentLogger } from '@smokejumper/core';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { createFlowExecutor, type ModelClient } from '../src/index';
import { fakeModel } from './helpers/fake-model';
import { client, QUICK } from './flow-executor-harness';

const page = (body: string): string => `<!doctype html><html lang="en"><title>t</title><body><main>${body}</main></body></html>`;

/**
 * The time a tab counts as the click's, in the tests of one that comes too late: the product's is 5 s, which
 * flow-tabs.test.ts holds on both sides. Their tabs open at 3 s.
 */
const SHORT_CLAIM_MS = 1500;
/** Opens `url` 3 s after the click, past the time a tab is the click's in these tests, and writes Done after that. */
const later = (url: string): string => `setTimeout(() => window.open('${url}'), 3000); setTimeout(() => { document.querySelector('h1').textContent = 'Done'; }, 4500)`;

let browser: Browser;
let site: TestServer;
let other: TestServer;
/** The name of the button of `/partner-renamed`. */
let askName = 'Ask';

beforeAll(async () => {
  browser = await connectBrowser();
  other = await startServer({ routes: { '/x': respond.html(page('<h1>Partner</h1><button>Ask</button>')) } });
  site = await startServer({
    routes: {
      '/help': respond.html(page('<h1>Help centre</h1><button onclick="this.after(\'Sent\')">Ask</button>')),
      '/link': respond.html(page('<h1>Shop</h1><a href="/help" target="_blank">Help</a>')),
      '/window': respond.html(page('<h1>Shop</h1><button onclick="window.open(\'/help\')">Help</button>')),
      '/noopener': respond.html(page('<h1>Shop</h1><a href="/help" target="_blank" rel="noopener">Help</a>')),
      '/partner': respond.html(page(`<h1>Shop</h1><a href="${other.url}/x" target="_blank">Partner</a>`)),
      '/partner-window': respond.html(page(`<h1>Shop</h1><button onclick="window.open('${other.url}/x')">Partner</button>`)),
      '/partner-redirect': respond.html(page('<h1>Shop</h1><a href="/go" target="_blank">Partner</a>')),
      '/go': respond.redirect(`${other.url}/x`),
      '/partner-gone': respond.html(page('<h1>Shop</h1><a href="/go-gone" target="_blank">Partner</a>')),
      '/go-gone': respond.redirect(`${other.url}/nothing`),
      '/partner-form': respond.html(page(`<h1>Shop</h1><form method="post" action="${other.url}/x" target="_blank"><button>Partner</button></form>`)),
      '/partner-stays': respond.html(page(`<h1>Shop</h1><a href="${other.url}/x" target="_blank">Partner</a><button onclick="this.after('Sent')">Ask</button>`)),
      '/partner-renamed': (req, res) => respond.html(page(`<h1>Shop</h1><a href="${other.url}/x" target="_blank">Partner</a><button onclick="this.after('Sent')">${askName}</button>`))(req, res),
      // the tab is opened while the page loads, by no step
      '/startup': respond.html(page('<h1>Shop</h1><button>Stay</button><script>window.open(\'/help\');</script>')),
      // the second step fails (a disabled button), so the flow is retried: the tab of the first attempt must be gone
      '/help-disabled': respond.html(page('<h1>Help centre</h1><button disabled>Buy</button>')),
      '/retry': respond.html(page('<h1>Shop</h1><a href="/help-disabled" target="_blank">Help</a>')),
      // two tabs from one click: the first leaves the app, the newest stays on it
      // the second tab opens later, so that it is the newest one heard of
      '/redirect-then-app': respond.html(page('<h1>Shop</h1><button onclick="window.open(\'/go\'); setTimeout(() => window.open(\'/help\'), 500)">Partner</button>')),
      '/blank-then-app': respond.html(
        page(`<h1>Shop</h1><button onclick="const w = window.open(''); setTimeout(() => { w.location = '${other.url}/x'; }, 300); window.open('/help')">Partner</button>`),
      ),
      // a tab that is opened blank and given its address a second later
      '/later': respond.html(page('<h1>Shop</h1><button onclick="const w = window.open(\'\'); setTimeout(() => { w.location = \'/help\'; }, 1000)">Help</button>')),
      // a link that says it opens a new tab, which its own script opens a moment after the click; `Ask` is on this page too
      '/link-late': respond.html(page('<h1>Shop</h1><button>Ask</button><a href="/help" target="_blank" onclick="event.preventDefault(); setTimeout(() => window.open(this.href), 800)">Help</a>')),
      // the same from a button, which says nothing about a tab
      '/window-late': respond.html(page('<h1>Shop</h1><button onclick="setTimeout(() => window.open(\'/help\'), 1000)">Help</button>')),
      // within the 5 seconds in which a tab counts as the click's, and (the two below) past the shorter time of their tests
      '/window-in-time': respond.html(page('<h1>Shop</h1><button onclick="setTimeout(() => window.open(\'/help\'), 3500)">Help</button>')),
      '/window-too-late': respond.html(page('<h1>Shop</h1><button onclick="setTimeout(() => window.open(\'/help\'), 3000)">Help</button>')),
      '/partner-too-late': respond.html(page(`<h1>Shop</h1><button onclick="setTimeout(() => window.open('${other.url}/x'), 3000)">Partner</button>`)),
      // a tab whose page answers after the flow has given up waiting for it
      '/link-slow': respond.html(page('<h1>Shop</h1><a href="/help-slow" target="_blank">Help</a>')),
      '/help-slow': respond.delay(3000, respond.html(page('<h1>Help centre</h1><button onclick="this.after(\'Sent\')">Ask</button>'))),
      '/partner-late': respond.html(page(`<h1>Shop</h1><a href="${other.url}/x" target="_blank" onclick="event.preventDefault(); setTimeout(() => window.open(this.href), 800)">Partner</a>`)),
      '/partner-window-late': respond.html(page(`<h1>Shop</h1><button onclick="setTimeout(() => window.open('${other.url}/x'), 1000)">Partner</button>`)),
      // a click that downloads, in a new tab that never comes, and a tab the page opens by itself 3 s later
      '/export-own': respond.html(page(`<h1>Shop</h1><a href="/export.csv" target="_blank" onclick="${later('/help')}">Export</a>`)),
      '/export-partner': respond.html(page(`<h1>Shop</h1><a href="/export.csv" target="_blank" onclick="${later(`${other.url}/x`)}">Export</a>`)),
      '/export.csv': (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="export.csv"' });
        res.end('a,b\n');
      },
      // a tab of its own at once, and one on another origin while the flow settles on the first
      '/partner-after-own': respond.html(page(`<h1>Shop</h1><button onclick="window.open('/help'); setTimeout(() => window.open('${other.url}/x'), 3750)">Help</button>`)),
      // the page opens a tab on its own, a while after it loaded
      '/own-tab': respond.html(page('<h1>Shop</h1><input aria-label="Name"><script>setTimeout(() => window.open(\'/help\'), 1500);</script>')),
    },
  });
});
afterAll(async () => {
  await browser.close();
  await site.close();
  await other.close();
});
beforeEach(() => {
  site.requests.length = 0;
  other.requests.length = 0;
});

const tabSpec = (url: string, steps: string[], expectation?: string): Spec =>
  parseSpec(
    `---\nroute: /shop\nurl: ${url}\npurpose: p\nflows:\n  - id: f\n    steps: [${steps.join(', ')}]\n${expectation ? `    expect: '${expectation}'\n` : ''}status: approved\n---\n`,
    '/r/specs/shop.md',
    '/r',
  ).spec;

/** `untracked` opens one more page before the flow: a tab that no step of the flow is heard to open. */
async function run(spec: Spec, model: ModelClient | null = null, settleMs = QUICK.settleMs, untracked = false, timeouts: Partial<typeof QUICK & { tabClaimMs: number }> = {}, cacheDir?: string) {
  const dir = cacheDir ?? (await makeTempDir('sj-tabs-'));
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await blockNonLoopback(context);
  const first = await context.newPage();
  if (untracked) await context.newPage();
  const ex = createFlowExecutor({ cacheDir: dir, client: model, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, settleMs, ...timeouts } });
  const result = await ex.run(first, { spec, flow: spec.frontmatter.flows[0]!, baseURL: site.url, setPhase: () => undefined, runDir: '/unused' });
  const left = context.pages().length;
  await context.close();
  return { result, openPages: left, warnings: ex.warnings() };
}

describe('a flow click that opens a new tab', () => {
  it.each([
    ['a link with target=_blank', '/link'],
    ['a button that calls window.open', '/window'],
    ['a link with rel=noopener', '/noopener'],
  ])('goes on in the new tab after %s: the next step and the expectation read it', async (_what, url) => {
    const { result, openPages } = await run(tabSpec(url, ['Click Help', 'Click Ask'], 'shows "Sent" and goes to /help'));
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed' }, { status: 'passed' }], expect: { status: 'passed' } });
    expect(openPages).toBe(1); // the tab is closed when the flow ends
  });

  const HOST = (): string => new URL(other.url).host;
  const APP = (): string => new URL(site.url).host;
  const NOTE = (): string => `an earlier step opened ${HOST()} in a new tab, which was closed: a journey acts only on ${APP()}`;

  it.each([
    ['a link', '/partner'],
    ['window.open', '/partner-window'],
    ['a redirect', '/partner-redirect'],
  ])('counts the step as done when %s opens a tab on another origin, closes the tab and fails the step that needs that site', async (_what, url) => {
    const { result, openPages } = await run(tabSpec(url, ['Click Partner', 'Click Ask']));
    expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
    expect(result.steps).toMatchObject([{ status: 'passed' }, { status: 'failed', error: expect.stringContaining(NOTE()) }]);
    expect(site.requests.map((r) => r.url)).toContain(url); // positive control: the flow ran
    expect(openPages).toBe(1);
  });

  it.each([
    ['a link', '/partner'],
    ['window.open', '/partner-window'],
  ])('asks the other origin for nothing when %s opens a tab on it, and no model about the step', async (_what, url) => {
    const fake = fakeModel([]);
    const { result } = await run(tabSpec(url, ['Click Partner']), client(fake));
    expect(result).toMatchObject({ status: 'passed', attempts: 1, modelCalls: 0 });
    expect(fake.requests).toHaveLength(0);
    expect(other.requests).toEqual([]);
  });

  // what the model would find on the app instead is another thing than the step means
  it('fails the step that needs the closed site also with a model, which is not asked', async () => {
    const fake = fakeModel([]);
    const { result } = await run(tabSpec('/partner', ['Click Partner', 'Click Ask']), client(fake));
    expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
    expect(result.steps).toMatchObject([{ status: 'passed' }, { status: 'failed', error: expect.stringContaining(NOTE()) }]);
    expect(fake.requests).toHaveLength(0);
  });

  // the step was done on the app before, so what it means is not on the closed site
  it('still asks the model for a step whose cached button has another name now', async () => {
    const dir = await makeTempDir('sj-tabs-cached-');
    const spec = tabSpec('/partner-renamed', ['Click Partner', 'Click Ask'], 'shows "Sent"');
    askName = 'Ask';
    expect((await run(spec, null, QUICK.settleMs, false, {}, dir)).result).toMatchObject({ status: 'passed' });
    askName = 'Send';
    const fake = fakeModel([{ when: 'Click Ask', reply: { actions: [{ kind: 'click', target: { role: 'button', name: 'Send' } }] } }]);
    const { result } = await run(spec, client(fake), QUICK.settleMs, false, {}, dir);
    expect(result).toMatchObject({ status: 'healed', modelCalls: 1 });
  });

  it('goes on in the first page, and says in a warning that the other page was not checked', async () => {
    const { result, warnings } = await run(tabSpec('/partner-stays', ['Click Partner', 'Click Ask'], 'shows "Sent"'));
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed' }, { status: 'passed' }], expect: { status: 'passed' } });
    expect(warnings).toEqual([`shop flow f: a new tab on ${HOST()} was opened and closed; the journey did not check that page`]);
  });

  it('fails the step when a form opens the other origin in a new tab: what it sends was stopped', async () => {
    const { result } = await run(tabSpec('/partner-form', ['Click Partner']));
    expect(result).toMatchObject({ status: 'failed', attempts: 1 });
    expect(result.steps).toMatchObject([{ status: 'failed', error: `the link opened a new tab on ${HOST()}, and the form it sends there was stopped` }]);
    expect(other.requests).toEqual([]);
  });

  it('fails the step when the page that a redirect opens there is an error', async () => {
    const { result } = await run(tabSpec('/partner-gone', ['Click Partner']));
    expect(result).toMatchObject({ status: 'failed', attempts: 1 });
    expect(result.steps).toMatchObject([{ status: 'failed', error: `the link opened a new tab on ${HOST()}, which answered 404` }]);
  });

  it('says that a new tab was opened and not followed when an expectation fails', async () => {
    // the pause before the first step is long, so the tab of the page load is surely heard of before the step
    const { result, openPages } = await run(tabSpec('/startup', ['Click Stay'], 'shows "Help centre"'), null, 1500);
    expect(result.status).toBe('failed');
    expect(result.expect).toMatchObject({ status: 'failed', error: expect.stringContaining('(a new tab was opened and not followed)') });
    expect(openPages).toBe(1);
  });

  it('closes the tab of a failed attempt before the retry, which starts on the first page again', async () => {
    const { result, openPages } = await run(tabSpec('/retry', ['Click Help', 'Click Buy']));
    expect(result).toMatchObject({ status: 'failed', attempts: 2, steps: [{ status: 'passed' }, { status: 'failed' }] });
    expect(openPages).toBe(1);
  });

  it.each([
    ['is redirected there', '/redirect-then-app'],
    ['is opened blank and sent there', '/blank-then-app'],
  ])('goes on in the tab of the app when an earlier of two new tabs %s', async (_what, url) => {
    // the pause after the step is long, so both tabs are open when the flow looks for them
    const { result, openPages } = await run(tabSpec(url, ['Click Partner', 'Click Ask'], 'shows "Sent" and goes to /help'), null, 1500);
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ status: 'passed', attempts: 1 });
    expect(openPages).toBe(1);
  });

  it('goes on in a tab that is opened blank and given its address later', async () => {
    const { result } = await run(tabSpec('/later', ['Click Help', 'Click Ask'], 'shows "Sent" and goes to /help'));
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ status: 'passed', attempts: 1 });
  });

  it('closes every page of the context but the first when the flow ends, one it never heard of too', async () => {
    const { result, openPages } = await run(tabSpec('/link', ['Click Help']), null, QUICK.settleMs, true);
    expect(result.status).toBe('passed');
    expect(openPages).toBe(1);
  });
});

// long enough that a tab which opens about a second after the click is there before the wait for it ends
const PATIENT = { resolveMs: 4000 };
const late = (spec: Spec, model: ModelClient | null = null) => run(spec, model, QUICK.settleMs, false, PATIENT);

describe('a tab that opens a moment after the click', () => {
  it.each<[string, string, string[], string]>([
    ['the next step, on a page that has the same button', '/link-late', ['Click Help', 'Click Ask'], 'shows "Sent" and goes to /help'],
    ['the expectation of a link', '/link-late', ['Click Help'], 'goes to /help'],
    ['the next step after a button', '/window-late', ['Click Help', 'Click Ask'], 'shows "Sent" and goes to /help'],
    ['the expectation of a button', '/window-late', ['Click Help'], 'goes to /help'],
    ['the next step, when the page of the tab answers slowly', '/link-slow', ['Click Help', 'Click Ask'], 'shows "Sent" and goes to /help-slow'],
  ])('is where the flow goes on for %s', async (_what, url, steps, expectation) => {
    const { result, openPages } = await late(tabSpec(url, steps, expectation));
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ status: 'passed', attempts: 1, expect: { status: 'passed' } });
    expect(result.steps.map((s) => s.status)).toEqual(steps.map(() => 'passed'));
    expect(openPages).toBe(1);
  });

  it('is where every clause of the expectation is read, one that held on the first page too', async () => {
    // a failing expectation is looked for until `resolveMs` is over; the tab opens 1 s after the click
    const { result } = await run(tabSpec('/window-late', ['Click Help'], 'shows "Shop" and goes to /help'), null, QUICK.settleMs, false, { resolveMs: 2500 });
    expect(result.expect).toMatchObject({ status: 'failed', error: 'no visible element matches {"text":"Shop"}' });
  });

  it('closes a tab on another origin as an early one, with no request there', async () => {
    const { result } = await late(tabSpec('/partner-late', ['Click Partner', 'Click Ask']));
    expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
    expect(result.steps).toMatchObject([{ status: 'passed' }, { status: 'failed', error: expect.stringContaining('an earlier step opened') }]);
    expect(other.requests).toEqual([]);
  });

  it.each([
    ['on the app', '/export-own'],
    ['on another origin', '/export-partner'],
  ])('is not the tab of a click that only downloaded, %s', async (_what, url) => {
    // Done shows 4.5 s after the click, well inside the time the expectation is looked for
    const { result } = await run(tabSpec(url, ['Click Export'], 'shows "Done"'), null, QUICK.settleMs, false, { resolveMs: 6000, tabClaimMs: SHORT_CLAIM_MS });
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed' }], expect: { status: 'passed' } });
    expect(site.requests.map((r) => r.url)).toContain('/export.csv'); // positive control: the click asked for the file
    expect(other.requests).toEqual([]);
  });

  it('passes the only step of a flow with no expectation when a link opens the other origin a moment after the click', async () => {
    const { result, warnings } = await late(tabSpec('/partner-late', ['Click Partner']));
    expect(result).toMatchObject({ status: 'passed', steps: [{ status: 'passed' }] });
    expect(warnings).toHaveLength(1);
    expect(other.requests).toEqual([]);
  });

  it('passes the last step of a flow with no expectation for a tab on another origin that came after it was last looked for', async () => {
    // the flow settles 2.5 s after the click, goes to the tab of the click, and settles 2.5 s again: the other tab comes between
    const { result, openPages } = await run(tabSpec('/partner-after-own', ['Click Help']), null, 2500);
    expect(result).toMatchObject({ status: 'passed', attempts: 1, steps: [{ status: 'passed' }] });
    expect(site.requests.map((r) => r.url)).toContain('/help'); // the tab of the click did open
    expect(other.requests).toEqual([]);
    expect(openPages).toBe(1);
  });

  // the expectation is looked for longer than the tab takes, so the tab is there while it still waits
  const WAITING = { resolveMs: 9000 };
  const waiting = (spec: Spec) => run(spec, null, QUICK.settleMs, false, WAITING);

  it('is followed when it opens within 5 seconds of the click', async () => {
    const { result } = await waiting(tabSpec('/window-in-time', ['Click Help'], 'goes to /help'));
    expect(result).toMatchObject({ status: 'passed', expect: { status: 'passed' } });
  });

  // these two look for the expectation past the 3 s of their tab, so it is there while they still wait
  const tooLate = (spec: Spec) => run(spec, null, QUICK.settleMs, false, { resolveMs: 4500, tabClaimMs: SHORT_CLAIM_MS });

  it('is not followed when it opens after the time a tab is the click\'s, and the expectation that fails says so', async () => {
    const { result } = await tooLate(tabSpec('/window-too-late', ['Click Help'], 'shows "Help centre"'));
    expect(result).toMatchObject({ status: 'failed', expect: { status: 'failed', error: 'no visible element matches {"text":"Help centre"} (a tab opened later and was not followed)' } });
    expect(site.requests.map((r) => r.url)).toContain('/help'); // the tab did open
  });

  it('fails nothing on its account when a later one is for another origin, which still gets no request', async () => {
    const { result } = await tooLate(tabSpec('/partner-too-late', ['Click Partner'], 'goes to /x'));
    expect(result.expect).toMatchObject({ status: 'failed', error: expect.stringMatching(/does not match "\/x" \(a tab opened later and was not followed\)$/) });
    expect(result.steps).toMatchObject([{ status: 'passed' }]);
    expect(other.requests).toEqual([]);
  });

  it('fails an expectation that needs the other origin and says why, with no request there', async () => {
    const { result } = await late(tabSpec('/partner-window-late', ['Click Partner'], 'goes to /x'));
    expect(result).toMatchObject({ status: 'failed', expect: { status: 'failed', error: expect.stringContaining(`opened ${new URL(other.url).host} in a new tab, which was closed`) } });
    expect(other.requests).toEqual([]);
    expect(site.requests.map((r) => r.url)).toContain('/partner-window-late'); // positive control: the flow ran
  });

  it('is not followed when the page opened it on its own and no click or press was made', async () => {
    const { result } = await late(tabSpec('/own-tab', ['Fill Name with x'], 'shows "Help centre"'));
    expect(result.steps).toMatchObject([{ status: 'passed' }]);
    expect(result.expect).toMatchObject({ status: 'failed', error: 'no visible element matches {"text":"Help centre"} (a new tab was opened and not followed)' });
  });
});
