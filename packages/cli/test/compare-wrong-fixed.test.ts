// A problem that went because the run stopped asking about it is never "fixed" (D423, review C1, C2 and C6): the login paths of the
// config, the sign-in of a spec and what a spec counts as a duplicate request.
import { describe, expect, it } from 'vitest';
import { buildReport, type AskedSpec, type Report, type RunOutcome } from '@smokejumper/core';
import { resolveConfig, parseSpec } from '@smokejumper/spec';
import { recordOf } from '../src/compare/record';
import { runAskedOf } from '../src/provenance/run-asked';
import { NOW, THEN, type BuiltPage } from './compare-built';
import { ALL_CHECKS } from './compare-fixture';
import { at, lines, reportOf, setting, spec, type Told } from './compare-coverage-run';
import { surfaces } from './compare-surfaces';

type Raw = NonNullable<BuiltPage['raws']>[number];

const cartWith = (...raws: Raw[]): BuiltPage[] => [{ route: '/cart', w: 375, raws }];
const landing = (kind: string): Raw => ({ checkId: 'page', target: kind, message: `Page was ${kind}`, details: { kind } });
const duplicate = (url: string): Raw => ({ checkId: 'duplicate-requests', target: `GET ${url}`, message: `GET ${url} was requested 2 times`, details: { url } });

const cart = (over: Partial<AskedSpec> = {}): AskedSpec => spec('cart', '/cart', over);
const report = (id: string, pages: readonly BuiltPage[], told: Told = {}): Report => reportOf(id, pages, told);
/** The earlier run found these problems on `/cart`, the later one found nothing there. */
const gone = (raws: readonly Raw[], then: Told = {}, now: Told = {}) => surfaces(report(NOW, at('/cart'), now), report(THEN, cartWith(...raws), then));

const NEVER_FIXED = /Fixed problems|[1-9]\d* fixed|problem[s]? fixed|fixed: [1-9]/;

function saysNotFixed(got: Awaited<ReturnType<typeof surfaces>>): void {
  expect(got.run.fixed.total).toBe(0);
  for (const said of [got.page, got.overview, got.terminal, got.closing, got.markdown]) expect(said).not.toMatch(NEVER_FIXED);
}

describe('a true fix (the control of every case below)', () => {
  it('is said to be fixed', async () => {
    const got = await gone([landing('redirected-to-login')], { asked: [cart({ auth: 'admin' })] }, { asked: [cart({ auth: 'admin' })] });

    expect(got.run.fixed.total).toBe(1);
    expect(got.closing).toContain('1 fixed');
    expect(got.terminal).toContain('fixed: 1 problem');
    expect(got.page).toMatch(NEVER_FIXED);
  });
});

describe('a landing when the login paths changed (C1)', () => {
  const paths = (...items: string[]): Told => ({ settings: [setting('loginPaths', items, { items })] });

  it.each(['redirected-to-login', 'redirected-elsewhere'])('a %s problem that is gone is not fixed', async (kind) => {
    const got = await gone([landing(kind)], paths('/login'), paths('/nothing'));

    saysNotFixed(got);
    expect(got.run.notCompared).toBe(1);
  });

  it('nor is one that appears new', async () => {
    const got = await surfaces(report(NOW, cartWith(landing('redirected-to-login')), paths('/login')), report(THEN, at('/cart'), paths('/nothing')));

    expect(got.run.fresh.total).toBe(0);
    expect(got.run.notCompared).toBe(1);
  });

  it('says that a path taken out judges more softly, on every surface', async () => {
    const got = await gone([], paths('/login', '/sso'), paths('/sso'));

    expect(lines(got.run.coverage!)).toEqual(['softer setting loginPaths 1 /login']);
    for (const said of [got.warn, got.overview, got.terminal, got.closing, got.markdown]) expect(said).toContain('judged more softly');
    expect(got.page).toContain('1 path was taken out of loginPaths: /login');
  });

  it('names the setting on the row of the problem, not a cut list', async () => {
    const got = await gone([landing('redirected-to-login')], paths('/login'), paths('/nothing'));

    expect(got.run.coverage?.softened.rows.map((row) => row.because)).toEqual(['setting']);
    expect(got.terminal).toContain('a setting that decides it changed');
    expect(got.terminal).not.toContain('a list was cut, or a setting');
  });

  it.each([
    ['a page that did not load is no landing',landing('unreachable'), paths('/login'), paths('/nothing')],
    ['another origin is no matter of the login paths', landing('redirected-offsite'), paths('/login'), paths('/nothing')],
    ['the same login paths', landing('redirected-to-login'), paths('/login'), paths('/login')],
    ['another check on the page', duplicate('http://localhost:3000/api'), paths('/login'), paths('/nothing')],
  ])('is still fixed: %s', async (_name, raw, then, now) => {
    expect((await gone([raw], then, now)).run.fixed.total).toBe(1);
  });
});

