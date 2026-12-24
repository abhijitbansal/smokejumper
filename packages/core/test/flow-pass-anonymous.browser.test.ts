/** The checks of a flow pass are told whether it is anonymous, as those of a page pass are (D455). */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectBrowser } from '../../../test/helpers/browser';
import type { TestServer } from '../../../test/helpers/static-server';
import { makeTempDir } from '../../../test/helpers/tmp';
import { executeRun, silentLogger, type CheckPlugin, type FlowExecutor, type RunPlan } from '../src/index';
import { FLOWS, flowResult, spec, startShopServer } from './flow-pass-harness';

describe('the check context of a flow pass', () => {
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

  /** `anonymous` of every context that a listener check of the run got: those of the page passes and of the flow pass. */
  async function anonymousOf(http?: RunPlan['http'], frontmatter = ''): Promise<Array<boolean | undefined>> {
    const seen: Array<boolean | undefined> = [];
    const check: CheckPlugin = {
      id: 'failed-requests',
      listener: true,
      create: (ctx) => {
        seen.push(ctx.anonymous);
        return { setup: async () => {}, collect: async () => {}, evaluate: async () => [] };
      },
    };
    const flows: FlowExecutor = { async run(_page, input) { return flowResult(input.flow.id, 'passed'); } };
    const s = spec(FLOWS, frontmatter);
    const plan: RunPlan = {
      mode: 'run', baseURL: server.url, targets: [{ spec: s, url: '/shop', viewports: [], flowViewport: 1440 }],
      specs: [s], excludes: [], concurrency: 1, devServer: false, runDir: await makeTempDir('sj-fp-anon-'), deadline: Date.now() + 60_000,
      ...(http ? { http } : {}),
    };
    const stateFile = join(plan.runDir, 'state.json');
    await writeFile(stateFile, JSON.stringify({ cookies: [], origins: [] }));
    await executeRun(plan, { checks: [check], log: silentLogger, browser, flows, auth: { storageStatePath: async () => stateFile } });
    return seen;
  }

  it('is anonymous without a sign-in and without http access', async () => {
    expect(await anonymousOf()).toEqual([true]);
  });

  it('is not anonymous when the spec signs in', async () => {
    expect(await anonymousOf(undefined, 'auth: user\n')).toEqual([undefined]);
  });

  it('is not anonymous when the run sends a header of http access', async () => {
    expect(await anonymousOf({ headers: { 'x-bypass': 't' } })).toEqual([undefined]);
  });
});
