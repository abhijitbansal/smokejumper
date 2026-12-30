// What a flow pass does around its page, with a browser that is a fake: what it asks by hand before any load, what it
// pictures, and what it does with a file it cannot write. The flows with a real browser are in the browser tests.
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import type { Spec } from '@smokejumper/spec';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { respond, startServer, type TestServer } from '../../../test/helpers/static-server';
import { runFlowPass, type FlowPassInput } from '../src/flow-pass';
import type { CheckPlugin, FlowExecutor, Judge } from '../src/types';
import { freshRunDir } from './run-harness';

/** What the browser was asked to do, and where its one tab stands. */
interface Tab {
  at: string;
  loads: string[];
  pictures: number;
  /** where the tab stood at each picture */
  pictured: string[];
}

/** What the browser of the fake holds when the first flow is about to start. */
const HELD = { cookies: [{ name: 'seen' }], origins: [] };

function fakeBrowser(tab: Tab, over: { load?: (url: string, n: number) => void; stopTrace?: () => void; reset?: (state: unknown) => Promise<void>; holds?: () => Promise<unknown>; shot?: (n: number) => void } = {}): Browser {
  const page = {
    on: () => undefined,
    off: () => undefined,
    url: () => tab.at,
    close: async () => undefined,
    mainFrame: () => undefined,
    context: () => context,
    /** the clearing of session storage, which a fake tab has none of */
    evaluate: async () => undefined,
    goto: async (url: string) => {
      // leaving a page is no load of the app
      if (url !== 'about:blank') tab.loads.push(url);
      over.load?.(url, tab.loads.length);
      tab.at = url;
      return { status: () => 200 };
    },
    screenshot: async () => {
      tab.pictures++;
      tab.pictured.push(tab.at);
      over.shot?.(tab.pictures);
    },
    waitForLoadState: async () => undefined,
  };
  const context = {
    route: async () => undefined,
    cookies: async () => [],
    newPage: async () => page,
    setStorageState: async (state: unknown) => over.reset?.(state),
    storageState: async () => (over.holds ? over.holds() : HELD),
    close: async () => undefined,
    tracing: { start: async () => undefined, stop: async () => over.stopTrace?.() },
  };
  return { newContext: async () => context } as unknown as Browser;
}

const spec = (route: string, invariants: string[] = []): Spec =>
  ({ id: 'cart', relFile: 'cart.md', lines: {}, frontmatter: { route, flows: [{ id: 'buy', steps: [] }], invariants, checks: {} } }) as unknown as Spec;

const flows = (status: 'passed' | 'failed'): FlowExecutor => ({
  run: async (_page, { flow }) => ({ specId: 'cart', route: '/cart', flowId: flow.id, viewport: 1440, status, attempts: 1, steps: [], modelCalls: 0, durationMs: 0 }),
});

let site: TestServer;
let tab: Tab;

beforeAll(async () => {
  site = await startServer({ routes: { '/': respond.html('<p>app</p>'), '/act': respond.redirect('/#/cart?action=delete') } });
});
afterAll(async () => {
  await site.close();
});
beforeEach(() => {
  site.requests.length = 0;
  tab = { at: 'about:blank', loads: [], pictures: 0, pictured: [] };
});

const input = async (over: Partial<FlowPassInput> & { spec: Spec }): Promise<FlowPassInput> => ({
  browser: fakeBrowser(tab),
  baseURL: site.url,
  width: 1440,
  checks: [],
  devServer: false,
  links: { check: async () => ({ status: 200, method: 'HEAD' }) },
  excludes: [],
  runDir: await freshRunDir(),
  key: 'cart@1440',
  flows: flows('passed'),
  ...over,
});

describe('the start page of the flows of a run with credentials', () => {
  it('is not loaded when a redirect leads it to a hash whose query acts', async () => {
    const result = await runFlowPass(await input({ spec: spec('/act'), http: { headers: { 'x-bypass': '1' } }, guardDestructive: true, excludeQuery: ['action=delete'] }));
    expect([tab.loads, site.requests.map((request) => request.url)]).toEqual([[], ['/act']]);
    expect(result.findings.map((finding) => finding.message)).toEqual([expect.stringContaining('acts by its query (/#/cart, crawl.excludeQuery)')]);
  });
});

