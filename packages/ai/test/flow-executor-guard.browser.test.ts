import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSkippedPaths, guardDestructiveRequests, silentLogger } from '@smokejumper/core';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { blockNonLoopback, connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { createFlowExecutor, type CompletionRequest, type CompletionResult, type ModelClient } from '../src/index';
import { fakeModel, type FakeModel } from './helpers/fake-model';
import { client, executor, QUICK } from './flow-executor-harness';

describe('flow executor', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await connectBrowser();
  });
  afterAll(async () => {
    await browser.close();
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
      const pixel = respond.text(200, 'x', 'image/png');
      site = await startServer({
        routes: {
          '/shop': respond.html('<!doctype html><html lang="en"><title>shop</title><body><main><h1>Shop</h1><a href="/users/sign_out">Sign out</a></main></body></html>'),
          // the Confirm form is here too: a flow goes on in a tab that its click opened, late as well, and the controls that are
          // not signed in post it from this tab; a signed-in pass never loads this page
          '/users/sign_out': respond.html('<!doctype html><html lang="en"><title>login</title><body><main><h1>Login</h1><form method="post" action="/api/confirm"><button>Confirm</button></form></main></body></html>'),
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
          // F5: the tab is opened while the page loads (the image holds the load event of a signed-in run back 1.5 s), and Confirm
          // is there from the start
          '/shop-startup': respond.html(
            '<!doctype html><html lang="en"><title>shop</title><body><main><h1>Shop</h1><form method="post" action="/api/confirm"><button>Confirm</button></form></main>' +
              '<script>window.open(\'/users/sign_out\');</script><img alt="" src="/api/slow-img"></body></html>',
          ),
          // a run that is not signed in has nothing to wait for, so it gets the image at once
          '/api/slow-img': (req, res) =>
            (/(^|;\s*)sj_session=/.test(req.headers.cookie ?? '') ? respond.delay(1500, pixel) : pixel)(req, res),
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

      it('during the settle of the step that started it: that step fails and is not in the cache file, and the next one is not tried', async () => {
        const dir = await makeTempDir('sj-flow-');
        const fake = fakeModel([{ when: NEXT_STEP, reply: NEXT_REPLY }]);
        site.requests.length = 0;
        const { result, close } = await runSigned(settlingSlowExecutor(dir, client(fake)), true, signOutSpec('/shop-late', [SIGN_OUT_STEP, NEXT_STEP]));
        expect(fake.requests).toHaveLength(0);
        expect(result).toMatchObject({ status: 'failed', attempts: 1, modelCalls: 0 });
        expect(result.steps).toEqual([expect.objectContaining({ index: 0, status: 'failed', resolvedBy: 'rules' })]);
        expect(result.error).toContain(`step 0 ("${SIGN_OUT_STEP}") failed: signed-in safety did not send a request to /users/sign_out`);
        expect(await cachedSteps(dir)).toEqual([]);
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
      // the same with a shorter action limit, for the rows whose stop is in a tab of its own, and their controls: the flow
      // waits `actionMs` for that tab, which never comes. 3 s from the stop (about 1.2 s) ends well past the 2.6 s of the form
      const tabStopExecutor = (cacheDir: string, c: ModelClient | null) =>
        createFlowExecutor({ cacheDir, client: c, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { ...QUICK, idleMs: 100, resolveMs: 4000, actionMs: 3000 } });
      const entryKinds = (dir: string) =>
        readFile(join(dir, 'shop.json'), 'utf8').then(
          (text) => Object.values((JSON.parse(text) as { entries: Record<string, { kind: string }> }).entries).map((e) => e.kind),
          () => [] as string[],
        );

      it('F5: the rule action of the next step does not run when the stop landed while its element was being looked for', async () => {
        const dir = await makeTempDir('sj-flow-');
        const fake = fakeModel([{ when: CONFIRM, reply: CONFIRM_REPLY }]);
        site.requests.length = 0;
        const { result, close } = await runSigned(tabStopExecutor(dir, client(fake)), true, signOutSpec('/shop-confirm', [LEAVE, CONFIRM]));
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
        const { result, close } = await runSigned(tabStopExecutor(dir, null), false, signOutSpec('/shop-confirm', [LEAVE, CONFIRM]));
        expect(result.steps.map((s) => [s.index, s.status])).toEqual([[0, 'passed'], [1, 'passed']]);
        expect(confirms()).toBe(1);
        expect(hits()).toBe(1);
        expect(await cachedSteps(dir)).toHaveLength(2); // control for the B2 row below: both steps are remembered when nothing stops them
        await close();
      });

      // the two controls that click Leave post Confirm from the tab, so this one keeps the first page's own form proven
      it('the Confirm form that shows late on the first page is found and posts (control for the signed-in rows)', async () => {
        const dir = await makeTempDir('sj-flow-');
        site.requests.length = 0;
        const { result, close } = await runSigned(tabStopExecutor(dir, null), false, signOutSpec('/shop-confirm', [CONFIRM]));
        expect(result.steps.map((s) => [s.index, s.status])).toEqual([[0, 'passed']]);
        expect(confirms()).toBe(1);
        expect(hits()).toBe(0);
        await close();
      });

      it('B2: a step whose click started the stopped logout is not remembered when the stop lands during the next step', async () => {
        const dir = await makeTempDir('sj-flow-');
        site.requests.length = 0;
        const { result, close } = await runSigned(tabStopExecutor(dir, null), true, signOutSpec('/shop-confirm', [LEAVE, CONFIRM]));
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
        const { result, close } = await runSigned(tabStopExecutor(dir, client(fake)), true, signOutSpec('/shop-confirm', [LEAVE, STEP]), skipped);
        // the sign-out never reached the server
        const asked = (path: string) => site.requests.filter((q) => q.url === path).length;
        expect({ signOutsSent: hits(), pagesLoaded: asked('/shop-confirm'), tabsAskedFor: asked('/api/late'), modelAsked: fake.requests.length }).toEqual({
          signOutsSent: 0,
          pagesLoaded: 2, // the helper opens it, then the flow does: a third is a second attempt
          tabsAskedFor: 1,
          modelAsked: 1, // positive control: the model was asked, and its reply came after the stop
        });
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
        const { result, close } = await runSigned(tabStopExecutor(dir, client(fake)), true, signOutSpec('/shop-confirm', [STEP]));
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
        const { result, close } = await runSigned(tabStopExecutor(dir, client(fake)), false, signOutSpec('/shop-confirm', [STEP]));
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

      // the control of the "during the settle" row above, where the stop fails this step and nothing of it is cached
      it('F7: the same step passes into the cache file when nothing stops it (control)', async () => {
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
