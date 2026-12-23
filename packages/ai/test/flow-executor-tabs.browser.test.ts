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

let browser: Browser;
let site: TestServer;
let other: TestServer;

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
async function run(spec: Spec, model: ModelClient | null = null, settleMs = QUICK.settleMs, untracked = false) {
  const dir = await makeTempDir('sj-tabs-');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await blockNonLoopback(context);
  const first = await context.newPage();
  if (untracked) await context.newPage();
  const ex = createFlowExecutor({ cacheDir: dir, client: model, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, settleMs } });
  const result = await ex.run(first, { spec, flow: spec.frontmatter.flows[0]!, baseURL: site.url, setPhase: () => undefined, runDir: '/unused' });
  const left = context.pages().length;
  await context.close();
  return { result, openPages: left };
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

  it.each([
    ['a link', '/partner'],
    ['window.open', '/partner-window'],
  ])('fails the step, with no retry and no model call, when %s opens a tab on another origin, which gets no request', async (_what, url) => {
    const fake = fakeModel([{ when: 'Partner', reply: { actions: [{ kind: 'click', target: { role: 'button', name: 'Ask' } }] } }]);
    const { result, openPages } = await run(tabSpec(url, ['Click Partner', 'Click Ask']), client(fake));
    expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
    expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', error: `the link opened a new tab on ${new URL(other.url).host}` })]);
    expect(fake.requests).toHaveLength(0);
    expect(other.requests).toEqual([]);
    expect(site.requests.map((r) => r.url)).toContain(url); // positive control: the flow ran
    expect(openPages).toBe(1);
  });

  it('fails the step when the new tab is redirected to another origin, and acts on nothing there', async () => {
    const { result } = await run(tabSpec('/partner-redirect', ['Click Partner', 'Click Ask']));
    expect(result).toMatchObject({ status: 'failed', attempts: 1 });
    expect(result.steps).toEqual([expect.objectContaining({ status: 'failed', error: `the link opened a new tab on ${new URL(other.url).host}` })]);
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
  ])('fails the step when an earlier of two new tabs %s, although the newest stays on the app', async (_what, url) => {
    // the pause after the step is long, so both tabs are open when the flow looks for them
    const { result, openPages } = await run(tabSpec(url, ['Click Partner', 'Click Ask']), null, 1500);
    expect(result).toMatchObject({ status: 'failed', attempts: 1 });
    expect(result.steps).toEqual([expect.objectContaining({ status: 'failed', error: `the link opened a new tab on ${new URL(other.url).host}` })]);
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
