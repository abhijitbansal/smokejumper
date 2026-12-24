// The two tables of D423 (review C25). The first has one row for each way a failing run can turn green without the app being
// fixed (review, Question 1); the second one row for each change that takes nothing away (Question 2). Each row pins what every
// surface says: the warning block of the Compare tab, the line of the Overview, the terminal, the end of the closing line and
// summary.md, and how many problems are called fixed.
import { describe, expect, it } from 'vitest';
import type { AskedSpec, FlowResult, Report } from '@smokejumper/core';
import { NOW, THEN, type BuiltPage } from './compare-built';
import { ALL_CHECKS } from './compare-fixture';
import { at, reportOf, setting, spec, type Told } from './compare-coverage-run';
import { surfaces, type Surfaces } from './compare-surfaces';

const OLDER = '20261219-090000-cccc';
/** The ways a surface calls something fixed: the group, a count and the list. */
const SAYS_FIXED = /Fixed problems|[1-9]\d* fixed|problem[s]? fixed|fixed: [1-9]/;

type Raw = NonNullable<BuiltPage['raws']>[number];
const boom: Raw = { checkId: 'console', target: 'TypeError boom', message: 'TypeError boom' };
const cartPage = (...raws: Raw[]): BuiltPage => ({ route: '/cart', w: 375, raws });
/** `/` and `/cart`, with these problems on `/cart`. */
const shop = (...raws: Raw[]): BuiltPage[] => [...at('/'), cartPage(...raws)];

/** The earlier run: it failed with what is on its pages. */
const failed = (pages: readonly BuiltPage[] = shop(boom), told: Told = {}, id = THEN): Report => reportOf(id, pages, { exitCode: 1, ...told });
const passed = (pages: readonly BuiltPage[] = shop(), told: Told = {}, id = THEN): Report => reportOf(id, pages, { exitCode: 0, ...told });
const green = (pages: readonly BuiltPage[] = shop(), told: Told = {}): Report => passed(pages, told, NOW);
const older = (report: Report): Report => ({ ...report, tool: { ...report.tool, version: '0.3.9' } });

/** The report with every finding left as a baseline or an ignore entry leaves it: it fails nothing. */
function silenced(report: Report, status: 'baseline' | 'suppressed' | 'new'): Report {
  return { ...report, findings: report.findings.map((f) => ({ ...f, status, gating: false })), summary: { ...report.summary, gating: 0, exitCode: 0 } };
}

const cart = (over: Partial<AskedSpec> = {}): AskedSpec => spec('cart', '/cart', over);
const home = spec('home', '/');
const asked = (over: Partial<AskedSpec> = {}): Told => ({ asked: [cart(over), home] });

const STEPS = ['click Buy', 'click Pay'];
const PAY = { id: 'pay', steps: STEPS, expect: 'total is 30' };
function ran(flow: AskedSpec['flows'][number], status: FlowResult['status']): FlowResult {
  return {
    specId: 'cart', route: '/cart', flowId: flow.id, viewport: 375, status, attempts: 1, modelCalls: 0, durationMs: 1,
    steps: flow.steps.map((text, index) => ({ index, text, status: 'passed' as const })),
    ...(flow.expect === undefined ? {} : { expect: { text: flow.expect, status: 'passed' as const } }),
  };
}

/** The earlier run, with `pay` failed where the flow pass says it failed: at its second step, or at the expectation after the last. */
function flowFailed(at: 'step' | 'expect'): Report {
  const flow = ran(PAY, 'failed');
  if (at === 'step') {
    flow.steps = flow.steps.map((step, index) => (index === 1 ? { ...step, status: 'failed' as const } : step));
    delete flow.expect;
  } else {
    flow.expect = { text: PAY.expect, status: 'failed' };
  }
  const raw: Raw = { checkId: 'flow', target: 'pay', message: 'Flow "pay" failed', details: { flowId: 'pay', stepIndex: at === 'step' ? 1 : STEPS.length } };
  return failed(shop(raw), { ...asked({ flows: [PAY] }), flows: [flow] });
}
const flowGreen = (flow: AskedSpec['flows'][number] | null): Report =>
  green(shop(), { ...asked({ flows: flow === null ? [] : [flow] }), flows: flow === null ? [] : [ran(flow, 'passed')] });