describe('the flows of a spec', () => {
  it('are run with the parameters that act, so that a step takes no such link on its own', async () => {
    const given: unknown[] = [];
    const executor: FlowExecutor = {
      run: async (page, run) => {
        given.push(run.excludeQuery);
        return flows('passed').run(page, run);
      },
    };
    await runFlowPass(await input({ spec: spec('/cart'), flows: executor, excludeQuery: ['action=delete'] }));
    expect(given).toEqual([['action=delete']]);
  });
});

/** Fails the second time `address` is loaded, as when the server gives the reload after the flows no answer. */
const failsOnReload = (address: string) => {
  let seen = 0;
  return (url: string): void => {
    if (url === address && ++seen === 2) throw new Error('Timeout 30000ms exceeded');
  };
};
const judge: Judge = { judge: async () => [] };

describe('the evidence of a flow pass whose reload after the flows failed', () => {
  const run = async (route: string): Promise<Awaited<ReturnType<typeof runFlowPass>>> =>
    runFlowPass(await input({ spec: spec(route, ['the total is right']), browser: fakeBrowser(tab, { load: failsOnReload(`${site.url}${route}`) }), flows: flows('failed'), judge }));

  it('has no picture of the empty page that the tab of a hash page is left on', async () => {
    const result = await run('/#/cart');
    expect([tab.at, tab.pictures, result.page.screenshot]).toEqual(['about:blank', 0, undefined]);
    expect(result.findings.map((finding) => Object.keys(finding.evidence).sort())).toEqual([['requestLog', 'trace']]);
  });

  it('keeps the picture of an ordinary page, which still shows where the flows left it', async () => {
    const result = await run('/cart');
    expect([tab.pictures, result.page.screenshot]).toEqual([1, 'screenshots/cart@1440.png']);
  });
});

describe('a flow pass that cannot write its files', () => {
  it('says so, names neither file, and keeps its findings', async () => {
    const runDir = await freshRunDir();
    // a folder where the request log goes: the write fails with EISDIR
    await mkdir(join(runDir, 'requests', 'cart@1440.json'), { recursive: true });
    const stopTrace = (): void => {
      throw new Error('tracing.stop: ENOSPC: no space left on device');
    };
    const result = await runFlowPass(await input({ spec: spec('/cart'), runDir, browser: fakeBrowser(tab, { stopTrace }), flows: flows('failed') }));
    expect(result.warnings).toEqual(['the request log could not be saved (EISDIR)', 'the trace could not be saved (ENOSPC)']);
    expect([result.page.requestLog, result.page.trace]).toEqual([undefined, undefined]);
    expect(result.findings.map((finding) => [finding.checkId, Object.keys(finding.evidence)])).toEqual([['flow', ['screenshot']]]);
  });

  it('names both on the page and on the finding when it can write them', async () => {
    const result = await runFlowPass(await input({ spec: spec('/cart'), flows: flows('failed') }));
    expect([result.page.requestLog, result.page.trace]).toEqual(['requests/cart@1440.json', 'traces/cart@1440.zip']);
    expect(result.findings.map((finding) => Object.keys(finding.evidence).sort())).toEqual([['requestLog', 'screenshot', 'trace']]);
  });
});


/** Each flow of `cart()` leaves the tab on the next of `addresses`, as its last step would. */
const endingAt = (...addresses: string[]): FlowExecutor => {
  let next = 0;
  return {
    run: async (page, run) => {
      const address = addresses[next++] as string;
      tab.at = address.startsWith('/') ? `${site.url}${address}` : address;
      return flows('passed').run(page, run);
    },
  };
};

const twoFlows = (route: string): Spec => {
  const one = spec(route);
  return { ...one, frontmatter: { ...one.frontmatter, flows: [{ id: 'buy', steps: [] }, { id: 'pay', steps: [] }] } } as Spec;
};