describe('which change of the login paths stands in the way (L13)', () => {
  const paths = (items: string[], over: { moreItems?: number } = {}): Told => ({ settings: [setting('loginPaths', items, { items, ...over })] });

  it('a path added beside the repair does not deny the fix', async () => {
    const got = await gone([landing('redirected-to-login')], paths(['/login']), paths(['/login', '/sso']));

    expect(got.run.fixed.total).toBe(1);
  });

  it('a path taken out does not deny that a landing is new', async () => {
    const got = await surfaces(report(NOW, cartWith(landing('redirected-to-login')), paths(['/login'])), report(THEN, at('/cart'), paths(['/login', '/sso'])));

    expect(got.run.fresh.total).toBe(1);
  });

  it('a list that was cut cannot say that nothing was taken out', async () => {
    const got = await gone([landing('redirected-to-login')], paths(['/login'], { moreItems: 3 }), paths(['/login', '/sso']));

    expect(got.run.notCompared).toBe(1);
  });

  it('a redirect that an added path turns into a login wall is not fixed', async () => {
    const got = await surfaces(report(NOW, cartWith(landing('redirected-to-login')), paths(['/login', '/session'])), report(THEN, cartWith(landing('redirected-elsewhere')), paths(['/login'])));

    expect(got.run.fixed.total).toBe(0);
  });
});

describe('a landing or another origin against a run that stored no settings or no specs (L14)', () => {
  const stored: Told = { asked: [cart()], settings: [setting('loginPaths', ['/login'], { items: ['/login'] })] };
  const noSpecs: Told = { settings: stored.settings };
  const noSettings: Told = { asked: stored.asked };

  it.each([
    ['a landing, no specs', landing('redirected-to-login'), noSpecs],
    ['a landing, no settings', landing('redirected-to-login'), noSettings],
    ['a landing, neither', landing('redirected-to-login'), {}],
    ['a request to another origin', duplicate('http://api.test/x'), noSpecs],
  ])('is not compared: %s', async (_what, raw, earlier) => {
    const got = await gone([raw], earlier, stored);

    saysNotFixed(got);
    expect(got.run.notCompared).toBe(1);
    expect(got.terminal).toContain('a list was cut, or a setting that decides it differs or was not recorded');
  });

  it('is still new when it appears, as it fails the run', async () => {
    const got = await surfaces(report(NOW, cartWith(landing('redirected-to-login')), stored), report(THEN, at('/cart'), noSpecs));

    expect(got.run.fresh.total).toBe(1);
  });

  it.each([
    ['both runs stored both', landing('redirected-to-login'), stored, stored],
    ['neither run stored anything', landing('redirected-to-login'), {}, {}],
    ['a page that did not load', landing('unreachable'), noSpecs, stored],
    ['a request to its own origin', duplicate('http://localhost:3000/api'), noSpecs, stored],
  ])('is still fixed: %s', async (_what, raw, then, now) => {
    expect((await gone([raw], then, now)).run.fixed.total).toBe(1);
  });
});

describe('the sign-in of a spec (C2)', () => {
  const signedIn = (auth?: string): Told => ({ asked: [cart(auth === undefined ? {} : { auth })] });

  it('a page problem of a spec that no longer signs in is not fixed, and that is checked less', async () => {
    const got = await gone([landing('redirected-elsewhere')], signedIn('admin'), signedIn());

    saysNotFixed(got);
    expect(got.run.notChecked.problems).toBe(1);
    expect(lines(got.run.coverage!)).toEqual(['less auth cart 1 admin']);
    for (const said of [got.warn, got.overview, got.terminal, got.closing, got.markdown]) expect(said).toContain('checked less');
    expect(got.page).toContain('the spec cart of /cart no longer signs in: admin');
    expect(got.run.coverage?.specs[0]?.lines).toEqual([{ sign: '-', part: 'auth', text: 'admin' }]);
  });

  it('nor one of a spec that signs in as someone else, which is not less', async () => {
    const got = await gone([landing('redirected-elsewhere')], signedIn('admin'), signedIn('clerk'));

    saysNotFixed(got);
    expect(got.run.notChecked.problems).toBe(1);
    expect(got.run.coverage?.changes).toEqual([]);
    expect(got.terminal).toContain('- sign-in: admin');
    expect(got.terminal).toContain('+ sign-in: clerk');
  });

  it('a sign-in that was added is checked more, and its page problem is not new', async () => {
    const got = await surfaces(report(NOW, cartWith(landing('redirected-elsewhere')), signedIn('admin')), report(THEN, at('/cart'), signedIn()));

    expect(got.run.fresh.total).toBe(0);
    expect(got.run.unseen).toBe(1);
    expect(lines(got.run.coverage!)).toEqual(['more auth cart 1 admin']);
  });

});

