import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { Browser } from 'playwright';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSpec, type Spec } from '@smokejumper/spec';
import { connectBrowser } from '../../../test/helpers/browser';
import { makeTempDir } from '../../../test/helpers/tmp';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { executeRun, silentLogger, type CheckPlugin, type FlowExecutor, type Judge } from '../src/index';
import { createRun, failedStatusListener, FLOWS, flowResult, spec, startServerErrorAfterFlow, startShopServer } from './flow-pass-harness';

describe('flow pass', () => {
  let browser: Browser;
  let server: TestServer;
  beforeAll(async () => {
    browser = await connectBrowser();
    server = await startShopServer();
  });
  afterAll(async () => {
    await browser.close();
    await server.close();
  });
  const run = createRun(() => ({ browser, server }));

  describe('the judge reload after the flows is classified like the first load (D135)', () => {
    // /shop answers until a flow asks for /signout; then it sends the browser to /login (same origin). The server holds
    // that: what a flow only leaves in the browser is cleared before the page is loaded again (D648)
    const shopServer = () => {
      let signedOut = false;
      return startServer({
        routes: {
          '/signout': (req, res) => {
            signedOut = true;
            respond.json(200, {})(req, res);
          },
          '/shop': (req, res) => {
            if (signedOut) return respond.redirect('/login')(req, res);
            respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main></body></html>')(req, res);
          },
          '/login': respond.html('<!doctype html><html lang="en"><title>l</title><body><main><h1>Login</h1></main></body></html>'),
        },
      });
    };
    const runOn = async (site: TestServer, flows: FlowExecutor, judge: Judge) => {
      const s = spec(FLOWS, 'invariants:\n  - Totals add up\n');
      return executeRun(
        {
          mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir: await makeTempDir('sj-fp-'), deadline: Date.now() + 60_000,
        },
        { checks: [], log: silentLogger, browser, flows, judge },
      );
    };

    it('does not judge the login page a flow that signs out leaves behind, and says so', async () => {
      const site = await shopServer();
      try {
        const judged: string[] = [];
        const judge: Judge = { async judge(page) { judged.push(new URL(page.url()).pathname); return []; } };
        const flows: FlowExecutor = {
          async run(page, input) {
            await page.goto(`${site.url}/shop`); // as a real flow does: a later one is handed a blank tab (D648)
            if (input.flow.id === 'pay') await page.evaluate(() => fetch('/signout').then(() => undefined));
            return flowResult(input.flow.id, 'passed');
          },
        };
        const outcome = await runOn(site, flows, judge);
        expect(judged).toEqual([]);
        expect(outcome.judgments).toEqual([]);
        expect(outcome.warnings).toEqual([
          '/shop@1440 (flows): judge skipped for shop: after the flows the page was sent to /login (redirected-to-login)',
        ]);
        // the flows ran on the right page, so the skip adds no finding
        expect(outcome.findings).toEqual([]);
        expect(outcome.flows.map((f) => [f.flowId, f.status])).toEqual([['buy', 'passed'], ['pay', 'passed']]);
      } finally {
        await site.close();
      }
    });

    // Mcore4 review #1: when the reload throws, the browser still stands where the flows left it (a login or a
    // confirmation page), and judging that page is the F16 failure
    it('does not judge the page the flows left when the reload fails, and records the skip', async () => {
      const left = '<!doctype html><html lang="en"><title>c</title><body><main><h1>Confirmation</h1></main></body></html>';
      let drop = false;
      const site = await startServer({
        routes: {
          '/drop': (req, res) => {
            drop = true;
            respond.json(200, {})(req, res);
          },
          // the connection is dropped once a flow has asked for /drop, so the judge's `page.goto` throws
          '/shop': (req, res) => {
            if (drop) return void req.socket.destroy();
            respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1></main></body></html>')(req, res);
          },
          '/confirmation': respond.html(left),
        },
      });
      try {
        const judged: string[] = [];
        const judge: Judge = { async judge(page) { judged.push(new URL(page.url()).pathname); return []; } };
        const flows: FlowExecutor = {
          async run(page, input) {
            if (input.flow.id === 'pay') {
              await page.goto(`${site.url}/confirmation`);
              await page.evaluate(() => fetch('/drop').then(() => undefined));
            }
            return flowResult(input.flow.id, 'passed');
          },
        };
        const outcome = await runOn(site, flows, judge);
        expect(judged).toEqual([]);
        expect(outcome.judgments).toEqual([]);
        // exactly one judge warning: the skip. The browser stands on a Chromium error document after the failed reload,
        // and the end-of-pass screenshot of it fails in about a quarter of the runs (measured: 11 of 40,
        // "Protocol error (Page.captureScreenshot)"), so that one warning may or may not follow. No other warning may.
        const isScreenshotWarning = (w: string) => w.startsWith('/shop@1440 (flows): screenshot failed: ');
        expect(outcome.warnings.filter((w) => !isScreenshotWarning(w)), JSON.stringify(outcome.warnings)).toEqual([
          expect.stringContaining(`/shop@1440 (flows): judge skipped for shop: could not reload ${site.url}/shop after the flows: page.goto: net::ERR_`),
        ]);
        expect(outcome.warnings.filter(isScreenshotWarning).length).toBeLessThanOrEqual(1);
        expect(outcome.findings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('judges the reloaded spec page once when the flows do not sign out (positive control)', async () => {
      const site = await shopServer();
      try {
        const judged: string[] = [];
        const judge: Judge = { async judge(page) { judged.push(new URL(page.url()).pathname); return []; } };
        const flows: FlowExecutor = { async run(_p, input) { return flowResult(input.flow.id, 'passed'); } };
        const outcome = await runOn(site, flows, judge);
        expect(judged).toEqual(['/shop']);
        expect(outcome.warnings).toEqual([]);
      } finally {
        await site.close();
      }
    });
  });

  it('skips the judge for a spec with no invariants and the whole flow pass after the deadline', async () => {
    let judged = 0;
    const judge: Judge = { async judge() { judged++; return []; } };
    const flows: FlowExecutor = { async run(_p, i) { return flowResult(i.flow.id, 'passed'); } };
    await run(spec(FLOWS), flows, { judge });
    expect(judged).toBe(0);

    const s = spec(FLOWS);
    const runDir = await makeTempDir('sj-fp-');
    server.requests.length = 0;
    const late = await executeRun(
      { mode: 'run', baseURL: server.url, targets: [{ spec: s, url: '/shop', viewports: [1440], flowViewport: null }], specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() - 1 },
      { checks: [], log: silentLogger, browser, flows },
    );
    expect(late.pages.map((p) => [p.kind, p.skipped])).toEqual([['flows', 'time'], ['page', 'time']]);
    expect(late.budgetExhausted).toBe(true);
    expect(server.requests).toEqual([]);
  });

  it('does not run flows in crawl mode or when no executor is given', async () => {
    let ran = 0;
    const flows: FlowExecutor = { async run(_p, i) { ran++; return flowResult(i.flow.id, 'passed'); } };
    const s = spec(FLOWS);
    const runDir = await makeTempDir('sj-fp-');
    const crawl = await executeRun(
      { mode: 'crawl', baseURL: server.url, targets: [], specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000, crawl: { startURL: `${server.url}/shop`, maxPages: 3, excludes: [], viewports: [1440] } },
      { checks: [], log: silentLogger, browser, flows },
    );
    expect(ran).toBe(0);
    expect(crawl.flows).toEqual([]);
    const { outcome } = await run(s, undefined as never);
    expect(outcome.flows).toEqual([]);
  });

  // D236 (1): with no model verdict, the judge's input (the screenshot and the snapshot of the reloaded spec page) is saved
  // for a coding agent's own model
  describe('the judge input saved for an agent when no model judged the spec', () => {
    const FLOW_NEXT = '  - id: next\n    steps: [Click Next]\n';
    const INVARIANTS = 'invariants:\n  - Totals add up\n';
    const SHOP_HTML =
      '<!doctype html><html lang="en"><title>s</title><body><main><h1 id="h">Shop heading</h1>' +
      '<button id="next" onclick="document.getElementById(\'h\').textContent=\'Flow only text\'">Next</button></main></body></html>';
    const afterClick: string[] = [];
    // the flow changes the page text; the judge reload then brings the original text back
    const clickNext: FlowExecutor = {
      async run(page, input) {
        await page.click('#next');
        afterClick.push((await page.textContent('#h')) ?? '');
        return flowResult(input.flow.id, 'passed');
      },
    };
    const runOnShop = async (
      site: TestServer,
      deps: { judge?: Judge; captureJudgeInputs?: boolean },
      flows: FlowExecutor = clickNext,
    ) => {
      const s = spec(FLOW_NEXT, INVARIANTS);
      const runDir = await makeTempDir('sj-fp-');
      afterClick.length = 0;
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
        },
        { checks: [], log: silentLogger, browser, flows, ...deps },
      );
      return { outcome, runDir };
    };
    const shop = () => startServer({ routes: { '/shop': respond.html(SHOP_HTML), '/login': respond.html('<!doctype html><html lang="en"><title>l</title><body><main><h1>Login</h1></main></body></html>') } });
    const verdictJudge = (verdict: 'pass' | 'skipped-budget'): Judge => ({
      async judge(_page, input) {
        return [{ specId: input.spec.id, route: '/shop', invariant: 'Totals add up', verdict, reason: 'ok', evidence: {} }];
      },
    });

    it('saves the post-flow screenshot and the reloaded page text with reason "no model" when there is no judge and capture is on', async () => {
      const site = await shop();
      try {
        const { outcome, runDir } = await runOnShop(site, { captureJudgeInputs: true });
        expect(outcome.judgeInputs).toEqual([
          {
            specId: 'shop', route: '/shop', url: `${site.url}/shop`, viewport: 1440,
            screenshot: 'screenshots/shop-judge.png', snapshot: 'snapshots/shop-judge.yml', reason: 'no model',
          },
        ]);
        expect(existsSync(join(runDir, 'screenshots/shop-judge.png'))).toBe(true);
        const snapshot = await readFile(join(runDir, 'snapshots/shop-judge.yml'), 'utf8');
        // the page after the reload, not the page the flow left
        expect(snapshot).toContain('Shop heading');
        expect(snapshot).not.toContain('Flow only text');
        // positive control: the flow ran and did change the text before the reload
        expect(afterClick).toEqual(['Flow only text']);
        expect(outcome.flows.map((f) => f.status)).toEqual(['passed']);
        expect(outcome.warnings).toEqual([]);
        expect(outcome.judgments).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('redacts a credential in the saved page text', async () => {
      const site = await startServer({
        routes: { '/shop': respond.html('<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop</h1><a href="https://alice:hunter2pass@example.com/x">Docs link</a></main></body></html>') },
      });
      try {
        const { outcome, runDir } = await runOnShop(site, { captureJudgeInputs: true }, { async run(_p, input) { return flowResult(input.flow.id, 'passed'); } });
        expect(outcome.judgeInputs).toHaveLength(1);
        const snapshot = await readFile(join(runDir, 'snapshots/shop-judge.yml'), 'utf8');
        // positive control: the link is in the text, the password is not
        expect(snapshot).toContain('Docs link');
        expect(snapshot).not.toContain('hunter2pass');
      } finally {
        await site.close();
      }
    });

    it('captures nothing with capture off', async () => {
      const site = await shop();
      try {
        const { outcome, runDir } = await runOnShop(site, {});
        expect(outcome.judgeInputs).toEqual([]);
        expect(existsSync(join(runDir, 'screenshots/shop-judge.png'))).toBe(false);
        expect(existsSync(join(runDir, 'snapshots/shop-judge.yml'))).toBe(false);
        expect(outcome.flows.map((f) => f.status)).toEqual(['passed']);
        expect(afterClick).toEqual(['Flow only text']);
        expect(outcome.warnings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('captures nothing when the judge returned model verdicts', async () => {
      const site = await shop();
      try {
        const { outcome, runDir } = await runOnShop(site, { judge: verdictJudge('pass'), captureJudgeInputs: true });
        expect(outcome.judgments.map((j) => j.verdict)).toEqual(['pass']);
        expect(outcome.judgeInputs).toEqual([]);
        expect(existsSync(join(runDir, 'snapshots/shop-judge.yml'))).toBe(false);
        expect(outcome.flows.map((f) => f.status)).toEqual(['passed']);
        expect(outcome.warnings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('captures with reason "budget" when the judge returned skipped-budget', async () => {
      const site = await shop();
      try {
        const { outcome } = await runOnShop(site, { judge: verdictJudge('skipped-budget'), captureJudgeInputs: true });
        expect(outcome.judgments.map((j) => j.verdict)).toEqual(['skipped-budget']);
        expect(outcome.judgeInputs.map((j) => [j.specId, j.reason])).toEqual([['shop', 'budget']]);
        expect(outcome.warnings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('captures nothing when the reload after the flows lands on the login page, and says so', async () => {
      let signedOut = false;
      const site = await startServer({
        routes: {
          '/signout': (req, res) => {
            signedOut = true;
            respond.json(200, {})(req, res);
          },
          '/shop': (req, res) => {
            if (signedOut) return respond.redirect('/login')(req, res);
            respond.html(SHOP_HTML)(req, res);
          },
          '/login': respond.html('<!doctype html><html lang="en"><title>l</title><body><main><h1>Login</h1></main></body></html>'),
        },
      });
      try {
        const flows: FlowExecutor = {
          async run(page, input) {
            await page.evaluate(() => fetch('/signout').then(() => undefined));
            return flowResult(input.flow.id, 'passed');
          },
        };
        const { outcome, runDir } = await runOnShop(site, { captureJudgeInputs: true }, flows);
        expect(outcome.judgeInputs).toEqual([]);
        expect(existsSync(join(runDir, 'snapshots/shop-judge.yml'))).toBe(false);
        expect(outcome.flows.map((f) => f.status)).toEqual(['passed']);
        expect(outcome.warnings).toEqual([
          // no judge existed in this run, so the warning does not say one was skipped
          '/shop@1440 (flows): judge input not saved for shop: after the flows the page was sent to /login (redirected-to-login)',
        ]);
      } finally {
        await site.close();
      }
    });

    it('a reload that answers 500 adds no finding and does not change the flows page evidence, and the input is still saved', async () => {
      // one server for each run: each holds whether its own flow is done, so the three can run at once
      const sites = await Promise.all([startServerErrorAfterFlow(SHOP_HTML), startServerErrorAfterFlow(SHOP_HTML), startServerErrorAfterFlow(SHOP_HTML)]);
      const flows: FlowExecutor = {
        async run(page, input) {
          await page.evaluate(() => fetch('/done').then(() => undefined));
          return flowResult(input.flow.id, 'passed');
        },
      };
      const runWith = async (site: TestServer, deps: { judge?: Judge; captureJudgeInputs?: boolean }) => {
        // a listener check like failed-requests: a finding for every response of 400 or more. Each run has its own list,
        // because the runs are at once and the findings are made from the list
        const failed: string[] = [];
        const s = spec(FLOW_NEXT, INVARIANTS);
        const runDir = await makeTempDir('sj-fp-');
        const outcome = await executeRun(
          {
            mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
            specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000,
          },
          { checks: [failedStatusListener(failed)], log: silentLogger, browser, flows, ...deps },
        );
        return { outcome, runDir, failed };
      };
      try {
        const [off, on, judged] = await Promise.all([
          runWith(sites[0], {}),
          runWith(sites[1], { captureJudgeInputs: true }),
          runWith(sites[2], { judge: { async judge() { return []; } } }),
        ]);
        expect(off.outcome.flows.map((f) => f.status)).toEqual(['passed']);
        expect(off.outcome.findings).toEqual([]);
        expect(on.outcome.findings).toEqual(off.outcome.findings);
        expect(on.outcome.findings.map((f) => f.target)).toEqual([]);
        // the end-of-pass screenshot of the flows page is taken before the reload: it is the page the flow left
        expect(on.outcome.pages.find((p) => p.kind === 'flows')?.screenshot).toBe('screenshots/shop@1440-flows.png');
        expect(on.outcome.judgeInputs.map((j) => [j.specId, j.reason])).toEqual([['shop', 'no model']]);
        expect(await readFile(join(on.runDir, 'snapshots/shop-judge.yml'), 'utf8')).toContain('Server error');
        expect(on.outcome.warnings).toEqual([]);
        // and the check was live during the reload: it saw the 500, after its findings were taken
        expect(on.failed).toEqual(['500 /shop']);
        // positive control: the check does turn a 500 it sees before its findings are taken into a finding (the order of
        // a run with a judge, which reloads before the checks evaluate, unchanged by D236)
        expect(judged.outcome.findings.map((f) => f.target)).toEqual(['500 /shop']);
      } finally {
        await Promise.all(sites.map((site) => site.close()));
      }
    });

    it('a judge that throws leaves a "call failed" entry and a warning', async () => {
      const site = await shop();
      try {
        const judge: Judge = { async judge() { throw new Error('screenshot blew up\nsecond line'); } };
        const { outcome } = await runOnShop(site, { judge, captureJudgeInputs: true });
        expect(outcome.judgments).toEqual([]);
        expect(outcome.judgeInputs.map((j) => [j.specId, j.reason])).toEqual([['shop', 'call failed']]);
        expect(outcome.warnings).toEqual(['/shop@1440 (flows): judge failed for shop: screenshot blew up']);
      } finally {
        await site.close();
      }
    });
  });

  // D474: a spec with journeys is judged on the page as a visitor first gets it, and on a phone width too (D444). The
  // files are those of its page passes, so nothing more is loaded or captured for the judge.
  describe('the judge input of a run comes from the page passes', () => {
    // one cart for the whole site: the flow empties it, as a real shop's journey did
    const shop = async (script = '') => {
      let emptied = false;
      return startServer({
        routes: {
          '/shop': (req, res) =>
            respond.html(
              '<!doctype html><html lang="en"><title>s</title><meta name="viewport" content="width=device-width, initial-scale=1">' +
              `<style>body{min-height:5000px}</style><body><main><h1>Shop</h1><p>${emptied ? 'Cart is empty' : 'Cart row'}</p></main>${script}</body></html>`,
            )(req, res),
          '/empty': (req, res) => {
            emptied = true;
            respond.html('<!doctype html><title>e</title>')(req, res);
          },
          '/boom': respond.status(500),
          '/login': respond.html('<!doctype html><html lang="en"><title>l</title><body><main><h1>Login</h1></main></body></html>'),
        },
      });
    };
    const emptying: FlowExecutor = {
      async run(page, input) {
        await page.evaluate(() => fetch('/empty').then((r) => r.text()));
        return flowResult(input.flow.id, 'passed');
      },
    };
    const runAt = async (
      site: TestServer,
      viewports: number[],
      deps: { judge?: Judge; captureJudgeInputs?: boolean; checks?: CheckPlugin[] },
      fullPage = false,
    ) => {
      const s = spec('  - id: next\n    steps: [Click Next]\n', 'invariants:\n  - Totals add up\n');
      const runDir = await makeTempDir('sj-fp-');
      const { checks = [], ...rest } = deps;
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports, flowViewport: null }],
          specs: [s], excludes: [], concurrency: 1, devServer: false, runDir, deadline: Date.now() + 60_000, capture: { fullPage },
        },
        { checks, log: silentLogger, browser, flows: emptying, ...rest },
      );
      return { outcome, runDir };
    };
    const pngWidth = async (file: string): Promise<number> => (await readFile(file)).readUInt32BE(16);

    it('is the page before the journey emptied the cart, at the widest and the narrowest width, and changes no finding', async () => {
      const failing = '<script>fetch("/boom").catch(() => {})</script>';
      const [first, second] = [await shop(failing), await shop(failing)];
      try {
        const [off, { outcome, runDir }] = await Promise.all([
          runAt(first, [375, 1440], { checks: [failedStatusListener([])] }),
          runAt(second, [375, 1440], { checks: [failedStatusListener([])], captureJudgeInputs: true }),
        ]);
        expect(outcome.judgeInputs).toEqual([
          {
            specId: 'shop', route: '/shop', url: `${second.url}/shop`, viewport: 1440,
            screenshot: 'screenshots/shop@1440.png', snapshot: 'snapshots/shop@1440.yml', reason: 'no model', firstVisit: true,
            narrow: { viewport: 375, screenshot: 'screenshots/shop@375.png' },
          },
        ]);
        expect(await readFile(join(runDir, 'snapshots/shop@1440.yml'), 'utf8')).toContain('Cart row');
        expect(await pngWidth(join(runDir, 'screenshots/shop@375.png'))).toBe(375);
        expect(existsSync(join(runDir, 'screenshots/shop-judge.png'))).toBe(false);
        expect(off.outcome.findings.map((f) => f.target)).toContain('500 /boom'); // there is a finding to compare
        expect(outcome.findings.map((f) => f.target)).toEqual(off.outcome.findings.map((f) => f.target));
        expect(outcome.warnings).toEqual(off.outcome.warnings);
      } finally {
        await first.close();
        await second.close();
      }
    });

    it('lists the slices of the narrow page and how much of it they show', async () => {
      const site = await shop();
      try {
        const { outcome } = await runAt(site, [375, 1440], { captureJudgeInputs: true }, true);
        const slices = outcome.judgeInputs[0]?.narrow?.slices;
        // to the end of the page: the slices together are as high as the page, which is past the three of 0.5.0
        expect(slices?.screenshots).toEqual([1, 2, 3, 4, 5].map((n) => `screenshots/shop@375-part${n}.png`));
        expect(slices?.shown).toBe(slices?.of);
        expect(slices?.of).toBeGreaterThan(4800);
        expect(slices?.of).toBeLessThanOrEqual(6000);
      } finally {
        await site.close();
      }
    });

    it('carries the reason of a judge that made no verdict', async () => {
      const site = await shop();
      try {
        const judge: Judge = {
          async judge(_page, input) {
            return [{ specId: input.spec.id, route: '/shop', invariant: 'Totals add up', verdict: 'skipped-budget', reason: 'ok', evidence: {} }];
          },
        };
        const { outcome } = await runAt(site, [375, 1440], { judge, captureJudgeInputs: true });
        expect(outcome.judgeInputs.map((j) => [j.reason, j.screenshot, j.narrow?.viewport])).toEqual([['budget', 'screenshots/shop@1440.png', 375]]);
      } finally {
        await site.close();
      }
    });

    it('has one picture for a run at one width', async () => {
      const site = await shop();
      try {
        const { outcome } = await runAt(site, [1440], { captureJudgeInputs: true });
        expect(outcome.judgeInputs).toHaveLength(1);
        expect(outcome.judgeInputs[0]).not.toHaveProperty('narrow');
      } finally {
        await site.close();
      }
    });

    it('keeps the wide picture when the narrow page pass is sent to the login page', async () => {
      const site = await shop("<script>if(innerWidth<500)location.replace('/login')</script>");
      try {
        const { outcome } = await runAt(site, [375, 1440], { captureJudgeInputs: true });
        expect(outcome.judgeInputs.map((j) => j.screenshot)).toEqual(['screenshots/shop@1440.png']);
        expect(outcome.judgeInputs[0]).not.toHaveProperty('narrow');
      } finally {
        await site.close();
      }
    });
  });

  describe('a spec with invariants and no flows (D236)', () => {
    const FLOWLESS = (invariants = 'invariants:\n  - Totals add up\n'): Spec =>
      parseSpec(`---\nroute: /shop\npurpose: p\n${invariants}status: approved\n---\n`, '/r/specs/shop.md', '/r').spec;
    const runFlowless = async (site: TestServer, deps: { judge?: Judge; captureJudgeInputs?: boolean }, s = FLOWLESS()) => {
      const runDir = await makeTempDir('sj-fp-');
      const outcome = await executeRun(
        {
          mode: 'run', baseURL: site.url, targets: [{ spec: s, url: '/shop', viewports: [375, 1440], flowViewport: null }],
          specs: [s], excludes: [], concurrency: 2, devServer: false, runDir, deadline: Date.now() + 60_000,
        },
        { checks: [], log: silentLogger, browser, flows: { async run(_p, i) { return flowResult(i.flow.id, 'passed'); } }, ...deps },
      );
      return { outcome, runDir };
    };
    const okPage = '<!doctype html><html lang="en"><title>s</title><body><main><h1>Shop heading</h1></main></body></html>';

    it('points its judge input at the page pass screenshot and snapshot of the widest viewport, and the narrowest screenshot (D444)', async () => {
      const site = await startServer({ routes: { '/shop': respond.html(okPage) } });
      try {
        const { outcome, runDir } = await runFlowless(site, { captureJudgeInputs: true });
        expect(outcome.judgeInputs).toEqual([
          {
            specId: 'shop', route: '/shop', url: `${site.url}/shop`, viewport: 1440,
            screenshot: 'screenshots/shop@1440.png', snapshot: 'snapshots/shop@1440.yml', reason: 'no model', firstVisit: true,
            narrow: { viewport: 375, screenshot: 'screenshots/shop@375.png' },
          },
        ]);
        expect(existsSync(join(runDir, 'screenshots/shop@1440.png'))).toBe(true);
        expect(await readFile(join(runDir, 'snapshots/shop@1440.yml'), 'utf8')).toContain('Shop heading');
        // positive control: both page passes ran; no extra file was written for the input
        expect(outcome.pages.map((p) => [p.kind, p.viewport]).sort((a, b) => (a[1] as number) - (b[1] as number))).toEqual([['page', 375], ['page', 1440]]);
        expect(existsSync(join(runDir, 'screenshots/shop-judge.png'))).toBe(false);
        expect(outcome.warnings).toEqual([]);
      } finally {
        await site.close();
      }
    });

    it('has no entry when capture is off, when a judge exists, or when the spec has no invariants', async () => {
      const site = await startServer({ routes: { '/shop': respond.html(okPage) } });
      try {
        const passJudge: Judge = { async judge(_p, i) { return [{ specId: i.spec.id, route: '/shop', invariant: 'Totals add up', verdict: 'pass', reason: 'ok', evidence: {} }]; } };
        const [off, judged, none, saved] = await Promise.all([
          runFlowless(site, {}),
          runFlowless(site, { judge: passJudge, captureJudgeInputs: true }),
          runFlowless(site, { captureJudgeInputs: true }, FLOWLESS('')),
          runFlowless(site, { captureJudgeInputs: true }),
        ]);
        expect(off.outcome.judgeInputs).toEqual([]);
        expect(judged.outcome.judgeInputs).toEqual([]);
        expect(none.outcome.judgeInputs).toEqual([]);
        // positive control: the same run with capture on and no judge does save the entry
        expect(saved.outcome.judgeInputs).toHaveLength(1);
      } finally {
        await site.close();
      }
    });

    it('has no entry when the page landed on the login page', async () => {
      const site = await startServer({
        routes: {
          '/shop': respond.redirect('/login'),
          '/login': respond.html('<!doctype html><html lang="en"><title>l</title><body><main><h1>Login</h1></main></body></html>'),
        },
      });
      try {
        const { outcome, runDir } = await runFlowless(site, { captureJudgeInputs: true });
        expect(outcome.judgeInputs).toEqual([]);
        expect(existsSync(join(runDir, 'snapshots/shop@1440.yml'))).toBe(false);
        // positive control: the page pass ran and gated on the login redirect
        expect(outcome.findings.map((f) => f.checkId)).toContain('page');
      } finally {
        await site.close();
      }
    });
  });
});