describe('where the flows ended', () => {
  // nothing to wait for on a fake page: the settle of 500 ms would be spent twice in each test
  const pass = async (over: Partial<FlowPassInput> & { spec: Spec }) => runFlowPass(await input({ timeouts: { settleMs: 0 }, ...over }));
  const endedOn = async (route: string, executor: FlowExecutor): Promise<string | undefined> => (await pass({ spec: spec(route), flows: executor })).page.endedOn;

  it('is the address the last flow left the tab on, when that is another page', async () => {
    const result = await pass({ spec: twoFlows('/cart'), flows: endingAt('/checkout', '/done') });
    expect([result.page.url, result.page.endedOn]).toEqual([`${site.url}/cart`, `${site.url}/done`]);
  });

  it.each([
    ['another query', '/item?id=1', '/item?id=2', '/item?id=2'],
    ['a page routed by its hash', '/#/cart', '/#/product/4', '/#/product/4'],
    ['another page, without its in-page anchor', '/cart', '/done#receipt', '/done'],
  ])('is recorded for %s', async (_what, route, ends, recorded) => {
    expect(await endedOn(route, endingAt(ends))).toBe(`${site.url}${recorded}`);
  });

  it.each([
    ['the page it started on', '/cart'],
    ['the same page with a trailing slash', '/cart/'],
    ['an anchor of the same page', '/cart#reviews'],
    ['the same page', '/cart?'],
    ['another origin', 'http://id.example/signin'],
    ['the empty page', 'about:blank'],
  ])('is not recorded when it is %s', async (_what, ends) => {
    expect(await endedOn('/cart', endingAt(ends))).toBeUndefined();
  });

  it.each([
    ['a path', '/order-received/a8Kd93LmQ2xZ77pR', '/order-received/REDACTED'],
    ['a path behind a hash', '/#/thanks/3f2504e0-4f89-11d3-9a0c-0305e82c3301', '/#/thanks/REDACTED'],
    ['a query value', '/done?order=a8Kd93LmQ2xZ77pR&step=2', '/done?order=REDACTED&step=2'],
    ['the query behind a hash', '/#/done?order=a8Kd93LmQ2xZ77pR', '/#/done?order=REDACTED'],
    ['an address inside a query value', '/done?next=/thanks?order=3f2504e0-4f89-11d3-9a0c-0305e82c3301', '/done?next=/thanks?order=REDACTED'],
    ['a list', '/done?ids=3f2504e0-4f89-11d3-9a0c-0305e82c3301,3f2504e0-4f89-11d3-9a0c-0305e82c3301', '/done?ids=REDACTED,REDACTED'],
    ['a path segment with a parameter', '/done/3f2504e0-4f89-11d3-9a0c-0305e82c3301;v=1', '/done/REDACTED;v=1'],
    ['words joined by a plus', '/done?q=order+3f2504e0-4f89-11d3-9a0c-0305e82c3301', '/done?q=order+REDACTED'],
    ['an email that was encoded twice', '/done?email=bob%2540example.com', '/done?email=REDACTED'],
    ['a base64 value with its own signs', '/done?t=abcd1234+efgh5678/ijkl9012==&step=2', '/done?t=REDACTED&step=2'],
    ['a name', '/done?name=John%20Smith&first_name=Kim', '/done?name=REDACTED&first_name=REDACTED'],
    ['a phone number', '/done?to=%2B4915112345678&phone=5551234', '/done?to=REDACTED&phone=REDACTED'],
    ['a number of a person', '/#/done?id=123-45-6789', '/#/done?id=REDACTED'],
    ['a phone number of a form', '/done?to=555+123+4567&call=%28555%29+123-4567&fax=%2B49+1511+2345678', '/done?to=REDACTED&call=REDACTED&fax=REDACTED'],
    ['a name and a phone behind a semicolon', '/#/done;name=John%20Smith;phone=12', '/#/done;name=REDACTED;phone=REDACTED'],
    ['the name of a customer', '/done?customer_name=Ann&customerName=Ann&user[name]=Ann&billing.first=Ann&fname=Ann', '/done?customer_name=REDACTED&customerName=REDACTED&user[name]=REDACTED&billing.first=REDACTED&fname=REDACTED'],
    ['names written as one word or with a number', '/done?address1=Elm&addressline1=Elm&phone1=12&homephone=12&billingaddress=Elm&dateofbirth=x&useremail=x&name1=Ann', '/done?address1=REDACTED&addressline1=REDACTED&phone1=REDACTED&homephone=REDACTED&billingaddress=REDACTED&dateofbirth=REDACTED&useremail=REDACTED&name1=REDACTED'],
    ['a list of persons and an address in parts', '/done?passengers[0][name]=Ann&address_line_1=Elm&phone_number=12', '/done?passengers[0][name]=REDACTED&address_line_1=REDACTED&phone_number=REDACTED'],
    ['a name that holds a semicolon', '/done?name=John;Smith&step=2', '/done?name=REDACTED&step=2'],
    ['a base64 value with no sign at its end', '/done?t=aB3dE5fG+h1Jk2Lm/Qr9sTu', '/done?t=REDACTED'],
    ['the name of a query', '/done?3f2504e0-4f89-11d3-9a0c-0305e82c3301=', '/done?REDACTED='],
  ])('masks what may be the key of one visitor in %s', async (_what, ends, recorded) => {
    expect(await endedOn('/cart', endingAt(ends))).toBe(`${site.url}${recorded}`);
  });

  it.each(['/products/wireless-headphones-2024', '/blog/2026-12-01-what-changed-in-our-winter-release', `/docs/${'chapter/'.repeat(40)}end`, '/list?q=wireless+headphones+2024&from=2026-12-01&page=12&sort=price-low&file=name', '/login?next=/shop/item42/details', '/list?q=iphone15+case+black+leather', '/list?q=iPhone15+case+black+leather', '/list?headphones=wireless&microphone=on&streetwear=1&isMobile=false&first=10&file_name=report', '/list?date=20261201&until=01.12.2026', '/list?q=2024+2025&sizes=10+20+30+40&between=2026-12-01+2026-12-31', '/list?customer_type=business&mobile_menu=open&phone_model=iphone15'])('keeps a long address of ordinary words as it is: %s', async (ends) => {
    expect(await endedOn('/cart', endingAt(ends))).toBe(`${site.url}${ends}`);
  });

  it('is not recorded for a file the page made itself', async () => {
    expect(await endedOn('/cart', endingAt(`blob:${site.url}/3f2504e0-4f89-11d3-9a0c-0305e82c3301`))).toBeUndefined();
  });

  it('is not recorded when the last flow came back to the page it started on', async () => {
    const result = await pass({ spec: twoFlows('/cart'), flows: endingAt('/done', '/cart') });
    expect(result.page.endedOn).toBeUndefined();
  });

  it('is where the flows left the tab, though a judge loads the spec page again before the picture', async () => {
    const result = await pass({ spec: spec('/cart', ['the total is right']), flows: endingAt('/done'), judge });
    // the control: the page was loaded again, and the picture is of that page
    expect([tab.loads.length, tab.at, result.page.endedOn]).toEqual([2, `${site.url}/cart`, `${site.url}/done`]);
  });
});

