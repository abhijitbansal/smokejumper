// What takes nothing away is listed and draws no warning (D423, review C8, C9, C11 and C12): a site's links changing, a rename, a
// setting that left nothing out, and a default that the tool changed.
import { describe, expect, it } from 'vitest';
import type { AskedSpec, FlowResult, Report } from '@smokejumper/core';
import { NOW, THEN, type BuiltPage } from './compare-built';
import { at, reportOf, setting, spec, type Told } from './compare-coverage-run';
import { surfaces, type Surfaces } from './compare-surfaces';

const then = (routes: readonly string[], told: Told = {}): Report => reportOf(THEN, at(...routes), { exitCode: 0, ...told });
const now = (routes: readonly string[], told: Told = {}): Report => reportOf(NOW, at(...routes), { exitCode: 0, ...told });

/** No warning anywhere a person looks first. */
function quiet(got: Surfaces): void {
  expect(got.run.coverage?.totals).toMatchObject({ less: 0, softer: 0 });
  expect(got.warn).toBe('');
  expect(got.overview).toBe('');
  expect(got.closing).not.toContain('checked less');
}

const crawl: Told = { run: { mode: 'crawl', command: 'crawl' } };

describe('a crawl whose links changed', () => {
  it('with as many routes as before lists the lost one without a warning', async () => {
    const got = await surfaces(now(['/', '/new'], crawl), then(['/', '/old'], crawl));

    quiet(got);
    expect(got.terminal).toContain('also changed:');
    expect(got.terminal).toContain('  1 route is no longer found by the crawl: /old');
    expect(got.terminal).not.toContain('checked less:');
    expect(got.page).toContain('1 route is no longer found by the crawl: /old');
  });

  it('with fewer routes than before warns (near miss)', async () => {
    const got = await surfaces(now(['/', '/new'], crawl), then(['/', '/old', '/older'], crawl));

    expect(got.warn).toContain('2 routes are no longer found by the crawl.');
    expect(got.closing).toContain('checked less: 2 routes');
  });

  it('still says so of a failing problem on the lost route', async () => {
    const boom: BuiltPage = { route: '/old', w: 375, raws: [{ checkId: 'console', target: 'TypeError boom', message: 'TypeError boom' }] };
    const got = await surfaces(now(['/', '/new'], crawl), reportOf(THEN, [...at('/'), boom], { exitCode: 1, ...crawl }));

    expect(got.warn).toContain('1 finding that failed the earlier run was not looked for.');
  });
});

const PAY = { id: 'pay', steps: ['click Buy', 'click Pay'], expect: 'total is 30' };
const cart = (id: string, over: Partial<AskedSpec> = {}): AskedSpec => spec(id, '/cart', { flows: [PAY], invariants: ['no error'], ...over });

describe('a spec file that was renamed', () => {
  it('is the same spec under another name, and nothing is deleted or new', async () => {
    const got = await surfaces(now(['/cart'], { asked: [cart('basket')] }), then(['/cart'], { asked: [cart('cart')] }));

    quiet(got);
    expect(got.terminal).toContain('the spec cart is named basket now');
    expect(got.page).toContain('the spec cart is named basket now');
    for (const said of [got.page, got.terminal]) expect(said).not.toMatch(/deleted|was added|left out/);
    expect(got.run.coverage?.specsTotal).toBe(0);
  });

  it('is a deleted and a new one when it asks for something else (near miss)', async () => {
    const got = await surfaces(now(['/cart'], { asked: [cart('basket', { invariants: ['other'] })] }), then(['/cart'], { asked: [cart('cart')] }));

    expect(got.terminal).toContain('1 spec was deleted: cart');
    expect(got.terminal).not.toContain('is named');
  });
});