describe('another sign-in of a spec and what any check found on its route (L2)', () => {
  const signedIn = (auth?: string): Told => ({ asked: [cart(auth === undefined ? {} : { auth })] });
  const boom: Raw = { checkId: 'console', target: 'TypeError boom', message: 'TypeError boom' };
  const WHY = 'its spec signs in another way now';

  it.each([
    ['taken out', signedIn('admin'), signedIn()],
    ['another state', signedIn('admin'), signedIn('clerk')],
    ['added', signedIn(), signedIn('admin')],
  ])('does not call a console error fixed when the sign-in was %s', async (_how, then, now) => {
    const got = await gone([boom], then, now);

    saysNotFixed(got);
    expect(got.run.notChecked.problems).toBe(1);
    expect(got.run.coverage?.softened.rows.map((row) => row.because)).toEqual(['spec-auth']);
    for (const said of [got.page, got.terminal]) expect(said).toContain(WHY);
  });

  it.each([
    ['taken out', signedIn('admin'), signedIn()],
    ['another state', signedIn('admin'), signedIn('clerk')],
    ['added', signedIn(), signedIn('admin')],
  ])('does not call a console error new when the sign-in was %s', async (_how, then, now) => {
    const got = await surfaces(report(NOW, cartWith(boom), now), report(THEN, at('/cart'), then));

    expect(got.run.fresh.total).toBe(0);
    expect(got.run.unseen).toBe(1);
  });

  it('keeps a console error fixed when both runs sign in as the same state', async () => {
    const got = await gone([boom], signedIn('admin'), signedIn('admin'));

    expect(got.run.fixed.total).toBe(1);
  });

  it.each(['redirected-to-login', 'redirected-elsewhere'])('calls a %s problem fixed when the spec now signs in', async (kind) => {
    const got = await gone([landing(kind)], signedIn(), signedIn('admin'));

    expect(got.run.fixed.total).toBe(1);
    expect(got.run.coverage?.softened.total).toBe(0);
    expect(got.warn).toBe('');
  });

  it.each(['redirected-to-login', 'redirected-elsewhere'])('does not call a %s problem new when the sign-in was taken out', async (kind) => {
    const got = await surfaces(report(NOW, cartWith(landing(kind)), signedIn()), report(THEN, at('/cart'), signedIn('admin')));

    expect(got.run.fresh.total).toBe(0);
    expect(got.run.unseen).toBe(1);
  });

  it.each([
    ['unreachable', 'taken out', signedIn('admin'), signedIn()],
    ['unreachable', 'added', signedIn(), signedIn('admin')],
    ['redirected-offsite', 'taken out', signedIn('admin'), signedIn()],
    ['redirected-offsite', 'another state', signedIn('admin'), signedIn('clerk')],
  ])('judges a page that was %s without the sign-in, %s', async (kind, _how, then, now) => {
    const fixed = await gone([landing(kind)], then, now);
    const fresh = await surfaces(report(NOW, cartWith(landing(kind)), now), report(THEN, at('/cart'), then));

    expect(fixed.run.fixed.total).toBe(1);
    expect(fresh.run.fresh.total).toBe(1);
  });
});

describe('what a spec counts as a duplicate request (C2)', () => {
  const counting = (crossOrigin: boolean): Told => ({ asked: [cart(crossOrigin ? { crossOrigin: true } : {})] });

  it('a problem about another origin is not fixed when the spec stopped counting it, and that is checked less', async () => {
    const got = await gone([duplicate('http://api.test/x')], counting(true), counting(false));

    saysNotFixed(got);
    expect(got.run.notChecked.problems).toBe(1);
    expect(lines(got.run.coverage!)).toEqual(['less cross-origin cart 1']);
    expect(got.page).toContain('duplicate requests to other origins are no longer counted for /cart');
    expect(got.run.coverage?.specs[0]?.lines).toEqual([{ sign: '-', part: 'crossOrigin', text: 'counted' }]);
  });

  it.each([
    ['one of its own origin', duplicate('http://localhost:3000/api'), counting(true), counting(false)],
    ['one of another origin that both runs counted', duplicate('http://api.test/x'), counting(true), counting(true)],
  ])('is still fixed: %s', async (_name, raw, then, now) => {
    expect((await gone([raw], then, now)).run.fixed.total).toBe(1);
  });
});