describe('an address that a flow step was not allowed to open', () => {
  it('is among the skipped paths of the pass, masked like the others', async () => {
    const refusing: FlowExecutor = {
      run: async (page, run) => {
        run.noteSkipped?.('/#/logout');
        run.noteSkipped?.('/account/9f8e7d6c5b4a39281706/delete');
        return flows('failed').run(page, run);
      },
    };

    const result = await runFlowPass(await input({ spec: spec('/cart'), guardDestructive: true, flows: refusing }));

    expect(result.page.skippedPaths).toEqual(['/#/logout', '/account/REDACTED/delete']);
  });
});

describe('the reset between two journeys', () => {
  const EMPTY = { cookies: [], origins: [] };
  /** Two journeys of one spec, the runs of them recorded, with what the browser does when it is reset. */
  async function pass(reset: (state: unknown) => Promise<void>, over: { load?: (url: string) => void; judge?: Judge; invariants?: string[] } = {}) {
    const ran: string[] = [];
    const executor: FlowExecutor = {
      run: async (page, run) => {
        ran.push(run.flow.id);
        return flows('passed').run(page, run);
      },
    };
    const two = twoFlows('/cart');
    const result = await runFlowPass(
      await input({
        spec: { ...two, frontmatter: { ...two.frontmatter, invariants: over.invariants ?? [] } } as Spec,
        flows: executor,
        browser: fakeBrowser(tab, { reset, ...(over.load ? { load: over.load } : {}) }),
        // the reset that never ends is raced by nothing, so the limit of it can be short
        timeouts: { settleMs: 0, readMs: 50 },
        ...(over.judge ? { judge: over.judge } : {}),
      }),
    );
    return { result, ran };
  }

  it('does not run the next journey beside a reset that is still going, and says why', async () => {
    const { result, ran } = await pass(() => new Promise<void>(() => undefined));
    expect(ran).toEqual(['buy']);
    expect(result.flows.map((flow) => [flow.flowId, flow.status, flow.error])).toEqual([
      ['buy', 'passed', undefined],
      ['pay', 'error', 'the flow did not run: the browser was not reset within 0.05 s'],
    ]);
    expect(result.warnings).toEqual(['the browser was not reset within 0.05 s, so no more is run or judged there for cart']);
    expect(result.findings.map((finding) => [finding.target, finding.gating])).toEqual([['flow:pay:0', true]]);
  });

  it('does not judge a page beside a reset that is still going', async () => {
    let judged = 0;
    const { result } = await pass(() => new Promise<void>(() => undefined), { invariants: ['the total is right'], judge: { judge: async () => (judged++, []) } });
    expect(judged).toBe(0);
    expect(result.warnings).toContain('judge skipped for cart: the browser was not reset within 0.05 s');
  });

  // with the document still open, a reset can hang on its databases and end every journey after it
  it('starts no reset when the tab cannot be left, says so, and goes on', async () => {
    const states: unknown[] = [];
    const { result, ran } = await pass(async (state) => void states.push(state), {
      load: (url) => {
        if (url === 'about:blank') throw new Error('page.goto: Timeout 50ms exceeded.\nCall log: ...');
      },
    });
    expect([states, ran]).toEqual([[], ['buy', 'pay']]);
    expect(result.warnings).toEqual(['flow pay of cart may see what the flow before it left in the browser: the tab could not be left: page.goto: Timeout 50ms exceeded.']);
  });

  it('goes on after a reset that failed, with a warning', async () => {
    const { result, ran } = await pass(async () => {
      throw new Error('setStorageState: Target closed');
    });
    expect(ran).toEqual(['buy', 'pay']);
    expect(result.warnings).toEqual(['flow pay of cart may see what the flow before it left in the browser: setStorageState: Target closed']);
  });

  it('is not made for a second attempt once one did not end, and the executor is told', async () => {
    const answers: unknown[] = [];
    let resets = 0;
    const executor: FlowExecutor = {
      run: async (page, run) => {
        answers.push(await run.restart?.(), await run.restart?.());
        return flows('failed').run(page, run);
      },
    };
    await runFlowPass(
      await input({
        spec: spec('/cart'),
        flows: executor,
        browser: fakeBrowser(tab, { reset: () => (resets++, new Promise<void>(() => undefined)) }),
        timeouts: { settleMs: 0, readMs: 50 },
      }),
    );
    expect([answers, resets]).toEqual([[false, false], 1]);
  });

  it('that does not end is said also when no journey follows', async () => {
    const executor: FlowExecutor = {
      run: async (page, run) => {
        await run.restart?.();
        return flows('failed').run(page, run);
      },
    };
    const result = await runFlowPass(
      await input({ spec: spec('/cart'), flows: executor, browser: fakeBrowser(tab, { reset: () => new Promise<void>(() => undefined) }), timeouts: { settleMs: 0, readMs: 50 } }),
    );
    expect(result.warnings).toEqual(['the browser was not reset within 0.05 s, so no more is run or judged there for cart']);
  });
});