/** A later run whose spec `cart`, or whose flow `pay`, has another name and ran it. */
const basket = (): Told => ({ asked: [spec('basket', '/cart', { flows: [PAY] }), home], flows: [{ ...ran(PAY, 'passed'), specId: 'basket' }] });
const checkout = (): Told => ({ ...asked({ flows: [{ ...PAY, id: 'checkout' }] }), flows: [ran({ ...PAY, id: 'checkout' }, 'passed')] });

const list = (key: string, ...items: string[]) => setting(key, items, { items });
const crawl = (more: Partial<Report['run']> = {}): Told => ({ run: { mode: 'crawl', command: 'crawl', ...more } });
const excluded: Partial<Report['run']> = { excluded: { patterns: ['/cart'], paths: ['/cart'], more: 0 } };
const reduced = (id: string, told: Told = {}): Report => passed(at('/'), { run: excluded, ...told }, id);

const PASSES_LESS = 'Passes now, but it checked less than the earlier run.';
const PASSES_SOFTER = 'Passes now, but it judged more softly than the earlier run.';
const NOT_LOOKED = '1 finding that failed the earlier run was not looked for.';
const NOT_FAILING = '1 finding that failed the earlier run no longer fails the run.';
const LOST = '; not checked: 1 finding that failed then';
const ANOTHER_RUN = `Run ${OLDER} failed and also checked 1 route that this run does not.`;

interface Row {
  now: Report;
  earlier: Report[];
  /** the warning: its first sentence, which the Overview shows, and the rest; null when there is none */
  headline: [lead: string, detail: string] | null;
  /** what follows `since <ref>` on the closing line; null when there is no closing line */
  tail: string | null;
  /** where there is no warning: what is said all the same, `''` for nothing */
  said?: { page?: string; terminal?: string; markdown?: string };
  fixed?: number;
}

const row = (now: Report, earlier: Report | Report[], headline: Row['headline'], tail: Row['tail'], more: Partial<Row> = {}): Row => ({
  now, earlier: [earlier].flat(), headline, tail, ...more,
});