describe('the lines of a spec (C6)', () => {
  const read = (over: Partial<AskedSpec>): Told => ({ asked: [cart(over)] });

  it('shows a changed address as a line, warns of nothing and says nothing of a text too long', async () => {
    const got = await gone([], read({ url: '/cart' }), read({ url: '/cart?empty=1' }));

    expect(got.run.coverage?.specs[0]?.lines).toEqual([{ sign: '-', part: 'url', text: '/cart' }, { sign: '+', part: 'url', text: '/cart?empty=1' }]);
    expect(got.run.coverage?.changes).toEqual([]);
    expect(got.warn).toBe('');
    expect(got.terminal).toContain('- address: /cart');
    expect(got.page).not.toContain('too long');
  });

  it('a report without the keys and the same content says nothing of them', async () => {
    const got = await gone([], { asked: [cart({ digest: 'same' })] }, { asked: [cart({ auth: 'admin', url: '/cart', digest: 'same' })] });

    expect(got.run.coverage?.specs).toEqual([]);
    expect(got.run.coverage?.changes).toEqual([]);
    expect(got.run.fixed.total).toBe(0);
  });

  it('and a fix between such reports stays a fix', async () => {
    const got = await gone([landing('redirected-elsewhere')], { asked: [cart({ digest: 'same' })] }, { asked: [cart({ auth: 'admin', digest: 'same' })] });

    expect(got.run.fixed.total).toBe(1);
  });

  it('says that the reports do not hold a change that no line shows, and not that the text is too long', async () => {
    const got = await gone([], { asked: [cart({ digest: 'a' })] }, { asked: [cart({ digest: 'b' })] });

    for (const said of [got.page, got.terminal]) expect(said).toContain('The two reports do not hold what changed in this spec.');
    expect(got.page).not.toContain('too long');
  });

  it.each([
    ['a spec that was cut', { cut: true } as const],
    ['a text that was cut', { invariants: ['x'.repeat(320)] }],
  ])('says "too long" for %s', async (_name, over) => {
    const got = await gone([], { asked: [cart({ ...over, digest: 'a' })] }, { asked: [cart({ ...over, digest: 'b' })] });

    expect(got.page).toContain('too long for a report to hold');
  });
});

describe('url, auth and crossOrigin from the spec file to the comparison', () => {
  const outcome: RunOutcome = {
    pages: [], findings: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-21T09:00:00.000Z', durationMs: 1,
    budgetExhausted: false, looked: { checks: [...ALL_CHECKS], rulesOff: [] },
  };
  const config = resolveConfig({ baseURL: 'http://localhost:3000' }, '/work', '/work/smokejumper.config.yaml');

  function recorded(frontmatter: string) {
    const parsed = parseSpec(`---\n${frontmatter}\n---\n`, '/work/specs/cart.md', '/work').spec;
    const asked = runAskedOf(
      { specs: [parsed], targets: [], mode: 'crawl', excludes: [], baseURL: config.baseURL, scrub: (text) => text.replaceAll('hunter2-pass', 'REDACTED') },
      () => undefined,
    );
    const made = buildReport(outcome, { toolVersion: '0.4.0', runId: NOW, mode: 'run', baseURL: config.baseURL, devServer: false, judge: 'off', modelCalls: 0, costUsd: 0, asked }, { baseline: null, specs: [] });
    return recordOf(made).asked?.specs[0];
  }

  it('keeps all three, the secrets taken out and each text cut', () => {
    const got = recorded(`route: /cart\npurpose: p\nurl: /cart?as=hunter2-pass&${'a=1&'.repeat(100)}\nauth: hunter2-pass\nchecks: { duplicate-requests: { crossOrigin: true } }`);

    expect(got?.auth).toBe('REDACTED');
    expect(got?.crossOrigin).toBe(true);
    expect(got?.url?.startsWith('/cart?as=REDACTED&')).toBe(true);
    expect(got?.url?.length).toBeLessThan(400);
  });

  it('writes none of them for a spec that sets none', () => {
    const got = recorded('route: /cart\npurpose: p\nchecks: { duplicate-requests: { crossOrigin: false } }');

    expect(Object.keys(got ?? {}).filter((key) => key === 'url' || key === 'auth' || key === 'crossOrigin')).toEqual([]);
  });
});
