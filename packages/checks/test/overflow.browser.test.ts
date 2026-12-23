import type { Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { respond, startServer } from '../../../test/helpers/static-server';
import { overflow } from '../src/index';
import { createEnv, summarize, type Env } from './helpers';

const bigPage = () => {
  const spans = '<span>x</span> '.repeat(20_000);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>big</title><style>body{margin:0}#wide{width:900px;height:10px;background:#ccc}</style></head><body><main><h1>Big</h1><div id="wide">w</div>${spans}</main></body></html>`;
};

const bigCleanPage = () =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>big</title></head><body><main><h1>Big</h1>${'<span>x</span> '.repeat(20_000)}</main></body></html>`;

describe('overflow check', () => {
  let env: Env;
  beforeAll(async () => {
    env = await createEnv({ routes: { '/overflow/big.html': respond.html(bigPage()), '/overflow/big-clean.html': respond.html(bigCleanPage()) } });
  });
  afterAll(() => env.close());

  const run = (path: string, width = 1440, extra: Partial<Parameters<Env['run']>[0]> = {}) =>
    env.run({ path: `/overflow/${path}`, width, checks: [overflow], ...extra });

  it('flags a clipped name at 375 but not at 1440', async () => {
    const at375 = await run('trigger-clipped-name.html', 375);
    expect(summarize(at375)).toHaveLength(1);
    const f = at375.findings[0]!;
    expect(f).toMatchObject({ checkId: 'overflow', severity: 'high', gating: true });
    expect(f.target).toMatch(/^clip:/);
    expect(f.selector).toContain('card');
    expect(f.details).toMatchObject({ kind: 'clip' });
    expect(summarize(await run('trigger-clipped-name.html', 1440))).toEqual([]);
  });

  it('reports the page itself when the element that makes it scroll sideways is drawn anew between the two scans', async () => {
    const r = await run('trigger-redrawn.html', 375);
    expect(summarize(r)).toEqual([{ check: 'overflow', severity: 'high', gating: true, target: 'page-scroll:html', selector: 'html', suppressed: false }]);
  });

  it('flags a table that makes the page scroll sideways at 375 and 768, not at 1440', async () => {
    for (const width of [375, 768]) {
      const r = await run('trigger-sideways-table.html', width);
      expect(summarize(r), String(width)).toHaveLength(1);
      expect(r.findings[0]!.target).toMatch(/^page-scroll:.*table/);
      expect(r.findings[0]!.selector).toContain('table');
      expect(r.findings[0]!.gating).toBe(true);
    }
    expect(summarize(await run('trigger-sideways-table.html', 1440))).toEqual([]);
  });

  describe('one sideways scroll, named by its cause', () => {
    const named = async (path: string, extra: Partial<Parameters<Env['run']>[0]> = {}) => {
      const r = await run(path, 375, extra);
      expect(r.warnings).toEqual([]);
      return r.findings.map((f) => [f.selector, f.details?.['sameKind'], f.gating]);
    };

    it('names the first of two buttons of one class, once, for the spans inside them, and nothing of a fixed bar', async () => {
      expect(await named('trigger-arrows.html')).toEqual([['div.row:nth-of-type(1) > button.arrow', 1, true]]);
    });

    it.each([
      ['two elements of different classes', 'trigger-two-causes.html', [['div.banner:nth-of-type(1)', undefined, true], ['div.chart:nth-of-type(2)', undefined, true]]],
      ['a table', 'trigger-wide-table.html', [['table.prices', undefined, true]]],
      ['a button that is itself too wide', 'trigger-wide-button.html', [['button.cta', undefined, true]]],
      ['a wide pre, when nothing else explains the scroll', 'trigger-wide-pre.html', [['pre.log', undefined, true]]],
      ['a wide carousel that nothing clips', 'trigger-wide-carousel.html', [['div.gallery', undefined, true]]],
      // a fixed box under a transformed parent is placed in that parent, so it does widen the page: the fault is named
      ['a wide box inside a fixed one that a transformed parent holds', 'trigger-fixed-in-transform.html', [['div.pin', undefined, true]]],
    ])('reports %s', async (_name, path, expected) => {
      expect(await named(path)).toEqual(expected);
    });

    it('does not merge an ignored element with one of its class that is not ignored', async () => {
      expect(await named('trigger-arrows.html', { checksConfig: { overflow: { ignore: [{ pattern: '[aria-label="Scroll up"]' }] } } })).toEqual([
        ['div.row:nth-of-type(1) > button.arrow', undefined, false],
        ['div.row:nth-of-type(2) > button.arrow', undefined, true],
      ]);
    });

    it('says nothing of a fixed bar that is wider than the screen while the page does not scroll', async () => {
      expect(await named('clean-fixed-bar.html')).toEqual([]);
    });
  });

  describe('a box that scrolls its content by a control or by snapping does not clip it', () => {
    const track = '<div class="track"><div class="slides"><div class="slide">Card one with some text</div><div class="slide">Card two with some text</div></div></div>';
    const cards = (around: string, style = '') =>
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title><style>body{margin:0;font:16px sans-serif}.track{overflow:hidden;width:100%}.slides{display:flex;width:max-content}.slide{width:300px;padding:8px;white-space:nowrap}${style}</style></head><body><main><h1>Cards</h1>${around.replace('TRACK', track)}</main></body></html>`;
    const clipped = async (body: string, style?: string) => {
      const site = await startServer({ routes: { '/cards.html': respond.html(cards(body, style)) } });
      try {
        const r = await env.run({ path: '/cards.html', width: 375, checks: [overflow], server: site });
        expect(r.warnings).toEqual([]);
        return r.findings.map((f) => f.selector);
      } finally {
        await site.close();
      }
    };

    it('flags the clipped cards when no control moves them, and says nothing with a next button (the fixture pair)', async () => {
      expect((await run('trigger-cards-no-arrows.html', 375)).findings.map((f) => f.target)).toEqual(['clip:div.track:nth-of-type(2)']);
      const withButton = await run('clean-cards-next.html', 375);
      expect(withButton.findings).toEqual([]);
      expect(withButton.warnings).toEqual([]);
    });

    it.each([
      ['a control named Previous beside the box', '<section><button type="button">Previous</button>TRACK</section>', ''],
      ['a control with a class that says next, two levels up', '<section><span role="button" class="slick-next">&gt;</span><div>TRACK</div></section>', ''],
      ['a link labelled Go back inside the box', '<div class="track"><a href="#a" aria-label="Go back">&lt;</a><div class="slides"><div class="slide">Card one with some text</div><div class="slide">Card two with some text</div></div></div>', ''],
      ['a box that snaps', 'TRACK', '.track{scroll-snap-type:x mandatory}'],
    ])('says nothing with %s', async (_name, body, style) => {
      expect(await clipped(body, style)).toEqual([]);
    });

    it.each([
      ['the control is three levels up', '<section><button type="button">Next</button><div><div>TRACK</div></div></section>'],
      ['the control is hidden', '<section><button type="button" style="display:none">Next</button>TRACK</section>'],
      ['the name only holds the word inside another one', '<section><button type="button" class="background">Context menu</button>TRACK</section>'],
      ['the word is in plain text, not in a control', '<section><p class="next">Next week</p>TRACK</section>'],
    ])('still flags the box when %s', async (_name, body) => {
      expect(await clipped(body)).toEqual(['div.track']);
    });
  });

  describe('re-check after the wait', () => {
    // The check waits 1000 ms between its two measurements. The test replaces that wait with a deterministic event:
    // either the page's overflow goes away (transient) or it stays (control).
    async function measureWithWait(onWait: (page: Page) => Promise<void>) {
      const context = await env.browser.newContext({ viewport: { width: 375, height: 812 } });
      try {
        const page = await context.newPage();
        await page.goto(`${env.server.url}/overflow/trigger-transient.html`);
        const waitsSeen: number[] = [];
        const clockless = new Proxy(page, {
          get(target, prop, receiver) {
            if (prop === 'waitForTimeout') {
              return async (ms: number) => {
                waitsSeen.push(ms);
                await onWait(target);
              };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        const session = overflow.create({
          route: '/overflow/trigger-transient', url: page.url(), origin: env.server.url,
          viewport: { width: 375, height: 812, isMobile: true }, suppressions: [], devServer: false,
          phase: () => 'load', links: { check: async () => ({ status: 200, method: 'HEAD' }) }, excludes: [], isSkippedPath: () => false,
        });
        await session.collect(clockless);
        return { findings: await session.evaluate(), waitsSeen };
      } finally {
        await context.close();
      }
    }

    it('overflow keeps an overflow that is still there at the re-check (positive control)', async () => {
      const { findings, waitsSeen } = await measureWithWait(async () => {});
      expect(waitsSeen).toEqual([1000]);
      expect(findings.map((f) => f.target)).toEqual(['page-scroll:#wide']);
    });

    it('overflow drops an overflow that is gone at the re-check', async () => {
      const { findings, waitsSeen } = await measureWithWait((page) => page.evaluate('window.__removeOverflow()').then(() => undefined));
      expect(waitsSeen).toEqual([1000]);
      expect(findings).toEqual([]);
    });
  });

  it('finishes a 20,000-element page and reports the 5000-element cap in details', async () => {
    const started = Date.now();
    const r = await run('big.html', 375, { timeouts: { networkIdleMs: 2000, settleMs: 100 } });
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]!.details).toMatchObject({ capped: true, examined: 5000 });
    expect(r.findings[0]!.details!.totalElements).toBeGreaterThan(20_000);
  });

  it('warns about the cap on a 20,000-element page with no overflow', async () => {
    const r = await run('big-clean.html', 375, { timeouts: { networkIdleMs: 2000, settleMs: 100 } });
    expect(r.findings).toEqual([]);
    expect(r.warnings).toEqual([expect.stringMatching(/^overflow examined 5000 of 20\d{3} elements/)]);
  });

  it.each([
    'clean-page',
    'clean-ellipsis',
    'clean-line-clamp',
    'clean-sr-only',
    'clean-carousel',
    'clean-pre-scroll',
    'clean-scroll-container',
    'clean-hidden-body',
  ])('raises nothing on %s at 375 and 1440', async (name) => {
    for (const width of [375, 1440]) {
      const r = await run(`${name}.html`, width);
      expect(summarize(r), `${name}@${width}`).toEqual([]);
      expect(r.warnings, `${name}@${width}`).toEqual([]);
    }
  });

  it('marks a finding suppressed (kept, not gating) when the spec ignores an ancestor selector', async () => {
    const r = await run('trigger-sideways-table.html', 375, {
      checksConfig: { overflow: { ignore: [{ pattern: '.wrap', reason: 'wide table on purpose' }] } },
    });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ gating: false, suppressedBy: { pattern: '.wrap' } });
    const clipped = await run('trigger-clipped-name.html', 375, {
      checksConfig: { overflow: { ignore: [{ pattern: '.card' }] } },
    });
    expect(clipped.findings[0]).toMatchObject({ gating: false, suppressedBy: { pattern: '.card' } });
  });
});