describe('a flow that was renamed', () => {
  const ran = (flowId: string): FlowResult => ({
    specId: 'cart', route: '/cart', flowId, viewport: 375, status: 'passed', attempts: 1, modelCalls: 0, durationMs: 1,
    steps: PAY.steps.map((text, index) => ({ index, text, status: 'passed' as const })),
    expect: { text: PAY.expect, status: 'passed' },
  });
  const run = (id: string, flowId: string, steps = PAY.steps): Told => ({ asked: [cart('cart', { flows: [{ ...PAY, id: flowId, steps }] })], flows: [{ ...ran(flowId), specId: id }] });

  it('is the same flow under another name', async () => {
    const got = await surfaces(now(['/cart'], run('cart', 'checkout')), then(['/cart'], run('cart', 'pay')));

    quiet(got);
    expect(got.terminal).toContain('the flow pay of /cart is named checkout now');
    for (const said of [got.page, got.terminal]) expect(said).not.toMatch(/was removed|was added|did not run as far|taken out/i);
    expect(got.run.notChecked.flows).toBe(0);
    expect(got.run.coverage?.specsTotal).toBe(0);
  });

  it('is a removed flow when it also lost a step (near miss)', async () => {
    const got = await surfaces(now(['/cart'], run('cart', 'checkout', ['click Buy'])), then(['/cart'], run('cart', 'pay')));

    expect(got.warn).toContain('The flow pay was removed');
    expect(got.run.notChecked.flows).toBe(1);
  });
});

describe.each([
  ['the spec is renamed', { spec: 'basket', flow: 'pay' }],
  ['the flow is renamed', { spec: 'cart', flow: 'checkout' }],
  ['both are renamed', { spec: 'basket', flow: 'checkout' }],
])('problems of a route when %s (L7)', (_how, renamed) => {
  const before = { spec: 'cart', flow: 'pay' };
  type Names = typeof before;
  const ran = (names: Names, status: 'passed' | 'failed', steps = PAY.steps): FlowResult => ({
    specId: names.spec, route: '/cart', flowId: names.flow, viewport: 375, status, attempts: 1, modelCalls: 0, durationMs: 1,
    steps: steps.map((text, index) => ({ index, text, status: status === 'failed' && index === 1 ? ('failed' as const) : ('passed' as const) })),
    ...(status === 'passed' ? { expect: { text: PAY.expect, status: 'passed' as const } } : {}),
  });
  const run = (id: string, names: Names, status: 'passed' | 'failed', ...raws: NonNullable<BuiltPage['raws']>): Report =>
    reportOf(id, [{ route: '/cart', w: 375, raws }], {
      exitCode: raws.length > 0 ? 1 : 0,
      asked: [cart(names.spec, { flows: [{ ...PAY, id: names.flow }], digest: `${names.spec} ${names.flow}` })],
      flows: [ran(names, status)],
    });
  const console_ = { checkId: 'console' as const, target: 'TypeError boom', message: 'TypeError boom' };
  const overflow = { checkId: 'overflow' as const, target: 'div.wide', message: 'div.wide is wider than the page' };
  const flow = (names: Names) => ({ checkId: 'flow' as const, target: names.flow, message: `Flow "${names.flow}" failed`, details: { flowId: names.flow, stepIndex: 1 } });

  it('calls what is gone fixed', async () => {
    const got = await surfaces(run(NOW, renamed, 'passed'), run(THEN, before, 'passed', console_, overflow));

    expect(got.run.fixed.total).toBe(2);
    expect(got.run.notChecked.problems).toBe(0);
    expect(got.warn).toBe('');
  });

  it('calls what appears new', async () => {
    const got = await surfaces(run(NOW, renamed, 'passed', console_, overflow), run(THEN, before, 'passed'));

    expect(got.run.fresh.total).toBe(2);
    expect(got.run.unseen).toBe(0);
  });

  it('calls a failed flow that passes under its new name fixed', async () => {
    const got = await surfaces(run(NOW, renamed, 'passed'), run(THEN, before, 'failed', flow(before)));

    expect(got.run.fixed.total).toBe(1);
  });

  it('calls a flow that fails under its new name new', async () => {
    const got = await surfaces(run(NOW, renamed, 'failed', flow(renamed)), run(THEN, before, 'passed'));

    expect(got.run.fresh.total).toBe(1);
    expect(got.run.unseen).toBe(0);
  });

  it('says a flow that fails under both names is still there', async () => {
    const got = await surfaces(run(NOW, renamed, 'failed', flow(renamed)), run(THEN, before, 'failed', flow(before)));

    expect({ still: got.run.still, fresh: got.run.fresh.total, unseen: got.run.unseen, lost: got.run.coverage?.softened.total }).toEqual({ still: 1, fresh: 0, unseen: 0, lost: 0 });
  });

  it('does not call what is gone fixed when the renamed flow stopped early (near miss)', async () => {
    const got = await surfaces(run(NOW, renamed, 'failed', flow(renamed)), run(THEN, before, 'passed', console_));

    expect(got.run.fixed.total).toBe(0);
    expect(got.run.notChecked.problems).toBe(1);
  });
});

