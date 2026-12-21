import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Browser, Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSkippedPaths, guardDestructiveRequests, silentLogger, type FlowResult } from '@smokejumper/core';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { Budget, createFlowExecutor, createLlmLogger, createModelClient, type CompletionRequest, type CompletionResult, type ModelClient } from '../src/index';
import { fakeModel, type FakeModel } from './helpers/fake-model';

const pagesDir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'pages');
const FILL_STEP = 'Fill shipping address with fixture data';
const FILL_REPLY = {
  actions: [
    { kind: 'fill', target: { label: 'Full name' }, value: 'Jane Tester' },
    { kind: 'fill', target: { label: 'Street' }, value: '1 Test Street' },
  ],
};
const QUICK = { resolveMs: 300, actionMs: 1500, idleMs: 400, settleMs: 20 };

describe('flow executor', () => {
  let browser: Browser;
  let server: TestServer;
  let other: TestServer;

  beforeAll(async () => {
    browser = await connectBrowser();
    other = await startServer({ routes: { '/x': respond.html('<!doctype html><title>other</title><h1>other</h1>') } });
    server = await startServer({
      dir: pagesDir,
      routes: {
        '/out': (req, res) => respond.redirect(`${other.url}/x`)(req, res),
        '/leave': respond.html(`<!doctype html><html lang="en"><title>leave</title><body><main><a href="${other.url}/x">Leave the shop</a></main></body></html>`),
        '/leave-by-script': respond.html(`<!doctype html><html lang="en"><title>leave</title><body><main><button onclick="location.href='${other.url}/x'">Sign in elsewhere</button></main></body></html>`),
        // a click that starts a redirect off the app only after the executor has looked, and no card field to fill afterwards
        '/pay-ok': respond.html('<!doctype html><html lang="en"><title>pay</title><body><main><button>Start</button><label>Card <input></label></main></body></html>'),
        '/pay-late': respond.html(`<!doctype html><html lang="en"><title>pay</title><body><main><button onclick="setTimeout(() => { location.href = '/out'; }, 150)">Start</button></main></body></html>`),
        // the same button, but its own click navigates off the app at once (a direct navigation, aborted by the guard)
        '/pay-leave': respond.html(`<!doctype html><html lang="en"><title>pay</title><body><main><button onclick="location.href = '${other.url}/x'">Start</button><label>Card <input></label></main></body></html>`),
        // a page that is sent off the app by a timer while the executor is still polling its expectation
        '/late-ok': respond.html('<!doctype html><html lang="en"><title>late</title><body><main><h1>Welcome</h1><button>Go</button></main></body></html>'),
        '/late-redirect': respond.html(`<!doctype html><html lang="en"><title>late</title><body><main><h1>Waiting</h1><button>Go</button></main></body></html>
<script>setTimeout(() => { location.href = '/out'; }, 900);</script>`),
      },
    });
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
    await other.close();
  });

  const spec = (page: string, flow: string, extra = ''): Spec =>
    parseSpec(`---\nroute: /flow\nurl: /${page}\npurpose: p\nflows:\n${flow}${extra}status: approved\n---\n`, '/r/specs/flow.md', '/r').spec;
  const PLACE_ORDER = `  - id: place-order\n    steps:\n      - ${FILL_STEP}\n      - Select Standard shipping\n      - Click Place order\n    expect: 'shows "Order #"'\n`;
  const placeOrder = (page = 'flow.html') => spec(page, PLACE_ORDER);

  const client = (fake: FakeModel, maxUsd = 10): ModelClient =>
    createModelClient({
      provider: fake.provider,
      budget: new Budget({ maxUsd, deadline: Number.POSITIVE_INFINITY }),
      logger: createLlmLogger('/dev/null'),
      baseURL: 'https://api.anthropic.com/v1',
    });
  const executor = (cacheDir: string, c: ModelClient | null) =>
    createFlowExecutor({ cacheDir, client: c, model: 'claude-haiku-4-5', log: silentLogger, timeouts: QUICK });

  // a longer locator wait, so a redirect started by an earlier action has landed before the wait ends
  const patientExecutor = (cacheDir: string, c: ModelClient | null) =>
    createFlowExecutor({ cacheDir, client: c, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, resolveMs: 1500 } });

  async function run(ex: ReturnType<typeof executor>, s: Spec, flowIndex = 0): Promise<{ result: FlowResult; page: Page; phases: string[]; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await blockNonLoopback(context);
    const page = await context.newPage();
    const phases: string[] = [];
    const flow = s.frontmatter.flows[flowIndex]!;
    await page.goto(`${server.url}${s.frontmatter.url}`);
    const result = await ex.run(page, { spec: s, flow, baseURL: server.url, setPhase: (p) => phases.push(p), runDir: '/unused' });
    return { result, page, phases, close: () => context.close() };
  }
  const cacheFile = (dir: string) => join(dir, 'flow.json');
  const readCache = async (dir: string) => JSON.parse(await readFile(cacheFile(dir), 'utf8')) as { entries: Record<string, { kind: string; resolvedBy: string; healedFrom?: unknown; actions?: unknown[]; assertions?: unknown[] }> };

  it('first run: plain steps resolve by rules, the fill step takes exactly one model call, and the cache is written', async () => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([{ when: FILL_STEP, reply: FILL_REPLY }]);
    const { result, page, phases, close } = await run(executor(dir, client(fake)), placeOrder());
    expect(result).toMatchObject({ specId: 'flow', route: '/flow', flowId: 'place-order', viewport: 1440, status: 'passed', attempts: 1, modelCalls: 1 });
    expect(result.steps.map((s) => [s.status, s.resolvedBy])).toEqual([['passed', 'model'], ['passed', 'rules'], ['passed', 'rules']]);
    expect(result.expect).toEqual({ text: 'shows "Order #"', status: 'passed' });
    expect(fake.requests).toHaveLength(1);
    expect(await page.locator('#result').innerText()).toBe('Order #1001 placed');
    expect(phases).toContain('flow:place-order:0');
    expect(phases).toContain('flow:place-order:2');
    expect(phases.at(-1)).toBe('flow:place-order:3');
    const entries = Object.values((await readCache(dir)).entries);
    expect(entries.map((e) => [e.kind, e.resolvedBy]).sort()).toEqual([['expect', 'rules'], ['step', 'model'], ['step', 'rules'], ['step', 'rules']]);
    await close();
  });

  it('second run replays from the cache with 0 model calls and leaves the cache file untouched', async () => {
    const dir = await makeTempDir('sj-flow-');
    const first = await run(executor(dir, client(fakeModel([{ when: FILL_STEP, reply: FILL_REPLY }]))), placeOrder());
    await first.close();
    const before = await readFile(cacheFile(dir), 'utf8');
    const fake = fakeModel([]);
    const second = await run(executor(dir, client(fake)), placeOrder());
    expect(fake.requests).toHaveLength(0);
    expect(second.result).toMatchObject({ status: 'passed', modelCalls: 0, attempts: 1 });
    expect(second.result.steps.map((s) => s.resolvedBy)).toEqual(['cache', 'cache', 'cache']);
    expect(await second.page.locator('#result').innerText()).toBe('Order #1001 placed');
    expect(await readFile(cacheFile(dir), 'utf8')).toBe(before);
    await second.close();
  });

  it('a renamed button heals in exactly one model call, marks the step healed and records healedFrom', async () => {
    const dir = await makeTempDir('sj-flow-');
    await (await run(executor(dir, client(fakeModel([{ when: FILL_STEP, reply: FILL_REPLY }]))), placeOrder())).close();
    const fake = fakeModel([{ when: 'Click Place order', reply: { actions: [{ kind: 'click', target: { role: 'button', name: 'Submit order' } }] } }]);
    const healed = await run(executor(dir, client(fake)), placeOrder('flow-renamed.html'));
    expect(fake.requests).toHaveLength(1);
    expect(healed.result).toMatchObject({ status: 'healed', modelCalls: 1 });
    expect(healed.result.steps.map((s) => [s.status, s.resolvedBy])).toEqual([['passed', 'cache'], ['passed', 'cache'], ['healed', 'model']]);
    expect(await healed.page.locator('#result').innerText()).toBe('Order #1001 placed');
    const entries = Object.values((await readCache(dir)).entries).filter((e) => e.kind === 'step');
    const withHealed = entries.filter((e) => e.healedFrom !== undefined);
    expect(withHealed).toHaveLength(1);
    expect(withHealed[0]).toMatchObject({ resolvedBy: 'model', healedFrom: [{ kind: 'click', target: { role: 'button', name: 'Place order' } }] });
    await healed.close();
    const again = await run(executor(dir, client(fakeModel([]))), placeOrder('flow-renamed.html'));
    expect(again.result).toMatchObject({ status: 'passed', modelCalls: 0 });
    await again.close();
  });

  it('a failing cached assertion fails the flow, records the proposal and leaves the cache unchanged', async () => {
    const dir = await makeTempDir('sj-flow-');
    await (await run(executor(dir, client(fakeModel([{ when: FILL_STEP, reply: FILL_REPLY }]))), placeOrder())).close();
    const before = await readFile(cacheFile(dir), 'utf8');
    const proposal = [{ kind: 'visible', target: { text: 'Order failed' } }];
    const fake = fakeModel([{ when: 'shows "Order #"', reply: { assertions: proposal } }]);
    const broken = await run(executor(dir, client(fake)), placeOrder('flow-broken.html'));
    expect(broken.result.status).toBe('failed');
    expect(broken.result.expect).toMatchObject({ status: 'failed', proposed: proposal });
    expect(broken.result.error).toContain('expectation');
    expect(fake.requests).toHaveLength(1);
    expect(await readFile(cacheFile(dir), 'utf8')).toBe(before);
    await broken.close();
  });

  it('budget 0 gives skipped-budget for every step and the expectation, with no provider call', async () => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([{ when: FILL_STEP, reply: FILL_REPLY }]);
    const { result, close } = await run(executor(dir, client(fake, 0)), placeOrder());
    expect(fake.requests).toHaveLength(0);
    expect(result.status).toBe('skipped-budget');
    expect(result.steps.map((s) => s.status)).toEqual(['skipped-budget', 'skipped-budget', 'skipped-budget']);
    expect(result.expect?.status).toBe('skipped-budget');
    expect(result.modelCalls).toBe(0);
    await close();
  });

  it('no client on a cache miss gives skipped-no-model for the step and the rest, and writes nothing', async () => {
    const dir = await makeTempDir('sj-flow-');
    const { result, close } = await run(executor(dir, null), placeOrder());
    expect(result.status).toBe('skipped-no-model');
    expect(result.steps.map((s) => s.status)).toEqual(['skipped-no-model', 'skipped-no-model', 'skipped-no-model']);
    expect(result.expect?.status).toBe('skipped-no-model');
    await expect(readFile(cacheFile(dir), 'utf8')).rejects.toThrow();
    await close();
  });

  it('a step that fails once and passes on the retry reports attempts 2', async () => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([{ when: 'Click Go', reply: { actions: [{ kind: 'click', target: { role: 'button', name: 'Go' } }] } }]);
    const flaky = spec('flow-flaky.html', `  - id: go\n    steps:\n      - Click Go\n    expect: 'shows "went"'\n`);
    const { result, page, close } = await run(executor(dir, client(fake)), flaky);
    expect(result).toMatchObject({ status: 'passed', attempts: 2, modelCalls: 1 });
    expect(result.steps.map((s) => [s.status, s.resolvedBy])).toEqual([['passed', 'rules']]);
    expect(await page.locator('#out').innerText()).toBe('went');
    await close();
  });

  it('a retry pass is marked flaky; a first-try pass is not', async () => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([{ when: 'Click Go', reply: { actions: [{ kind: 'click', target: { role: 'button', name: 'Go' } }] } }]);
    const flaky = spec('flow-flaky.html', `  - id: go\n    steps:\n      - Click Go\n    expect: 'shows "went"'\n`);
    const retried = await run(executor(dir, client(fake)), flaky);
    expect(retried.result).toMatchObject({ status: 'passed', attempts: 2, flaky: true });
    await retried.close();
    const first = await run(executor(await makeTempDir('sj-flow-'), client(fakeModel([{ when: FILL_STEP, reply: FILL_REPLY }]))), placeOrder());
    expect(first.result).toMatchObject({ status: 'passed', attempts: 1 });
    expect(first.result.flaky).toBeUndefined();
    await first.close();
  });

  it('a disabled button with no model fails the flow with the rule error instead of skipping it', async () => {
    const dir = await makeTempDir('sj-flow-');
    const pay = spec('flow-disabled.html', '  - id: pay\n    steps:\n      - Click Pay now\n');
    const { result, close } = await run(executor(dir, null), pay);
    expect(result.status).toBe('failed');
    expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', resolvedBy: 'rules' })]);
    expect(result.steps[0]!.error).toMatch(/Timeout/);
    expect(result.error).toContain('step 0');
    expect(result.modelCalls).toBe(0);
    await expect(readFile(cacheFile(dir), 'utf8')).rejects.toThrow();
    await close();
  });

  it('a step that matches no element with no model is still skipped-no-model', async () => {
    const dir = await makeTempDir('sj-flow-');
    const nothing = spec('flow-disabled.html', '  - id: pay\n    steps:\n      - Click Nowhere at all\n');
    const { result, close } = await run(executor(dir, null), nothing);
    expect(result.status).toBe('skipped-no-model');
    await close();
  });

  // The address bar after a click, matched against the expectation text (D33 rules, run through the real executor)
  it.each<[string, string, 'passed' | 'failed', string?]>([
    ['redirects to /', 'Alpha', 'failed', '/orders'],
    ['redirects to /', 'Hotel', 'passed'],
    ['goes to /cart', 'Bravo', 'failed', '/cart-error'],
    ['goes to /cart', 'Echo', 'passed'],
    ['goes to /cart', 'Delta', 'passed'],
    ['URL contains /search?q=sale', 'Charlie', 'passed'],
    ['URL contains /search?q=sale', 'Foxtrot', 'failed', '/search?q=salesman'],
    ['goes to /cart', 'Juliet', 'failed', '/shop/cart'],
    ['URL contains /cart', 'Juliet', 'passed'],
    ['goes to /cart', 'Kilo', 'failed', '/login?next=/cart'],
    ['URL contains /cart', 'Kilo', 'failed', '/login?next=/cart'],
  ])('%s after clicking %s is %s', async (expectText, button, outcome, shown) => {
    const dir = await makeTempDir('sj-flow-');
    const s = spec('flow-nav.html', `  - id: nav\n    steps:\n      - Click ${button}\n    expect: '${expectText}'\n`);
    const { result, close } = await run(executor(dir, null), s);
    expect(result.status).toBe(outcome);
    if (shown !== undefined) expect(result.expect?.error).toContain(shown);
    await close();
  });

  // A base URL with a path prefix: spec urls and URL expectations are both relative to it
  it.each<[string, string, 'passed' | 'failed', string?]>([
    ['goes to /cart', 'Go to cart', 'passed'],
    ['URL contains /cart', 'Go to cart', 'passed'],
    ['redirects to /', 'Go home', 'passed'],
    ['goes to /cart', 'Go home', 'failed', '/app/'],
    ['redirects to /', 'Go to root', 'failed', 'the URL / does not match'],
  ])('with a base URL under /app/, %s after clicking %s is %s', async (expectText, button, outcome, shown) => {
    const page = (html: string) => respond.html(`<!doctype html><html lang="en"><title>p</title><body><main>${html}</main></body></html>`);
    const prefixed = await startServer({
      routes: {
        '/app/start': page(
          `<button onclick="location.href='/app/cart'">Go to cart</button><button onclick="location.href='/app/'">Go home</button><button onclick="location.href='/'">Go to root</button>`,
        ),
        '/app/cart': page('<h1>Cart</h1>'),
        '/app/': page('<h1>Home</h1>'),
        '/': page('<h1>Root</h1>'),
      },
    });
    try {
      const dir = await makeTempDir('sj-flow-');
      const s = spec('start', `  - id: nav\n    steps:\n      - Click ${button}\n    expect: '${expectText}'\n`);
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await blockNonLoopback(context);
      const p = await context.newPage();
      await p.goto(`${prefixed.url}/app/start`);
      const result = await executor(dir, null).run(p, { spec: s, flow: s.frontmatter.flows[0]!, baseURL: `${prefixed.url}/app/`, setPhase: () => {}, runDir: '/unused' });
      expect(result.status).toBe(outcome);
      if (shown !== undefined) expect(result.expect?.error).toContain(shown);
      await context.close();
    } finally {
      await prefixed.close();
    }
  });

  it('a step that fails on every attempt fails the flow with attempts 2 and the step in the error', async () => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([{ when: 'Click Nowhere', reply: { actions: [{ kind: 'click', target: { role: 'button', name: 'Nowhere' } }] } }]);
    const dead = spec('flow.html', '  - id: dead\n    steps:\n      - Click Nowhere\n');
    const { result, close } = await run(executor(dir, client(fake)), dead);
    expect(result).toMatchObject({ status: 'failed', attempts: 2, modelCalls: 2 });
    expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', resolvedBy: 'model' })]);
    expect(result.error).toContain('step 0');
    await close();
  });

  it('a goto that ends on another origin fails the step', async () => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([{ when: 'Leave the shop', reply: { actions: [{ kind: 'goto', path: '/out' }] } }]);
    const leave = spec('flow.html', '  - id: leave\n    steps:\n      - Leave the shop\n');
    const hitsBefore = other.requests.length;
    const { result, close } = await run(executor(dir, client(fake)), leave);
    expect(result.status).toBe('failed');
    expect(result.steps[0]).toMatchObject({ status: 'failed' });
    expect(result.steps[0]!.error).toBe(`navigated off-origin to ${other.url}`);
    // leaving the app is deterministic: the flow is not rerun, so the other origin is requested once (the redirect hop cannot be blocked)
    expect(result.attempts).toBe(1);
    expect(other.requests.length - hitsBefore).toBe(1);
    await close();
  });

  it('a cached step whose first action starts a redirect off the app fails without a snapshot reaching the model', async () => {
    const dir = await makeTempDir('sj-flow-');
    const pay = (page: string) => spec(page, '  - id: pay\n    steps:\n      - Pay with the card\n');
    const reply = { actions: [{ kind: 'click', target: { role: 'button', name: 'Start' } }, { kind: 'fill', target: { label: 'Card' }, value: '4111' }] };
    const first = await run(executor(dir, client(fakeModel([{ when: 'Pay with the card', reply }]))), pay('pay-ok'));
    expect(first.result.status).toBe('passed');
    await first.close();
    const fake = fakeModel([]);
    const hitsBefore = other.requests.length;
    const { result, close } = await run(patientExecutor(dir, client(fake)), pay('pay-late'));
    expect(fake.requests).toHaveLength(0);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
    expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', resolvedBy: 'cache', error: `navigated off-origin to ${other.url}` })]);
    expect(other.requests.length - hitsBefore).toBe(1);
    await close();
  });

  // 2000 ms of settling keeps a margin over 1 s: the 150 ms redirect of /pay-late always lands inside it
  const SLOW_SETTLE = { ...QUICK, settleMs: 2000 };
  const slowSettleExecutor = (cacheDir: string, c: ModelClient | null) =>
    createFlowExecutor({ cacheDir, client: c, model: 'claude-haiku-4-5', log: silentLogger, timeouts: SLOW_SETTLE });

  it('a flow without an expectation whose last step is followed by a redirect off the app fails', async () => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([]);
    const hitsBefore = other.requests.length;
    const { result, close } = await run(slowSettleExecutor(dir, client(fake)), spec('pay-late', '  - id: last\n    steps:\n      - Click Start\n'));
    expect(result.status).toBe('failed');
    expect(result.attempts).toBe(1);
    expect(result.error).toContain(`navigated off-origin to ${other.url}`);
    expect(result.modelCalls).toBe(0);
    expect(fake.requests).toHaveLength(0);
    expect(result.expect).toBeUndefined();
    // the redirect hop is the only request the other origin saw: the flow was not rerun
    expect(other.requests.length - hitsBefore).toBe(1);
    await close();
  });

  it('a flow without an expectation whose last step stays on the app still passes', async () => {
    const dir = await makeTempDir('sj-flow-');
    const { result, page, close } = await run(slowSettleExecutor(dir, client(fakeModel([]))), spec('flow.html', '  - id: stay\n    steps:\n      - Click Place order\n'));
    expect(result).toMatchObject({ status: 'passed', attempts: 1, modelCalls: 0 });
    expect(result.error).toBeUndefined();
    expect(page.url()).toBe(`${server.url}/flow.html`);
    await close();
  });

  // without a model client only the check before the step can refuse it: with one, the check before the snapshot would too
  it.each([['a model client', true], ['no model client', false]])('a page that drifted off the app between two steps fails the second step and sends nothing to the model (%s)', async (_how, withClient) => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([]);
    const hitsBefore = other.requests.length;
    const { result, close } = await run(slowSettleExecutor(dir, withClient ? client(fake) : null), spec('pay-late', '  - id: between\n    steps:\n      - Click Start\n      - Click Start\n'));
    expect(fake.requests).toHaveLength(0);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0]).toMatchObject({ index: 0, status: 'passed', resolvedBy: 'rules' });
    // no resolvedBy: the step was refused before anything tried to resolve it
    expect(result.steps[1]).toEqual({ index: 1, text: 'Click Start', status: 'failed', error: `navigated off-origin to ${other.url}` });
    expect(result.error).toContain(`navigated off-origin to ${other.url}`);
    expect(other.requests.length - hitsBefore).toBe(1);
    await close();
  });

  it('a cached step whose own action navigates off the app fails and the other origin is never requested', async () => {
    const dir = await makeTempDir('sj-flow-');
    const pay = (page: string) => spec(page, '  - id: pay\n    steps:\n      - Pay with the card\n');
    const reply = { actions: [{ kind: 'click', target: { role: 'button', name: 'Start' } }] };
    const first = await run(executor(dir, client(fakeModel([{ when: 'Pay with the card', reply }]))), pay('pay-ok'));
    expect(first.result.steps[0]).toMatchObject({ status: 'passed', resolvedBy: 'model' });
    await first.close();
    const fake = fakeModel([]);
    const hitsBefore = other.requests.length;
    const { result, close } = await run(executor(dir, client(fake)), pay('pay-leave'));
    expect(fake.requests).toHaveLength(0);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
    expect(result.steps).toEqual([{ index: 0, text: 'Pay with the card', status: 'failed', resolvedBy: 'cache', error: `navigated off-origin to ${other.url}` }]);
    // a direct navigation is aborted before any request
    expect(other.requests.length).toBe(hitsBefore);
    await close();
  });

  it('a page that drifted off the app before the expectation fails the expectation without a model call', async () => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([]);
    const hitsBefore = other.requests.length;
    const { result, close } = await run(slowSettleExecutor(dir, client(fake)), spec('pay-late', '  - id: before-expect\n    steps:\n      - Click Start\n    expect: \'shows "Start"\'\n'));
    expect(fake.requests).toHaveLength(0);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
    expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'passed' })]);
    expect(result.expect).toEqual({ text: 'shows "Start"', status: 'failed', error: `navigated off-origin to ${other.url}` });
    expect(other.requests.length - hitsBefore).toBe(1);
    await close();
  });

  it('a cached expectation that fails because the page was sent off the app is not shown to the model', async () => {
    const dir = await makeTempDir('sj-flow-');
    const late = (page: string) => spec(page, `  - id: late\n    steps:\n      - Click Go\n    expect: 'shows "Welcome"'\n`);
    const first = await run(executor(dir, null), late('late-ok'));
    expect(first.result).toMatchObject({ status: 'passed', expect: { status: 'passed' } });
    await first.close();
    const fake = fakeModel([{ when: 'shows "Welcome"', reply: { assertions: [{ kind: 'visible', target: { text: 'Welcome' } }] } }]);
    const hitsBefore = other.requests.length;
    const { result, close } = await run(patientExecutor(dir, client(fake)), late('late-redirect'));
    expect(fake.requests).toHaveLength(0);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
    expect(result.expect).toEqual({ text: 'shows "Welcome"', status: 'failed', error: `navigated off-origin to ${other.url}` });
    expect(other.requests.length - hitsBefore).toBe(1);
    await close();
  });

  it.each([
    ['a link click', 'leave', 'Click Leave the shop'],
    ['a script that sets location', 'leave-by-script', 'Click Sign in elsewhere'],
  ])('%s that navigates off-origin fails the step and sends nothing to the model', async (_how, page, stepText) => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([{ when: 'Click', reply: { actions: [{ kind: 'click', target: { role: 'button', name: 'unused' } }] } }]);
    const hitsBefore = other.requests.length;
    const leave = spec(page, `  - id: leave\n    steps:\n      - ${stepText}\n    expect: 'shows "other"'\n`);
    const { result, close } = await run(executor(dir, client(fake)), leave);
    expect(fake.requests).toHaveLength(0);
    expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
    expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', resolvedBy: 'rules', error: `navigated off-origin to ${other.url}` })]);
    expect(result.expect).toBeUndefined();
    expect(other.requests.length).toBe(hitsBefore);
    await close();
  });

  it('a click that stays on the app origin is not mistaken for leaving it', async () => {
    const dir = await makeTempDir('sj-flow-');
    const fake = fakeModel([{ when: FILL_STEP, reply: FILL_REPLY }]);
    const { result, close } = await run(executor(dir, client(fake)), placeOrder());
    expect(result.status).toBe('passed');
    expect(result.steps.map((s) => s.error)).toEqual([undefined, undefined, undefined]);
    await close();
  });

  it('cached actions that no longer work and no model to heal them fail the step', async () => {
    const dir = await makeTempDir('sj-flow-');
    await (await run(executor(dir, client(fakeModel([{ when: FILL_STEP, reply: FILL_REPLY }]))), placeOrder())).close();
    const { result, close } = await run(executor(dir, null), placeOrder('flow-renamed.html'));
    expect(result.status).toBe('failed');
    expect(result.steps.at(-1)).toMatchObject({ index: 2, status: 'failed' });
    expect(result.steps.at(-1)!.error).toContain('no longer work');
    await close();
  });

  it('a changed target element is a warning, not a failure', async () => {
    const dir = await makeTempDir('sj-flow-');
    await (await run(executor(dir, client(fakeModel([{ when: FILL_STEP, reply: FILL_REPLY }]))), placeOrder())).close();
    const ex = executor(dir, client(fakeModel([])));
    const { result, close } = await run(ex, placeOrder('flow-id-changed.html'));
    expect(result.status).toBe('passed');
    expect(ex.warnings()).toEqual([expect.stringContaining('target element differs')]);
    await close();
  });

  it('an expectation the rules cannot parse goes to the model once, is cached, and the next run makes no call', async () => {
    const dir = await makeTempDir('sj-flow-');
    const text = 'Order confirmation appears on the page';
    const flow = `  - id: place-order\n    steps:\n      - ${FILL_STEP}\n      - Select Standard shipping\n      - Click Place order\n    expect: ${text}\n`;
    const answers = [
      { when: FILL_STEP, reply: FILL_REPLY },
      { when: text, reply: { assertions: [{ kind: 'text', target: { css: '#result' }, contains: 'Order #' }] } },
    ];
    const fake = fakeModel(answers);
    const first = await run(executor(dir, client(fake)), spec('flow.html', flow));
    expect(first.result).toMatchObject({ status: 'passed', modelCalls: 2 });
    expect(fake.requests).toHaveLength(2);
    await first.close();
    const cached = Object.values((await readCache(dir)).entries).find((e) => e.kind === 'expect');
    expect(cached).toMatchObject({ resolvedBy: 'model', assertions: [{ kind: 'text', contains: 'Order #' }] });
    const fake2 = fakeModel([]);
    const second = await run(executor(dir, client(fake2)), spec('flow.html', flow));
    expect(second.result).toMatchObject({ status: 'passed', modelCalls: 0 });
    expect(fake2.requests).toHaveLength(0);
    await second.close();
  });

  it('asks the model for 4000 output tokens on both a step and an expectation (the resolver model thinks by default)', async () => {
    const dir = await makeTempDir('sj-flow-');
    const text = 'Order confirmation appears on the page';
    const flow = `  - id: place-order\n    steps:\n      - ${FILL_STEP}\n      - Select Standard shipping\n      - Click Place order\n    expect: ${text}\n`;
    const fake = fakeModel([
      { when: FILL_STEP, reply: FILL_REPLY },
      { when: text, reply: { assertions: [{ kind: 'text', target: { css: '#result' }, contains: 'Order #' }] } },
    ]);
    const { result, close } = await run(executor(dir, client(fake)), spec('flow.html', flow));
    expect(result).toMatchObject({ status: 'passed', modelCalls: 2 }); // positive control: both resolver calls ran
    expect(fake.requests.map((r) => r.maxTokens)).toEqual([4000, 4000]);
    await close();
  });

  it('an unreadable cache file is a CacheError, not a flow result', async () => {
    const dir = await makeTempDir('sj-flow-');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(cacheFile(dir), '{not json');
    await expect(run(executor(dir, null), placeOrder())).rejects.toMatchObject({ name: 'CacheError' });
  });

  it('a model answer that is invalid JSON twice fails the step with the reason', async () => {
    const dir = await makeTempDir('sj-flow-');
    const bad = { provider: { complete: async () => ({ text: 'not json', usage: { inputTokens: 10, outputTokens: 5 } }) }, requests: [] };
    const { result, close } = await run(executor(dir, client(bad)), placeOrder());
    expect(result.status).toBe('failed');
    expect(result.steps[0]!.error).toContain('invalid');
    await close();
  });

  describe('a click that the signed-in safety guard stops (D304)', () => {
    // the click waits for a navigation that the guard's empty answer never commits, until actionMs: long enough to tell
    const LONG_ACTION_MS = 10_000;
    /** how long the late page waits for its answer before it navigates */
    const LATE_MS = 1200;
    const SIGN_OUT_STEP = 'Click Sign out';
    const SESSION = [{ name: 'sj_session', value: 'abc', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' as const }];
    const HEAL_REPLY = { actions: [{ kind: 'click', target: { role: 'link', name: 'Sign out' } }] };
    let site: TestServer;
    const hits = () => site.requests.filter((q) => q.url === '/users/sign_out').length;

    beforeAll(async () => {
      site = await startServer({
        routes: {
          '/shop': respond.html('<!doctype html><html lang="en"><title>shop</title><body><main><h1>Shop</h1><a href="/users/sign_out">Sign out</a></main></body></html>'),
          '/users/sign_out': respond.html('<!doctype html><html lang="en"><title>login</title><body><main><h1>Login</h1></main></body></html>'),
          // a button and a form post: the step is not a link
          '/shop-button': respond.html('<!doctype html><html lang="en"><title>shop</title><body><main><h1>Shop</h1><button onclick="location.href = \'/users/sign_out\'">Sign out</button></main></body></html>'),
          '/shop-form': respond.html('<!doctype html><html lang="en"><title>shop</title><body><main><h1>Shop</h1><form method="post" action="/users/sign_out"><button>Sign out</button></form></main></body></html>'),
          // the navigation starts after the click has returned: the handler waits for an answer first (1.2 s), then navigates
          '/shop-late': respond.html(
            '<!doctype html><html lang="en"><title>shop</title><body><main><h1>Shop</h1><button onclick="fetch(\'/api/late\').then(() => { location.href = \'/users/sign_out\'; })">Sign out</button></main></body></html>',
          ),
          '/api/late': respond.delay(LATE_MS, respond.json(200, { ok: true })),
          // F5: the click opens a tab after an await; the Confirm form (a POST that is not the user's to give) appears 2.6 s after load,
          // well after the stop has landed (about 1.3 s after load), and never before it
          '/shop-confirm': respond.html(
            '<!doctype html><html lang="en"><title>shop</title><body><main><h1>Shop</h1><button onclick="fetch(\'/api/late\').then(() => { window.open(\'/users/sign_out\'); })">Leave</button>' +
              '<form id="f" method="post" action="/api/confirm" hidden><button>Confirm</button></form></main>' +
              '<script>setTimeout(() => { document.getElementById(\'f\').hidden = false; }, 2600);</script></body></html>',
          ),
          // F5: the tab is opened while the page loads (the image holds the load event back 1.5 s), and Confirm is there from the start
          '/shop-startup': respond.html(
            '<!doctype html><html lang="en"><title>shop</title><body><main><h1>Shop</h1><form method="post" action="/api/confirm"><button>Confirm</button></form></main>' +
              '<script>window.open(\'/users/sign_out\');</script><img alt="" src="/api/slow-img"></body></html>',
          ),
          '/api/slow-img': respond.delay(1500, respond.text(200, 'x', 'image/png')),
          '/api/confirm': respond.html('<!doctype html><html lang="en"><title>confirmed</title><body><main><h1>Confirmed</h1></main></body></html>'),
          // F6: the stop lands while the expectation polls for a text that shows 3 s after load
          '/shop-expect': respond.html(
            '<!doctype html><html lang="en"><title>shop</title><body><main><h1>Shop</h1><button onclick="fetch(\'/api/late\').then(() => { location.href = \'/users/sign_out\'; })">Sign out</button><h2 id="done" hidden>Done</h2></main>' +
              '<script>setTimeout(() => { document.getElementById(\'done\').hidden = false; }, 3000);</script></body></html>',
          ),
          // the navigation happens in a tab of its own, which no action watches
          '/shop-blank': respond.html('<!doctype html><html lang="en"><title>shop</title><body><main><h1>Shop</h1><a href="/users/sign_out" target="_blank">Sign out</a></main></body></html>'),
        },
      });
    });
    afterAll(async () => {
      await site.close();
    });

    const signOutSpec = (url = '/shop', steps = [SIGN_OUT_STEP]): Spec =>
      parseSpec(`---\nroute: /shop\nurl: ${url}\npurpose: p\nflows:\n  - id: leave\n    steps: [${steps.join(', ')}]\nstatus: approved\n---\n`, '/r/specs/shop.md', '/r').spec;
    const slowExecutor = (cacheDir: string, c: ModelClient | null) =>
      createFlowExecutor({ cacheDir, client: c, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, actionMs: LONG_ACTION_MS } });
    // a short settle and a locator wait that outlasts the late page: its navigation lands while the next step looks for its element
    const patientSlowExecutor = (cacheDir: string, c: ModelClient | null) =>
      createFlowExecutor({ cacheDir, client: c, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, idleMs: 100, resolveMs: 2500, actionMs: LONG_ACTION_MS } });
    // a settle that outlasts the late page: its navigation lands while the step that started it is settling
    const settlingSlowExecutor = (cacheDir: string, c: ModelClient | null) =>
      createFlowExecutor({ cacheDir, client: c, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, settleMs: LATE_MS * 2, actionMs: LONG_ACTION_MS } });

    async function runSigned(ex: ReturnType<typeof executor>, signedIn: boolean, s: Spec = signOutSpec(), skipped = createSkippedPaths()) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await blockNonLoopback(context);
      if (signedIn) {
        await context.addCookies(SESSION);
        await guardDestructiveRequests(context, new URL(site.url).origin, skipped);
      }
      const page = await context.newPage();
      await page.goto(`${site.url}${s.frontmatter.url}`);
      const result = await ex.run(page, { spec: s, flow: s.frontmatter.flows[0]!, baseURL: site.url, setPhase: () => undefined, runDir: '/unused' });
      return { result, page, close: () => context.close() };
    }
    /** The step keys that the flow left in its cache file: none when it wrote no file. */
    const cachedSteps = (dir: string) =>
      readFile(join(dir, 'shop.json'), 'utf8').then(
        (text) => Object.keys((JSON.parse(text) as { entries: Record<string, unknown> }).entries),
        () => [] as string[],
      );

    it('fails the step at once, names the path, and neither retries nor asks the model', async () => {
      const dir = await makeTempDir('sj-flow-');
      const fake = fakeModel([{ when: SIGN_OUT_STEP, reply: HEAL_REPLY }]);
      site.requests.length = 0;
      const { result, page, close } = await runSigned(slowExecutor(dir, client(fake)), true);
      expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
      expect(fake.requests).toHaveLength(0);
      expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', resolvedBy: 'rules' })]);
      expect(result.error).toContain('step 0 ("Click Sign out") failed: signed-in safety did not send a request to /users/sign_out');
      expect(hits()).toBe(0);
      expect(site.requests.map((q) => q.url)).toContain('/shop'); // positive control: the pass ran
      expect(result.durationMs).toBeLessThan(LONG_ACTION_MS / 2);
      // the abandoned click leaves the page usable for what flow-pass does next
      expect(await page.evaluate(() => document.title)).toBe('shop');
      await page.goto(`${site.url}/shop`);
      expect(await page.locator('h1').innerText()).toBe('Shop');
      await close();
    });

    it('fails a cached click the same way and does not fall back to the rules', async () => {
      const dir = await makeTempDir('sj-flow-');
      const first = await runSigned(slowExecutor(dir, null), false); // anonymous: the click goes through and is cached
      expect(first.result.status).toBe('passed');
      await first.close();
      const fake = fakeModel([{ when: SIGN_OUT_STEP, reply: HEAL_REPLY }]);
      site.requests.length = 0;
      const { result, close } = await runSigned(slowExecutor(dir, client(fake)), true);
      expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
      expect(fake.requests).toHaveLength(0);
      expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', resolvedBy: 'cache' })]);
      expect(result.error).toContain('signed-in safety did not send a request to /users/sign_out');
      expect(hits()).toBe(0);
      expect(result.durationMs).toBeLessThan(LONG_ACTION_MS / 2);
      await close();
    });

    it.each([
      ['a button that navigates', '/shop-button'],
      ['a button that posts a form', '/shop-form'],
    ])('fails %s the same way: at once, with no model call and no retry', async (_what, url) => {
      const dir = await makeTempDir('sj-flow-');
      const fake = fakeModel([{ when: SIGN_OUT_STEP, reply: HEAL_REPLY }]);
      site.requests.length = 0;
      const { result, close } = await runSigned(slowExecutor(dir, client(fake)), true, signOutSpec(url));
      expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
      expect(fake.requests).toHaveLength(0);
      expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', resolvedBy: 'rules' })]);
      expect(result.error).toContain('step 0 ("Click Sign out") failed: signed-in safety did not send a request to /users/sign_out');
      expect(hits()).toBe(0);
      expect(site.requests.map((q) => q.url)).toContain(url); // positive control: the pass ran
      expect(result.durationMs).toBeLessThan(LONG_ACTION_MS / 2);
      await close();
    });

    it('fails a step that the model resolved the same way: one model call, no retry, no cache entry for the click', async () => {
      const dir = await makeTempDir('sj-flow-');
      const STEP = 'Leave the application';
      const fake = fakeModel([{ when: STEP, reply: HEAL_REPLY }]);
      site.requests.length = 0;
      const { result, close } = await runSigned(slowExecutor(dir, client(fake)), true, signOutSpec('/shop', [STEP]));
      expect(fake.requests).toHaveLength(1); // positive control: the rules could not resolve it, so the model did
      expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 1 });
      expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', resolvedBy: 'model' })]);
      expect(result.error).toContain(`step 0 ("${STEP}") failed: signed-in safety did not send a request to /users/sign_out`);
      expect(hits()).toBe(0);
      expect(await cachedSteps(dir)).toEqual([]);
      expect(result.durationMs).toBeLessThan(LONG_ACTION_MS / 2);
      await close();
    });

    // B6: the click returns, and the navigation starts later. The step passes, the guard stops it during the next step, and
    // the flow must not go on to a paid model call or a second attempt.
    describe('a navigation that starts after the click has returned', () => {
      const NEXT_STEP = 'Click Sign in again';
      const NEXT_REPLY = { actions: [{ kind: 'click', target: { role: 'button', name: 'Sign in again' } }] };

      it('after an await in the page: the next step is not sent to the model, the flow is not retried, and the error names the path', async () => {
        const dir = await makeTempDir('sj-flow-');
        const fake = fakeModel([{ when: NEXT_STEP, reply: NEXT_REPLY }]);
        site.requests.length = 0;
        const { result, close } = await runSigned(patientSlowExecutor(dir, client(fake)), true, signOutSpec('/shop-late', [SIGN_OUT_STEP, NEXT_STEP]));
        expect(fake.requests).toHaveLength(0);
        expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
        // the stop lands while step 1 looks for its element, so step 1 fails before it reaches the model
        expect(result.steps.map((s) => [s.index, s.status])).toEqual([[0, 'passed'], [1, 'failed']]);
        expect(result.error).toContain(`step 1 ("${NEXT_STEP}") failed: signed-in safety did not send a request to /users/sign_out`);
        expect(hits()).toBe(0);
        expect(site.requests.map((q) => q.url)).toContain('/api/late'); // positive control: the page's handler ran and asked for its answer
        await close();
      });

      it('during the settle of the step that started it: that step fails, and the next one is not tried', async () => {
        const dir = await makeTempDir('sj-flow-');
        const fake = fakeModel([{ when: NEXT_STEP, reply: NEXT_REPLY }]);
        site.requests.length = 0;
        const { result, close } = await runSigned(settlingSlowExecutor(dir, client(fake)), true, signOutSpec('/shop-late', [SIGN_OUT_STEP, NEXT_STEP]));
        expect(fake.requests).toHaveLength(0);
        expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
        expect(result.steps.map((s) => [s.index, s.status])).toEqual([[0, 'failed']]);
        expect(result.error).toContain(`step 0 ("${SIGN_OUT_STEP}") failed: signed-in safety did not send a request to /users/sign_out`);
        expect(hits()).toBe(0);
        expect(site.requests.map((q) => q.url)).toContain('/api/late'); // positive control: the page's handler ran
        await close();
      });

      it('lets the same page navigate when the pass is not signed in (control: it does navigate after the click)', async () => {
        const dir = await makeTempDir('sj-flow-');
        site.requests.length = 0;
        const { result, close } = await runSigned(patientSlowExecutor(dir, null), false, signOutSpec('/shop-late', [SIGN_OUT_STEP, NEXT_STEP]));
        expect(result.steps.map((s) => [s.index, s.status])).toEqual([[0, 'passed'], [1, 'skipped-no-model']]);
        expect(hits()).toBe(1);
        await close();
      });

      it('in a tab the click opened: the same, though no action watches that tab', async () => {
        const dir = await makeTempDir('sj-flow-');
        const fake = fakeModel([{ when: NEXT_STEP, reply: NEXT_REPLY }]);
        site.requests.length = 0;
        const { result, close } = await runSigned(patientSlowExecutor(dir, client(fake)), true, signOutSpec('/shop-blank', [SIGN_OUT_STEP, NEXT_STEP]));
        expect(fake.requests).toHaveLength(0);
        expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
        expect(result.error).toMatch(/^step [01] \(".+"\) failed: signed-in safety did not send a request to \/users\/sign_out/);
        expect(hits()).toBe(0);
        await close();
      });

      it('lets the same link open its tab when the pass is not signed in (control: the tab does request the path)', async () => {
        const dir = await makeTempDir('sj-flow-');
        site.requests.length = 0;
        const { result, close } = await runSigned(patientSlowExecutor(dir, null), false, signOutSpec('/shop-blank', [SIGN_OUT_STEP, NEXT_STEP]));
        expect(result.steps.map((s) => s.status)).toEqual(['passed', 'skipped-no-model']);
        expect(hits()).toBe(1);
        await close();
      });
    });

    // F5, F6, F7 (D352): a stop on record ends the flow before the next step acts, however the step would have been resolved,
    // and what the stop failed is not remembered
    describe('a stop that is on record when a step is about to act (F5, F6, F7)', () => {
      const LEAVE = 'Click Leave';
      const CONFIRM = 'Click Confirm';
      const CONFIRM_REPLY = { actions: [{ kind: 'click', target: { role: 'button', name: 'Confirm' } }] };
      const confirms = () => site.requests.filter((q) => q.url === '/api/confirm').length;
      // a locator wait that outlasts the page's 2.6 s, so the Confirm form is found after the stop has landed
      const awaitingExecutor = (cacheDir: string, c: ModelClient | null) =>
        createFlowExecutor({ cacheDir, client: c, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, idleMs: 100, resolveMs: 4000, actionMs: LONG_ACTION_MS } });
      const entryKinds = (dir: string) =>
        readFile(join(dir, 'shop.json'), 'utf8').then(
          (text) => Object.values((JSON.parse(text) as { entries: Record<string, { kind: string }> }).entries).map((e) => e.kind),
          () => [] as string[],
        );

      it('F5: the rule action of the next step does not run when the stop landed while its element was being looked for', async () => {
        const dir = await makeTempDir('sj-flow-');
        const fake = fakeModel([{ when: CONFIRM, reply: CONFIRM_REPLY }]);
        site.requests.length = 0;
        const { result, close } = await runSigned(awaitingExecutor(dir, client(fake)), true, signOutSpec('/shop-confirm', [LEAVE, CONFIRM]));
        expect(site.requests.map((q) => q.url)).toContain('/api/late'); // positive control: the handler ran and asked for its answer
        expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
        expect(result.steps.map((s) => [s.index, s.status])).toEqual([[0, 'passed'], [1, 'failed']]);
        expect(result.error).toContain(`step 1 ("${CONFIRM}") failed: signed-in safety did not send a request to /users/sign_out`);
        expect(confirms()).toBe(0);
        expect(fake.requests).toHaveLength(0);
        await close();
      });

      it('the same page lets the tab open and the Confirm form post when the pass is not signed in (control for the row above)', async () => {
        const dir = await makeTempDir('sj-flow-');
        site.requests.length = 0;
        const { result, close } = await runSigned(awaitingExecutor(dir, null), false, signOutSpec('/shop-confirm', [LEAVE, CONFIRM]));
        expect(result.steps.map((s) => [s.index, s.status])).toEqual([[0, 'passed'], [1, 'passed']]);
        expect(confirms()).toBe(1);
        expect(hits()).toBe(1);
        expect(await cachedSteps(dir)).toHaveLength(2); // control for the B2 row below: both steps are remembered when nothing stops them
        await close();
      });

      it('B2: a step whose click started the stopped logout is not remembered when the stop lands during the next step', async () => {
        const dir = await makeTempDir('sj-flow-');
        site.requests.length = 0;
        const { result, close } = await runSigned(awaitingExecutor(dir, null), true, signOutSpec('/shop-confirm', [LEAVE, CONFIRM]));
        expect(site.requests.map((q) => q.url)).toContain('/api/late'); // positive control: the handler ran
        expect(result.steps.map((s) => [s.index, s.status])).toEqual([[0, 'passed'], [1, 'failed']]);
        expect(result.error).toContain(`step 1 ("${CONFIRM}") failed: signed-in safety did not send a request to /users/sign_out`);
        expect(await cachedSteps(dir)).toEqual([]);
        await close();
      });

      it('B2: the steps that passed before a step that nothing could resolve are still remembered when no stop is on record', async () => {
        const dir = await makeTempDir('sj-flow-');
        site.requests.length = 0;
        // step 1 has no rule and there is no model: the flow ends early, with no stop on record
        const { result, close } = await runSigned(executor(dir, null), false, signOutSpec('/shop-confirm', [LEAVE, 'Finish the order']));
        expect(result.steps.map((s) => [s.index, s.status])).toEqual([[0, 'passed'], [1, 'skipped-no-model']]);
        expect(await cachedSteps(dir)).toHaveLength(1);
        await close();
      });

      // B3 (D354): the stop can land while the model is asked, or while a later action of the step looks for its element
      const answersAfterStop = (skipped: ReturnType<typeof createSkippedPaths>, reply: unknown): FakeModel => {
        const requests: CompletionRequest[] = [];
        return {
          requests,
          provider: {
            async complete(req): Promise<CompletionResult> {
              requests.push(structuredClone(req));
              // the reply is read only once the guard has stopped the tab: no sleep of a set length, a bounded poll of the fact
              const end = Date.now() + 8000;
              while (skipped.list()?.includes('/users/sign_out') !== true) {
                if (Date.now() > end) throw new Error('the guard never stopped the sign-out tab');
                await new Promise((resolve) => setTimeout(resolve, 20));
              }
              return { text: JSON.stringify(reply), usage: { inputTokens: 200, outputTokens: 40 } };
            },
          },
        };
      };

      it('B3: a stop that lands while the model is asked fails the step before the model\'s action runs', async () => {
        const STEP = 'Finish the order';
        const dir = await makeTempDir('sj-flow-');
        const skipped = createSkippedPaths();
        const fake = answersAfterStop(skipped, CONFIRM_REPLY);
        site.requests.length = 0;
        const { result, close } = await runSigned(awaitingExecutor(dir, client(fake)), true, signOutSpec('/shop-confirm', [LEAVE, STEP]), skipped);
        expect(fake.requests).toHaveLength(1); // positive control: the model was asked, and its reply came after the stop
        expect(skipped.list()).toEqual(['/users/sign_out']);
        expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 1 });
        expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'passed' }), expect.objectContaining({ index: 1, status: 'failed', resolvedBy: 'model' })]);
        expect(result.error).toContain(`step 1 ("${STEP}") failed: signed-in safety did not send a request to /users/sign_out`);
        expect(confirms()).toBe(0);
        expect(await cachedSteps(dir)).toEqual([]);
        await close();
      });

      it('B3: a stop that lands between the actions of one step keeps the later action from running', async () => {
        const STEP = 'Leave and finish the order';
        const dir = await makeTempDir('sj-flow-');
        const reply = { actions: [{ kind: 'click', target: { role: 'button', name: 'Leave' } }, CONFIRM_REPLY.actions[0]] };
        const fake = fakeModel([{ when: STEP, reply }]);
        site.requests.length = 0;
        const { result, close } = await runSigned(awaitingExecutor(dir, client(fake)), true, signOutSpec('/shop-confirm', [STEP]));
        expect(site.requests.map((q) => q.url)).toContain('/api/late'); // positive control: the first action ran
        expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 1 });
        expect(result.error).toContain(`step 0 ("${STEP}") failed: signed-in safety did not send a request to /users/sign_out`);
        expect(confirms()).toBe(0);
        expect(await cachedSteps(dir)).toEqual([]);
        await close();
      });

      it('B3: the same two actions both run when the pass is not signed in (control: Confirm posts, and the step is remembered)', async () => {
        const STEP = 'Leave and finish the order';
        const dir = await makeTempDir('sj-flow-');
        const reply = { actions: [{ kind: 'click', target: { role: 'button', name: 'Leave' } }, CONFIRM_REPLY.actions[0]] };
        const fake = fakeModel([{ when: STEP, reply }]);
        site.requests.length = 0;
        const { result, close } = await runSigned(awaitingExecutor(dir, client(fake)), false, signOutSpec('/shop-confirm', [STEP]));
        expect(result).toMatchObject({ status: 'passed', attempts: 1, modelCalls: 1 });
        expect(confirms()).toBe(1);
        expect(await cachedSteps(dir)).toHaveLength(1);
        await close();
      });

      it('F5: a stop recorded while the page loads fails the first step before its rule action', async () => {
        const dir = await makeTempDir('sj-flow-');
        site.requests.length = 0;
        const { result, close } = await runSigned(awaitingExecutor(dir, null), true, signOutSpec('/shop-startup', [CONFIRM]));
        expect(site.requests.map((q) => q.url)).toContain('/shop-startup'); // positive control: the page was loaded
        expect(result).toMatchObject({ status: 'failed', attempts: 1 });
        expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed' })]);
        expect(result.error).toContain(`step 0 ("${CONFIRM}") failed: signed-in safety did not send a request to /users/sign_out`);
        expect(confirms()).toBe(0);
        await close();
      });

      it('F5: a cached action of the first step does not run either, and the cache entry of the earlier run is kept', async () => {
        const dir = await makeTempDir('sj-flow-');
        const first = await runSigned(awaitingExecutor(dir, null), false, signOutSpec('/shop-startup', [CONFIRM])); // anonymous: Confirm is clicked and cached
        expect(first.result.status).toBe('passed');
        await first.close();
        expect(await cachedSteps(dir)).toHaveLength(1);
        site.requests.length = 0;
        const { result, close } = await runSigned(awaitingExecutor(dir, null), true, signOutSpec('/shop-startup', [CONFIRM]));
        expect(result).toMatchObject({ status: 'failed', attempts: 1 });
        expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed' })]);
        expect(confirms()).toBe(0);
        expect(await cachedSteps(dir)).toHaveLength(1); // a pre-existing entry is not rewritten or dropped by a stop
        await close();
      });

      it('F6: with no model, a stop that lands while the next step looks for an element fails the flow, it is not skipped-no-model', async () => {
        const dir = await makeTempDir('sj-flow-');
        site.requests.length = 0;
        const { result, close } = await runSigned(patientSlowExecutor(dir, null), true, signOutSpec('/shop-late', [SIGN_OUT_STEP, 'Click Sign in again']));
        expect(site.requests.map((q) => q.url)).toContain('/api/late'); // positive control: the handler ran
        expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
        expect(result.steps.map((s) => [s.index, s.status])).toEqual([[0, 'passed'], [1, 'failed']]);
        expect(result.error).toContain('step 1 ("Click Sign in again") failed: signed-in safety did not send a request to /users/sign_out');
        expect(hits()).toBe(0);
        await close();
      });

      it('F6: a stop that lands while the expectation polls fails the flow, and the expectation is not remembered', async () => {
        const dir = await makeTempDir('sj-flow-');
        const s = parseSpec(
          `---\nroute: /shop\nurl: /shop-expect\npurpose: p\nflows:\n  - id: leave\n    steps: [${SIGN_OUT_STEP}]\n    expect: 'shows "Done"'\nstatus: approved\n---\n`,
          '/r/specs/shop.md',
          '/r',
        ).spec;
        site.requests.length = 0;
        const { result, close } = await runSigned(awaitingExecutor(dir, null), true, s);
        expect(site.requests.map((q) => q.url)).toContain('/api/late'); // positive control: the handler ran
        expect(result).toMatchObject({ status: 'failed', attempts: 1 });
        expect(result.error).toContain('signed-in safety did not send a request to /users/sign_out');
        expect(hits()).toBe(0);
        // B2: the step whose click started the stopped logout is not remembered as a working action either
        expect(await entryKinds(dir)).toEqual([]);
        await close();
      });

      it('F7: the step that the late stop fails is not in the cache file, and the same step passes into it when nothing stops it (control)', async () => {
        const stoppedDir = await makeTempDir('sj-flow-');
        const stopped = await runSigned(settlingSlowExecutor(stoppedDir, null), true, signOutSpec('/shop-late', [SIGN_OUT_STEP]));
        expect(stopped.result).toMatchObject({ status: 'failed' });
        expect(stopped.result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', resolvedBy: 'rules' })]);
        expect(await cachedSteps(stoppedDir)).toEqual([]);
        await stopped.close();
        const freeDir = await makeTempDir('sj-flow-');
        const free = await runSigned(settlingSlowExecutor(freeDir, null), false, signOutSpec('/shop-late', [SIGN_OUT_STEP]));
        expect(free.result.steps).toEqual([expect.objectContaining({ index: 0, status: 'passed', resolvedBy: 'rules' })]);
        expect(await cachedSteps(freeDir)).toHaveLength(1);
        await free.close();
      });
    });

    it('lets the same click through when the pass is not signed in (control)', async () => {
      const dir = await makeTempDir('sj-flow-');
      site.requests.length = 0;
      const { result, close } = await runSigned(slowExecutor(dir, null), false);
      expect(result).toMatchObject({ status: 'passed', attempts: 1, modelCalls: 0 });
      expect(hits()).toBe(1);
      await close();
    });
  });
});
