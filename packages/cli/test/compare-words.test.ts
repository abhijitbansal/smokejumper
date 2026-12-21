// What a change is called (D423, review C7, C10, C14, C17 and C24): no crawl where there was none, a moved spec is moved, a
// deleted spec is deleted, an ignore rule is an ignore rule, and one cause is told once.
import { describe, expect, it } from 'vitest';
import type { AskedSpec, Report } from '@smokejumper/core';
import { NOW, THEN } from './compare-built';
import { at, reportOf, setting, spec, type Told } from './compare-coverage-run';
import { surfaces } from './compare-surfaces';

const then = (routes: readonly string[], told: Told = {}): Report => reportOf(THEN, at(...routes), { exitCode: 0, ...told });
const now = (routes: readonly string[], told: Told = {}): Report => reportOf(NOW, at(...routes), { exitCode: 0, ...told });
const crawl: Told = { run: { mode: 'crawl', command: 'crawl' } };

describe('a route that the later run does not have', () => {
  it('is not said to be lost by a crawl when there was none', async () => {
    const got = await surfaces(now(['/']), then(['/', '/cart']));

    expect(got.terminal).toContain('1 route is no longer checked: /cart');
    for (const said of [got.page, got.terminal, got.markdown, got.warn]) expect(said).not.toContain('crawl');
  });

  it('is no longer found by the crawl between two crawls (near miss)', async () => {
    const got = await surfaces(now(['/'], crawl), then(['/', '/cart'], crawl));

    expect(got.terminal).toContain('no longer found by the crawl: /cart');
  });
});

describe('a spec with the same id and another route', () => {
  const cart = (route: string, over: Partial<AskedSpec> = {}): AskedSpec =>
    spec('cart', route, { flows: [{ id: 'pay', steps: ['click Buy', 'click Pay'], expect: 'total is 30' }], ...over });
  const run = () =>
    surfaces(
      now(['/basket'], { asked: [cart('/basket', { flows: [{ id: 'pay', steps: ['click Buy'], expect: 'total is 30' }] })] }),
      then(['/cart'], { asked: [cart('/cart')] }),
    );

  it('moved, and its inside is compared', async () => {
    const got = await run();

    for (const said of [got.page, got.terminal]) expect(said).toContain('the spec cart moved from /cart to /basket');
    expect(got.terminal).toContain('the flow pay of /basket lost 1 step: click Pay');
    expect(got.warn).toContain('1 step');
    expect(got.run.coverage?.totals).toMatchObject({ neutral: 1 });
  });

  it('is not said to have moved when the route is the same (near miss)', async () => {
    const got = await surfaces(now(['/cart'], { asked: [cart('/cart')] }), then(['/cart'], { asked: [cart('/cart')] }));

    expect(got.terminal).not.toContain('moved');
  });
});

/** A name from a run folder that is markup, a mention, a link, a second line and a terminal colour. */
const HOSTILE = '<img src=x onerror=alert(1)> @everyone [x](http://evil.test)\n\u001b[31m';

describe('a hostile spec id in the words of a move or a rename', () => {
  const inside: Partial<AskedSpec> = { flows: [{ id: 'pay', steps: ['click Buy'], expect: 'total is 30' }] };

  it.each([
    ['moved', () => surfaces(now(['/basket'], { asked: [spec(HOSTILE, '/basket', inside)] }), then(['/cart'], { asked: [spec(HOSTILE, '/cart', inside)] }))],
    ['is named', () => surfaces(now(['/cart'], { asked: [spec(HOSTILE, '/cart', inside)] }), then(['/cart'], { asked: [spec('cart', '/cart', inside)] }))],
  ])('stays one line of text when the spec %s', async (words, run) => {
    const got = await run();

    expect(got.terminal).toContain(words);
    for (const said of [got.terminal, got.closing]) expect(said).not.toContain('\u001b');
    expect(got.terminal).not.toMatch(/^\u001b|^\[31m/m);
    expect(got.markdown).not.toContain('<img');
    expect(got.markdown).not.toContain('@everyone');
    expect(got.html).not.toContain('<img src=x');
  });
});

describe('a spec whose file is gone while its route is still checked', () => {
  it('is deleted', async () => {
    const two: AskedSpec[] = [spec('cart', '/cart'), spec('cart-empty', '/cart')];
    const got = await surfaces(now(['/cart'], { asked: [spec('cart', '/cart')] }), then(['/cart'], { asked: two }));

    for (const said of [got.page, got.terminal, got.warn, got.markdown]) expect(said).toContain('1 spec was deleted');
  });

  it('is left out, not deleted, when exclude took it (near miss)', async () => {
    const got = await surfaces(
      now(['/cart'], { asked: [spec('cart', '/cart'), spec('cart-empty', '/cart', { run: 'excluded' })] }),
      then(['/cart'], { asked: [spec('cart', '/cart'), spec('cart-empty', '/cart')] }),
    );

    expect(got.terminal).toContain('1 spec was left out by exclude');
    expect(got.terminal).not.toContain('deleted');
  });
});

describe('a new ignore rule in the config', () => {
  const rules = (...items: string[]): Told => ({ settings: [setting('ignore', items.map((match) => ({ check: 'console', match, reason: 'known' })))] });

  it('is one ignore rule added to the config', async () => {
    const got = await surfaces(now(['/'], rules('boom')), then(['/'], rules()));

    for (const said of [got.warn, got.terminal, got.markdown]) expect(said).toContain('1 ignore rule was added to the config');
    expect(got.terminal).not.toContain('the setting ignore');
  });

  it('is removed from the config the other way round', async () => {
    const got = await surfaces(now(['/'], rules()), then(['/'], rules('boom', 'bang')));

    expect(got.terminal).toContain('2 ignore rules were removed from the config');
  });
});

describe('the run it is compared with', () => {
  it('is the earlier run, which may not be the one before', async () => {
    const got = await surfaces(now(['/']), then(['/', '/cart']));

    for (const said of [got.warn, got.overview, got.terminal, got.markdown]) {
      expect(said).toContain('than the earlier run');
      expect(said).not.toContain('the run before');
    }
  });
});

describe('--dev-server, which turns rules off', () => {
  const rulesOff = ['missing-headers:strict-transport-security', 'unused-js'];
  const dev: Told = { run: { devServer: true }, rulesOff };

  it('is told once, as what was checked less', async () => {
    const got = await surfaces(now(['/'], dev), then(['/']));

    expect(got.run.coverage?.changes.map((c) => [c.effect, c.kind])).toEqual([['less', 'flag']]);
    expect(got.terminal).toContain('this run used --dev-server');
    expect(got.terminal).not.toContain('turned off');
  });

  it('does not hide a rule that the config turned off', async () => {
    const got = await surfaces(now(['/'], { run: { devServer: true }, rulesOff: [...rulesOff, 'open-cors'] }), then(['/']));

    expect(got.terminal).toContain('1 rule was turned off: open-cors');
  });
});