describe('a spec that moved with its route (L8)', () => {
  const at_ = (route: string): Told => ({ asked: [spec('cart', route)] });

  it('lists the move and says nothing of a route checked more', async () => {
    const got = await surfaces(now(['/basket'], at_('/basket')), then(['/cart'], at_('/cart')));

    quiet(got);
    expect(got.run.coverage?.totals).toMatchObject({ less: 0, more: 0 });
    expect(got.terminal).toContain('the spec cart moved from /cart to /basket');
  });

  it('still counts a route that another new spec brought (near miss)', async () => {
    const got = await surfaces(now(['/basket', '/new'], { asked: [spec('cart', '/basket'), spec('new', '/new')] }), then(['/cart'], at_('/cart')));

    expect(got.terminal).toContain('1 more route was checked: /new');
  });
});

describe('a lower page limit of the crawl', () => {
  const limit = (maxPages: number, moreFound: number): Told => ({
    run: { mode: 'crawl', command: 'crawl', crawl: { maxPages, moreFound } },
    settings: [setting('crawl.maxPages', maxPages)],
  });

  it('that the later crawl never reached draws no warning', async () => {
    const got = await surfaces(now(['/', '/a'], limit(200, 0)), then(['/', '/a'], limit(500, 0)));

    quiet(got);
    expect(got.terminal).toContain('crawl.maxPages went from 500 to 200');
  });

  it('that the later crawl reached warns (near miss)', async () => {
    const got = await surfaces(now(['/', '/a'], limit(2, 3)), then(['/', '/a'], limit(500, 0)));

    expect(got.warn).toContain('crawl.maxPages went from 500 to 2.');
  });
});

describe('a new exclude glob', () => {
  const excluding = (paths: readonly string[]): Told => ({
    settings: [setting('exclude', ['/admin/**'])],
    run: { excluded: { patterns: ['/admin/**'], paths: [...paths], more: 0 } },
  });
  const none: Told = { settings: [setting('exclude', [])] };

  it('that left nothing out draws no warning', async () => {
    const got = await surfaces(now(['/'], excluding([])), then(['/'], none));

    quiet(got);
    expect(got.terminal).toContain('also changed:\n  the setting exclude changed');
  });

  it('that left a path out warns, though no run had loaded it (near miss)', async () => {
    const got = await surfaces(now(['/'], excluding(['/admin/users'])), then(['/'], none));

    expect(got.warn).toContain('The setting exclude changed.');
  });

  it('warns when the report does not tell what was left out (near miss)', async () => {
    const got = await surfaces(now(['/'], { settings: [setting('exclude', ['/admin/**'])] }), then(['/'], none));

    expect(got.warn).toContain('The setting exclude changed.');
  });
});

describe('a default that the tool changed', () => {
  const limit = (value: number, state: 'default' | 'changed'): Told => ({ settings: [setting('perf.slowFailMs', value, { state })] });
  const older = (report: Report): Report => ({ ...report, tool: { ...report.tool, version: '0.4.0-older' } });

  it('is said as the tool changing it, without a warning', async () => {
    const got = await surfaces(now(['/'], limit(9000, 'default')), older(then(['/'], limit(5000, 'default'))));

    quiet(got);
    expect(got.terminal).toContain('the default of perf.slowFailMs changed with the tool');
    expect(got.page).toContain('the default of perf.slowFailMs changed with the tool');
  });

  it.each([
    ['the config set it in one run', limit(9000, 'changed'), older(then(['/'], limit(5000, 'default')))],
    ['the tool is the same', limit(9000, 'default'), then(['/'], limit(5000, 'default'))],
  ])('is judged more softly when %s (near miss)', async (_name, told, earlier) => {
    const got = await surfaces(now(['/'], told), earlier);

    expect(got.warn).toContain('perf.slowFailMs went from 5000 to 9000.');
  });
});
