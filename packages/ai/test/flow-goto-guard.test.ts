/**
 * A `goto` step of a signed-in flow to a sign-out or delete address is refused before the load (D304, D452). The browser guard
 * reads the path of a request, and the part of an address after `#` reaches no server, so the step asks first.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { createSkippedPaths, guardDestructiveRequests, SAFETY_STOP_MARK, silentLogger, type OriginGuard } from '@smokejumper/core';
import type { Spec } from '@smokejumper/spec';
import { createFlowExecutor } from '../src/index';
import { runActions, type ActionScope } from '../src/flow-actions';

const APP = 'http://app.test';

/** One `goto` step in a page of a context that has the signed-in guard, or has none; `loaded` is what the page was sent to. */
async function goTo(path: string, { guarded = true, ...scope }: { guarded?: boolean; startUrl?: string; noteSkipped?: (route: string) => void } = {}) {
  const loaded: string[] = [];
  const context = { route: async () => undefined };
  const page = { context: () => context, goto: async (url: string) => void loaded.push(url), on: () => undefined, off: () => undefined };
  if (guarded) await guardDestructiveRequests(context as unknown as BrowserContext, APP, createSkippedPaths());
  const stopped = await runActions(
    {
      page,
      base: new URL(APP),
      guard: { takeBlocked: () => null, foreignOrigin: () => null } as unknown as OriginGuard,
      halted: () => null,
      timeouts: { resolveMs: 0, actionMs: 0, idleMs: 0, settleMs: 0 },
      ...scope,
    } as unknown as ActionScope,
    [{ kind: 'goto', path }],
  ).then(
    () => null,
    (e: Error) => e,
  );
  return { stopped: stopped && { name: stopped.name, message: stopped.message }, loaded };
}

const stopOf = (path: string) => ({ name: 'SafetyStopError', message: expect.stringContaining(`${SAFETY_STOP_MARK} ${path}: `) });

describe('a goto step of a flow that carries a sign-in', () => {
  it.each([
    ['/logout', '/logout'],
    ['/#/logout', '/#/logout'],
    ['/#!/account/delete', '/#!/account/delete'],
    ['/app#/account%2Flogout', '/app#/account%2Flogout'],
    ['/app#/x/%2E%2E/signout?from=menu', '/app#/x/%2E%2E/signout'],
    // a hash that names no page, and words a router may decode twice
    ['/#logout', '/#logout'],
    ['/#!logout', '/#!logout'],
    ['/#/account%252Flogout', '/#/account%252Flogout'],
  ])('is refused to %s before anything is loaded', async (path, named) => {
    expect(await goTo(path)).toEqual({ stopped: stopOf(named), loaded: [] });
  });

  // `crawl.excludeQuery` is about links (D438): a step the author wrote is not held to it, plain or behind a hash
  it.each(['/cart?action=delete', '/#/cart?action=delete', '/app#!/cart?id=1&action=Delete', '/#/menu?action=logout'])(
    'loads %s, whose query the default list would leave out of a crawl',
    async (path) => {
      expect(await goTo(path)).toEqual({ stopped: null, loaded: [`${APP}${path}`] });
    },
  );

  it.each(['/account', '/#/account', '/#/cart?action=add', '/#/search?q=logout', '/docs#logout-help'])('loads %s', async (path) => {
    expect(await goTo(path)).toEqual({ stopped: null, loaded: [`${APP}${path}`] });
  });

  it('loads the page the flow started at, whatever it is called, as the guard does', async () => {
    expect(await goTo('/delete-account', { startUrl: `${APP}/delete-account` })).toEqual({ stopped: null, loaded: [`${APP}/delete-account`] });
    expect(await goTo('/delete-account#/logout', { startUrl: `${APP}/delete-account` })).toMatchObject({ stopped: { name: 'SafetyStopError' }, loaded: [] });
  });

  it.each([
    ['/deleted-items#recent', '/deleted-items'],
    ['/deleted-items#/page/2', '/deleted-items'],
    ['/deleted-items', '/deleted-items#/page/2'],
    ['/delete-account#/logout', '/delete-account#/logout'],
  ])('loads %s in a flow that started at %s: only what another hash adds is judged', async (path, start) => {
    expect(await goTo(path, { startUrl: `${APP}${start}` })).toEqual({ stopped: null, loaded: [`${APP}${path}`] });
  });

  it.each([
    ['/deleted-items#/logout', '/deleted-items#/logout'],
    ['/deleted-items#logout', '/deleted-items#logout'],
    ['/deleted-items#/account%2Fdelete?from=menu', '/deleted-items#/account%2Fdelete'],
    // another query or another path is another address, not the start page
    ['/deleted-items?tab=2', '/deleted-items'],
    ['/deleted-items/all#recent', '/deleted-items/all'],
  ])('is refused to %s in a flow that started at /deleted-items', async (path, named) => {
    expect(await goTo(path, { startUrl: `${APP}/deleted-items` })).toEqual({ stopped: stopOf(named), loaded: [] });
  });

  it('loads any address of the app when the run carries no sign-in', async () => {
    expect(await goTo('/#/logout', { guarded: false })).toEqual({ stopped: null, loaded: [`${APP}/#/logout`] });
  });

  it.each<[string, { guarded?: boolean; startUrl?: string }, string[]]>([
    ['/logout', {}, ['/logout']],
    ['/#!/account/delete?from=menu', {}, ['/#!/account/delete']],
    ['/deleted-items#logout', { startUrl: `${APP}/deleted-items` }, ['/deleted-items#logout']],
    ['/deleted-items#recent', { startUrl: `${APP}/deleted-items` }, []],
    ['/account', {}, []],
    ['/logout', { guarded: false }, []],
  ])('hands the pass the address it refused: goto %s with %o', async (path, scope, named) => {
    const noted: string[] = [];
    await goTo(path, { ...scope, noteSkipped: (route) => noted.push(route) });
    expect(noted).toEqual(named);
  });
});

/** A flow of one step run by the executor on a page of a guarded context that has no browser behind it. */
async function runStep(step: string, noteSkipped: (route: string) => void) {
  let at = 'about:blank';
  const context = { route: async () => undefined, on: () => undefined, off: () => undefined, pages: () => [page] };
  const page = {
    context: () => context,
    url: () => at,
    on: () => undefined,
    off: () => undefined,
    goto: async (url: string) => {
      at = url;
      return null;
    },
    isClosed: () => false,
    viewportSize: () => ({ width: 1280, height: 720 }),
    waitForTimeout: async () => undefined,
    waitForLoadState: async () => undefined,
  };
  await guardDestructiveRequests(context as unknown as BrowserContext, APP, createSkippedPaths());
  const executor = createFlowExecutor({ cacheDir: mkdtempSync(join(tmpdir(), 'sj-goto-')), client: null, model: 'claude-haiku-4-5', log: silentLogger, timeouts: { resolveMs: 0, actionMs: 0, idleMs: 0, settleMs: 0 } });
  const flow = { id: 'leave', steps: [step] };
  const input = { spec: { id: 'account', frontmatter: { route: '/account', flows: [flow] } } as unknown as Spec, flow, baseURL: APP, setPhase: () => undefined, runDir: tmpdir(), noteSkipped };
  return executor.run(page as unknown as Page, input);
}

describe('the flow executor', () => {
  it('records the address of a refused goto step with the pass that runs the flow', async () => {
    const noted: string[] = [];
    const result = await runStep('Go to /#/logout', (route) => noted.push(route));
    expect([result.status, noted]).toEqual(['failed', ['/#/logout']]);
  });
});