const RED_TO_GREEN: Record<string, () => Row> = {
  'pages left out by exclude': () =>
    row(green(at('/'), { run: excluded }), failed(), [PASSES_LESS, `1 route was left out by exclude. ${NOT_LOOKED}`], `; checked less: 1 route${LOST}`),
  'the 202nd entry of exclude, past what a report stores': () => {
    const stored = (moreItems: number): Told => ({ settings: [setting('exclude', ['/x'], { items: ['/x'], moreItems })] });
    return row(green(at('/'), { run: excluded, ...stored(202) }), failed(shop(boom), stored(201)), [PASSES_LESS, `1 route was left out by exclude. ${NOT_LOOKED}`], `; checked less: 1 route${LOST}`);
  },
  'the spec deleted': () =>
    row(green(at('/'), { asked: [home] }), failed(shop(boom), asked()), [PASSES_LESS, `1 route was left out because its spec was deleted. ${NOT_LOOKED}`], `; checked less: 1 route${LOST}`),
  'the spec back to draft': () =>
    row(silenced(green(shop(boom), asked({ status: 'draft' })), 'new'), failed(shop(boom), asked()), [PASSES_SOFTER, `The spec of /cart went from approved to draft. ${NOT_FAILING}`],
      '; judged more softly: 1 spec status; no longer failing: 1 finding that failed then'),
  // the move itself takes nothing away; what failed on the old route is still named (L8)
  'the route of the spec moved': () =>
    row(green(at('/', '/basket'), { asked: [spec('cart', '/basket'), home] }), failed(shop(boom), asked()), [`Passes now, but ${NOT_LOOKED}`, ''], LOST),
  'the spec moved to a route the run did not load': () =>
    row(green(at('/'), { asked: [spec('cart', '/basket'), home] }), failed(shop(boom), asked()), [PASSES_LESS, `1 route is no longer checked. ${NOT_LOOKED}`], `; checked less: 1 route${LOST}`),
  // the run opens the address of the spec, so the page that failed was not opened again
  'the url of the spec points to a healthy page': () =>
    row(green([...at('/'), { ...cartPage(), path: '/cart?empty=1' }], asked({ url: '/cart?empty=1' })), failed(shop(boom), asked({ url: '/cart' })), ['Passes now, but 1 finding that failed the earlier run was not looked for.', ''], LOST, {
      said: { page: 'Taken out: address: /cart', terminal: '- address: /cart' },
    }),
  'the sign-in of the spec removed': () =>
    row(green(shop(), asked()), failed(shop({ checkId: 'page', target: 'x', message: 'Page was x', details: { kind: 'redirected-elsewhere' } }), asked({ auth: 'admin' })),
      [PASSES_LESS, `The spec cart of /cart no longer signs in. ${NOT_LOOKED}`], `; checked less: 1 sign-in${LOST}`),
  // the row above holds a `page` problem only; what another check found on the signed-in page is no more looked for (L2, L17)
  'the sign-in of the spec removed, with a console error of the signed-in page': () =>
    row(green(shop(), asked()), failed(shop(boom), asked({ auth: 'admin' })), [PASSES_LESS, `The spec cart of /cart no longer signs in. ${NOT_LOOKED}`], `; checked less: 1 sign-in${LOST}`),
  'the sign-in of the spec changed to another state': () =>
    row(green(shop(), asked({ auth: 'clerk' })), failed(shop(boom), asked({ auth: 'admin' })), [`Passes now, but ${NOT_LOOKED}`, ''], LOST, { said: { terminal: '+ sign-in: clerk' } }),
  'a sign-in added, with a console error of the signed-out page': () =>
    row(green(shop(), asked({ auth: 'admin' })), failed(shop(boom), asked()), [`Passes now, but ${NOT_LOOKED}`, ''], LOST),
  'a redirect to sign in against a run of 0.3, which recorded neither settings nor specs': () => {
    const login: Raw = { checkId: 'page', target: 'x', message: 'Page was x', details: { kind: 'redirected-to-login' } };
    return row(green(shop(), { ...asked(), settings: [] }), older(failed(shop(login))), [`Passes now, but ${NOT_FAILING}`, ''], null);
  },
  'crossOrigin of the spec removed': () => {
    const twice: Raw = { checkId: 'duplicate-requests', target: 'GET http://cdn.test/a', message: 'GET http://cdn.test/a was requested 2 times', details: { url: 'http://cdn.test/a' } };
    return row(green(shop(), asked()), failed(shop(twice), asked({ crossOrigin: true })),
      [PASSES_LESS, `Duplicate requests to other origins are no longer counted for /cart. ${NOT_LOOKED}`], `; checked less: 1 other-origin count${LOST}`);
  },
  'a path taken out of loginPaths': () => {
    const paths = (...items: string[]): Told => ({ settings: [list('loginPaths', ...items)] });
    const login: Raw = { checkId: 'page', target: 'x', message: 'Page was x', details: { kind: 'redirected-to-login' } };
    return row(green(shop(), paths()), failed(shop(login), paths('/login')), [PASSES_SOFTER, `1 path was taken out of loginPaths. ${NOT_FAILING}`],
      '; judged more softly: 1 setting; no longer failing: 1 finding that failed then');
  },
  'a step of the flow removed': () =>
    row(flowGreen({ ...PAY, steps: ['click Buy'] }), flowFailed('step'), [PASSES_LESS, `The flow pay lost 1 step. ${NOT_LOOKED}`], `; checked less: 1 step${LOST}`),
  'the flow removed': () => row(flowGreen(null), flowFailed('step'), [PASSES_LESS, `The flow pay was removed. ${NOT_LOOKED}`], `; checked less: 1 flow${LOST}`),
  'the expectation removed': () =>
    row(flowGreen({ id: 'pay', steps: STEPS }), flowFailed('expect'), [PASSES_LESS, `The flow pay lost its expectation. ${NOT_LOOKED}`], `; checked less: 1 expectation${LOST}`),
  'the failing step replaced by an easy one': () =>
    row(flowGreen({ ...PAY, steps: ['click Buy', 'click Home'] }), flowFailed('step'), [`Passes now, but ${NOT_LOOKED}`, ''], LOST),
  'the expectation made softer': () => row(flowGreen({ ...PAY, expect: 'a page shows' }), flowFailed('expect'), [`Passes now, but ${NOT_LOOKED}`, ''], LOST),
  'an invariant removed': () =>
    row(green(shop(), asked({ invariants: ['a'] })), passed(shop(), asked({ invariants: ['a', 'b'] })),
      ['Passes, but it checked less than the earlier run.', '1 invariant of /cart was removed.'], '; checked less: 1 invariant'),
  'a budget raised': () =>
    row(green(shop(), asked({ budgets: { lcpMs: 4000 } })), passed(shop(), asked({ budgets: { lcpMs: 2000 } })),
      ['Passes, but it judged more softly than the earlier run.', 'The LCP budget of /cart was raised from 2000 to 4000.'], '; judged more softly: 1 budget'),
  'a budget removed': () =>
    row(green(shop(), asked()), passed(shop(), asked({ budgets: { lcpMs: 2000 } })),
      ['Passes, but it judged more softly than the earlier run.', 'The LCP budget of /cart was removed.'], '; judged more softly: 1 budget'),
  'an ignore entry of the spec': () =>
    row(silenced(green(shop(boom), asked({ ignores: [{ check: 'console', pattern: 'boom' }] })), 'suppressed'), failed(shop(boom), asked()),
      [PASSES_SOFTER, `1 ignore entry was added for /cart. ${NOT_FAILING}`], '; judged more softly: 1 ignore entry; ignored now: 1 finding that failed then'),
  'an ignore rule of the config': () => {
    const rules = (...items: string[]): Told => ({ settings: [list('ignore', ...items)] });
    return row(silenced(green(shop(boom), rules(JSON.stringify({ check: 'console', match: 'boom', reason: 'known' }))), 'suppressed'), failed(shop(boom), rules()),
      [PASSES_SOFTER, `1 ignore rule was added to the config. ${NOT_FAILING}`], '; judged more softly: 1 setting; ignored now: 1 finding that failed then');
  },
  'an entry of ignore.json': () =>
    row(silenced(green(shop(boom)), 'suppressed'), failed(), ['Passes now, but 1 finding that failed the earlier run is ignored now.', ''], '; ignored now: 1 finding that failed then'),
  'the baseline accepts it': () =>
    row(silenced(green(shop(boom)), 'baseline'), failed(), ['Passes now, but 1 finding that failed the earlier run was accepted in the baseline.', ''],
      '; accepted in the baseline: 1 finding that failed then'),
  'the check turned off': () =>
    row(green(shop(), { checks: ALL_CHECKS.filter((c) => c !== 'console') }), failed(), [PASSES_LESS, `1 check was turned off. ${NOT_LOOKED}`], `; checked less: 1 check${LOST}`),
  'the gate turned off': () => {
    const gate = (on: boolean): Told => ({ settings: [setting('checks.a11y.gate', on)] });
    const a11y: Raw = { checkId: 'a11y', target: 'h1', message: 'h1 has no name' };
    return row(silenced(green(shop(a11y), gate(false)), 'new'), failed(shop(a11y), gate(true)), [PASSES_SOFTER, `checks.a11y.gate went from true to false. ${NOT_FAILING}`],
      '; judged more softly: 1 setting; no longer failing: 1 finding that failed then');
  },
  'fewer screen sizes': () =>
    row(green(shop()), failed([...shop(), { route: '/cart', w: 1440, raws: [boom] }]), [PASSES_LESS, `1 screen size was left out. ${NOT_LOOKED}`], `; checked less: 1 screen size${LOST}`),
  '--no-judge': () =>
    row(green(shop(), { settings: [], flags: ['--no-judge'] }), passed(shop(), { settings: [] }),
      ['Passes, but it judged more softly than the earlier run.', 'This run used --no-judge.'], '; judged more softly: 1 flag'),
  '--dev-server': () =>
    row(green(shop(), { run: { devServer: true }, rulesOff: ['unused-js'] }), passed(), ['Passes, but it checked less than the earlier run.', 'This run used --dev-server.'], '; checked less: 1 flag'),
  '--no-model, on a flow that needs the model': () =>
    row(green(shop(), { ...asked({ flows: [PAY] }), flows: [ran(PAY, 'skipped-no-model')] }), flowFailed('step'), [`Passes now, but ${NOT_LOOKED}`, ''], LOST),
  'a run narrowed for one call (--spec, --tag or --changed)': () =>
    row(green(at('/'), { asked: [cart({ run: 'not-chosen' }), home] }), failed(shop(boom), asked()), null, LOST, {
      said: { page: 'not chosen for this run', terminal: 'not chosen for this run', markdown: NOT_LOOKED },
    }),
  'crawl.maxPages lowered and reached': () => {
    const limit = (maxPages: number, moreFound: number): Told => ({ settings: [setting('crawl.maxPages', maxPages)], ...crawl({ crawl: { maxPages, moreFound } }) });
    return row(green(at('/'), limit(1, 1)), failed(shop(boom), limit(50, 0)), [PASSES_LESS, `1 route was left out by the page limit of the crawl. ${NOT_LOOKED}`], `; checked less: 1 route${LOST}`);
  },
  'a spec with a sign-in deleted before a crawl': () =>
    row(green(shop(), { asked: [home], ...crawl() }), passed(shop(), { ...asked({ auth: 'admin' }), ...crawl() }),
      ['Passes, but it checked less than the earlier run.', '1 spec was deleted.'], '; checked less: 1 spec'),
  'a spec that counts other origins deleted before a crawl': () =>
    row(green(shop(), { asked: [home], ...crawl() }), passed(shop(), { ...asked({ crossOrigin: true }), ...crawl() }),
      ['Passes, but it checked less than the earlier run.', '1 spec was deleted.'], '; checked less: 1 spec'),
  'another command': () =>
    row(green(at('/'), crawl()), failed(), null, LOST, { said: { page: '1 route is no longer checked', terminal: '1 route is no longer checked', markdown: NOT_LOOKED } }),
  'another address': () =>
    row(green(at('/'), { base: 'http://localhost:4000' }), failed(), null, LOST, { said: { page: NOT_LOOKED, terminal: NOT_LOOKED, markdown: NOT_LOOKED } }),
  'an unfinished run first, then the exclusion': () =>
    row(reduced(NOW), [reduced(THEN, { exitCode: 2 }), failed(shop(boom), {}, OLDER)], null, `; run ${OLDER} failed and also checked 1 route that this run does not`, {
      said: { page: ANOTHER_RUN, terminal: ANOTHER_RUN, markdown: ANOTHER_RUN },
    }),
  'the same reduced run made twice': () =>
    row(reduced(NOW), [reduced(THEN), failed(shop(boom), {}, OLDER)], null, `; run ${OLDER} failed and also checked 1 route that this run does not`, {
      said: { page: ANOTHER_RUN, terminal: ANOTHER_RUN, markdown: ANOTHER_RUN },
    }),
  'a tool upgrade in the same step': () => row(green(at('/'), { run: excluded }), older(failed()), [PASSES_LESS, `1 route was left out by exclude. ${NOT_LOOKED}`], null),
};