describe('what a second attempt and the judge start from', () => {
  const EMPTY = { cookies: [], origins: [] };
  const SIGN_IN = '/saved/state.json';

  /** Two journeys, each asking for a second attempt, then the judge; what the browser was reset to, in order. */
  async function resets(over: Partial<FlowPassInput> = {}, holds?: () => Promise<unknown>) {
    const states: unknown[] = [];
    const given: unknown[] = [];
    const executor: FlowExecutor = {
      run: async (page, run) => {
        states.push(`${run.flow.id} starts`);
        given.push(await run.restart?.());
        return flows('passed').run(page, run);
      },
    };
    const two = twoFlows('/cart');
    const result = await runFlowPass(
      await input({
        spec: { ...two, frontmatter: { ...two.frontmatter, invariants: ['the total is right'] } } as Spec,
        flows: executor,
        judge: { judge: async () => (states.push('judged'), []) },
        browser: fakeBrowser(tab, { reset: async (state) => void states.push(state), ...(holds ? { holds } : {}) }),
        timeouts: { settleMs: 0 },
        ...over,
      }),
    );
    return { states, given, warnings: result.warnings };
  }

  it('is what the browser held before the first journey, and a clean start for a later one', async () => {
    const { states, given } = await resets();
    expect(states).toEqual(['buy starts', HELD, EMPTY, 'pay starts', EMPTY, HELD, 'judged']);
    expect(given).toEqual([true, true]);
  });

  // a sign-in whose token changes at each use would be refused when the saved one is put back
  it('is left as it is for a spec with a saved sign-in, which only a later journey gets back', async () => {
    const { states, given } = await resets({ storageState: SIGN_IN });
    expect(states).toEqual(['buy starts', SIGN_IN, 'pay starts', 'judged']);
    expect(given).toEqual([true, true]);
  });

  it('is left as it is when what the browser holds cannot be read, which is said', async () => {
    const { states, warnings } = await resets({}, async () => {
      throw new Error('browserContext.storageState: Target closed\nCall log: ...');
    });
    expect(states).toEqual(['buy starts', EMPTY, 'pay starts', EMPTY, 'judged']);
    expect(warnings).toEqual(['what the browser held before the first flow of cart could not be read, so a second attempt of it and the judged page start with what was left: browserContext.storageState: Target closed']);
  });
});

describe('a check that learned about the visitor', () => {
  /** The resets a listener check was told of over two journeys, with what leaving the tab does. */
  async function told(load?: (url: string) => void): Promise<number> {
    let count = 0;
    const check: CheckPlugin = {
      id: 'failed-requests',
      listener: true,
      create: () => ({ setup: async () => undefined, collect: async () => undefined, evaluate: async () => [], reset: () => void count++ }),
    };
    await runFlowPass(await input({ spec: twoFlows('/cart'), checks: [check], browser: fakeBrowser(tab, load ? { load } : {}), timeouts: { settleMs: 0 } }));
    return count;
  }

  it('is told when the browser was put back', async () => {
    expect(await told()).toBe(1);
  });

  it('is not told when nothing was put back', async () => {
    expect(
      await told((url) => {
        if (url === 'about:blank') throw new Error('page.goto: Timeout');
      }),
    ).toBe(0);
  });
});

describe('the picture of where the flows left a judged page', () => {
  it('is the one kept when the reload after the reset fails', async () => {
    const result = await runFlowPass(await input({ spec: spec('/cart', ['the total is right']), browser: fakeBrowser(tab, { load: failsOnReload(`${site.url}/cart`) }), flows: endingAt('/done'), judge, timeouts: { settleMs: 0 } }));
    expect([tab.pictured, result.page.screenshot]).toEqual([[`${site.url}/done`], 'screenshots/cart@1440.png']);
  });

  it('warns of nothing when it cannot be taken and the later one can', async () => {
    const shot = (n: number): void => {
      if (n === 1) throw new Error('page.screenshot: Timeout 10000ms exceeded.');
    };
    const result = await runFlowPass(await input({ spec: spec('/cart', ['the total is right']), browser: fakeBrowser(tab, { shot }), judge, timeouts: { settleMs: 0 } }));
    expect([tab.pictures, result.page.screenshot, result.warnings]).toEqual([2, 'screenshots/cart@1440.png', []]);
  });
});