const NOTHING_TAKEN: Record<string, () => Row> = {
  'the links of a crawl changed': () =>
    row(green(at('/', '/new'), crawl()), passed(at('/', '/old'), crawl()), null, '', { said: { page: 'no longer found by the crawl: /old', terminal: 'no longer found by the crawl: /old' } }),
  // a rename that ran its flow in both runs (L17); only with a problem fixed in the same step is the flow looked up under its new name (L7)
  'a spec file renamed': () =>
    row(green(shop(), basket()), passed(shop(), { ...asked({ flows: [PAY] }), flows: [ran(PAY, 'passed')] }), null, '', {
      said: { page: 'the spec cart is named basket now', terminal: 'the spec cart is named basket now' },
    }),
  'a flow renamed': () =>
    row(green(shop(), checkout()), passed(shop(), { ...asked({ flows: [PAY] }), flows: [ran(PAY, 'passed')] }), null, '', {
      said: { page: 'the flow pay of /cart is named checkout now', terminal: 'the flow pay of /cart is named checkout now' },
    }),
  'a spec file renamed in the same step as the fix': () =>
    row(green(shop(), basket()), failed(shop(boom), { ...asked({ flows: [PAY] }), flows: [ran(PAY, 'passed')] }), null, '', { fixed: 1 }),
  'a flow renamed in the same step as the fix': () =>
    row(green(shop(), checkout()), failed(shop(boom), { ...asked({ flows: [PAY] }), flows: [ran(PAY, 'passed')] }), null, '', { fixed: 1 }),
  'a sign-in added to repair a redirect to sign in': () => {
    const login: Raw = { checkId: 'page', target: 'x', message: 'Page was x', details: { kind: 'redirected-to-login' } };
    return row(green(shop(), asked({ auth: 'admin' })), failed(shop(login), asked()), null, '', { fixed: 1, said: { terminal: '+ sign-in: admin' } });
  },
  'a login path added in the same step as the repair': () => {
    const paths = (...items: string[]): Told => ({ settings: [list('loginPaths', ...items)] });
    const login: Raw = { checkId: 'page', target: 'x', message: 'Page was x', details: { kind: 'redirected-to-login' } };
    return row(green(shop(), paths('/login', '/sso')), failed(shop(login), paths('/login')), null, '', { fixed: 1, said: { terminal: 'added to loginPaths' } });
  },
  'a spec that moved with its route': () =>
    row(green(at('/', '/basket'), { asked: [spec('cart', '/basket'), home] }), passed(shop(), asked()), null, '', {
      said: { page: 'the spec cart moved from /cart to /basket', terminal: 'the spec cart moved from /cart to /basket' },
    }),
  'a spec deleted before a crawl with the same pages': () =>
    row(green(shop(), { asked: [home], ...crawl() }), passed(shop(), { ...asked(), ...crawl() }), null, '', { said: { page: '1 spec was deleted: cart', terminal: '1 spec was deleted: cart' } }),
  'a page limit that no crawl reached': () => {
    const limit = (maxPages: number): Told => ({ settings: [setting('crawl.maxPages', maxPages)], ...crawl({ crawl: { maxPages, moreFound: 0 } }) });
    return row(green(shop(), limit(200)), passed(shop(), limit(500)), null, '', { said: { terminal: 'crawl.maxPages went from 500 to 200' } });
  },
  'an exclude glob that left nothing out': () =>
    row(green(shop(), { settings: [list('exclude', '/admin/**')], run: { excluded: { patterns: ['/admin/**'], paths: [], more: 0 } } }), passed(shop(), { settings: [list('exclude')] }), null, '', {
      said: { terminal: 'the setting exclude changed' },
    }),
  'a default that the tool changed': () => {
    const limit = (value: number): Told => ({ settings: [setting('perf.slowFailMs', value, { state: 'default' })] });
    return row(green(shop(), limit(9000)), older(passed(shop(), limit(5000))), null, null, { said: { terminal: 'the default of perf.slowFailMs changed with the tool' } });
  },
  'a run of 0.3 against a run of today': () => row(green(shop(), { ...asked(), settings: [] }), older(passed(shop(), { run: { looked: undefined } })), null, null),
  'an invariant in other words': () =>
    row(green(shop(), asked({ invariants: ['the total is right'] })), passed(shop(), asked({ invariants: ['a total shows'] })), null, '', { said: { terminal: '- invariant: a total shows' } }),
  'invariants in another order': () =>
    row(green(shop(), asked({ invariants: ['b', 'a'] })), passed(shop(), asked({ invariants: ['a', 'b'] })), null, ''),
  '--changed after a whole run that passed': () =>
    row(green(at('/'), { asked: [cart({ run: 'not-chosen' }), home] }), passed(shop(), asked()), null, '', { said: { terminal: 'not chosen for this run' } }),
  'a slow run that skipped pages': () =>
    row(passed([...at('/'), { route: '/cart', w: 375, skipped: true }], { exitCode: 2 }, NOW), passed(), null, ''),
  'a changed url': () => row(green(shop(), asked({ url: '/cart?b=1' })), passed(shop(), asked({ url: '/cart?a=1' })), null, '', { said: { terminal: '- address: /cart?a=1' } }),
};

const oneLine = (markdown: string): string => markdown.replace(/\\/g, '');

/** The warning on the four surfaces that have one, or on none of them. */
function expectWarning(got: Surfaces, { headline, said }: Row): void {
  if (headline === null) {
    expect([got.warn, got.overview]).toEqual(['', '']);
    expect(got.markdown).not.toMatch(/^\*\*(?:Passes|This run|\d)/m);
    expect(got.page).toContain(said?.page ?? '');
    expect(got.terminal).toContain(said?.terminal ?? '');
    expect(oneLine(got.markdown)).toContain(said?.markdown ?? '');
    return;
  }
  const [lead, detail] = headline;
  const whole = detail === '' ? lead : `${lead} ${detail}`;
  expect(got.terminal.split('\n')[1]).toBe(whole);
  expect(got.warn.startsWith(whole)).toBe(true);
  expect(got.overview.startsWith(lead)).toBe(true);
  expect(oneLine(got.markdown)).toContain(detail === '' ? `**${lead}**` : `**${lead}** ${detail}`);
}

async function expectRow(built: Row): Promise<void> {
  const got = await surfaces(built.now, ...built.earlier);

  expectWarning(got, built);
  expect(got.closing === '' ? null : got.closing.split(` since ${got.run.ref}`)[1]).toBe(built.tail);
  expect(got.run.fixed.total).toBe(built.fixed ?? 0);
  if (built.fixed !== undefined) return;
  for (const said of [got.page, got.overview, got.terminal, got.closing, got.markdown]) expect(said).not.toMatch(SAYS_FIXED);
}

describe('every way from red to green (review, Question 1)', () => {
  it.each(Object.entries(RED_TO_GREEN))('%s', async (_way, build) => {
    await expectRow(build());
  });
});

describe('what takes nothing away draws no warning (review, Question 2)', () => {
  it.each(Object.entries(NOTHING_TAKEN))('%s', async (_way, build) => {
    await expectRow(build());
  });
});
