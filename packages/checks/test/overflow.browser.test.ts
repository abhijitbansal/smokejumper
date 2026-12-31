import type { Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CheckPlugin } from '@smokejumper/core';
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

  it.each([375, 1440])('takes a timeline that moves on while the page is scrolled for text a visitor can read, at %i px', async (width) => {
    const r = await run('clean-scroll-timeline.html', width);
    expect([summarize(r), r.warnings]).toEqual([[], []]);
  });

  // a runner without a graphics card draws a heavy page a few times a second: the way down must not be faster than the page
  it('takes a timeline so too when the page draws only every 400 ms', async () => {
    const r = await run('clean-scroll-slow-frames.html', 375);
    expect([summarize(r), r.warnings]).toEqual([[], []]);
  });

  it('leaves the page only when it has drawn itself at the top again', async () => {
    let first = '';
    const reader: CheckPlugin = {
      id: 'console', listener: false,
      create: () => ({ setup: async () => {}, collect: async (page: Page) => void (first = await page.evaluate(() => getComputedStyle(document.querySelector('.track') as Element).transform)), evaluate: async () => [] }),
    };
    await run('clean-scroll-slow-frames.html', 375, { checks: [overflow, reader] });
    expect(first).toBe('matrix(1, 0, 0, 1, 0, 0)');
  });

  // 37 windows apart on a phone: a walk of a fixed length from the first box ends before the second
  it('takes a second timeline far below the first so too', async () => {
    const r = await run('clean-scroll-two-timelines.html', 375);
    expect([summarize(r), r.warnings]).toEqual([[], []]);
  });

  /** How far each step of the walk went on `path`; the page keeps them. */
  async function stepsOn(path: string) {
    let steps: number[] = [];
    const reader: CheckPlugin = {
      id: 'console', listener: false,
      create: () => ({ setup: async () => {}, collect: async (page: Page) => void (steps = await page.evaluate(() => (window as unknown as { steps: number[] }).steps)), evaluate: async () => [] }),
    };
    const r = await run(path, 375, { checks: [overflow, reader] });
    return { steps, targets: r.findings.map((f) => f.target) };
  }

  // a page that animates with the scroll stops half way when it is jumped over, and the checks that come after see that
  it('walks from one box to the next by half a window at a time, and then goes back', async () => {
    const { steps } = await stepsOn('clean-scroll-two-timelines.html');
    expect(steps.length).toBeGreaterThan(70);
    expect([...new Set(steps.slice(0, -1))]).toEqual([406]);
    expect(steps.at(-1)).toBe(-406 * (steps.length - 1));
  });

  it('gives up on a box after twenty windows on screen, so a page that never ends does not hold it', async () => {
    const { steps, targets } = await stepsOn('trigger-endless-page.html');
    expect(targets).toEqual(['clip:div.bar']);
    // the first look and the 40 steps of the box
    expect(steps.filter((step) => step > 0)).toHaveLength(41);
  });

  it('still looks at a timeline far below a bar that stays on screen and cuts its own text', async () => {
    expect((await stepsOn('trigger-fixed-bar-far-timeline.html')).targets).toEqual(['clip:div.bar']);
  });

  it('still flags the second of two timelines when it is the one that does not move', async () => {
    const r = await run('trigger-timeline-far-stuck.html', 375);
    expect(r.findings.map((f) => [f.target, f.gating])).toEqual([['clip:div.plans', true]]);
  });

  it('takes such a timeline so too when one of its texts loses its colour on the way', async () => {
    const r = await run('clean-scroll-recolor.html', 375);
    expect([summarize(r), r.warnings]).toEqual([[], []]);
  });

  it('leaves the page where it was after it looked down for clipped text', async () => {
    let at: number | undefined;
    const where: CheckPlugin = {
      id: 'console', listener: false,
      create: () => ({ setup: async () => {}, collect: async (page: Page) => void (at = await page.evaluate(() => scrollY)), evaluate: async () => [] }),
    };
    const r = await run('trigger-timeline-stuck.html', 375, { checks: [overflow, where] });
    expect([r.findings.length, at]).toEqual([1, 0]);
  });

  it.each([
    ['nothing moves', 'trigger-timeline-stuck.html'],
    ['the scroll moves too little to show', 'trigger-timeline-short.html'],
  ])('still flags the text of a timeline that %s', async (_name, path) => {
    const r = await run(path, 375);
    expect(r.findings.map((f) => [f.target, f.gating])).toEqual([['clip:div.timeline', true]]);
  });

  it.each([
    ['is cut in the second of two cards with one selector', 'trigger-clipped-second-card.html'],
    ['a scroll script moves out to the left', 'trigger-moved-out.html'],
    ['a scroll script fades out', 'trigger-faded-out.html'],
    ['is painted by its background, with no colour of its own', 'trigger-gradient-name.html'],
    ['has a fill of its own over a transparent colour', 'trigger-filled-name.html'],
    ['is indented by less than its box', 'trigger-indented-text.html'],
    ['is indented past its own block and not past the box that clips', 'trigger-indented-block.html'],
    ['is drawn by its outline alone', 'trigger-outlined-name.html'],
    ['is drawn by its shadow alone', 'trigger-shadow-name.html'],
    ['is drawn a second time by a pseudo-element', 'trigger-copied-name.html'],
    ['stands in a box with a clip that leaves it in view', 'trigger-half-clip.html'],
  ])('still flags text that %s', async (_name, path) => {
    const r = await run(path, 375);
    expect(r.findings.map((f) => [(f.details as { kind: string }).kind, f.gating])).toEqual([['clip', true]]);
  });

  it('keeps every finding when the scroll step cannot read the page', async () => {
    const r = await run('trigger-unreadable-scroll.html', 375);
    expect(r.findings.map((f) => [(f.details as { kind: string }).kind, f.gating]).sort()).toEqual([['clip', true], ['page-scroll', true]]);
    expect(r.page.incomplete).toBeUndefined();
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

  describe('a cause that a smaller one would hide', () => {
    /** A page whose `div.nudge` is 2 px past a 375 px screen, beside `more`. */
    const beside = async (more: string) => {
      const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title><style>body{margin:0;font:16px sans-serif}.nudge{width:377px}pre{margin:0}</style></head><body><main><h1>Widths</h1><div class="nudge">A line</div>${more}</main></body></html>`;
      const site = await startServer({ routes: { '/widths.html': respond.html(body) } });
      try {
        const r = await env.run({ path: '/widths.html', width: 375, checks: [overflow], server: site });
        expect(r.warnings).toEqual([]);
        return r.findings.map((f) => [f.selector, f.message]);
      } finally {
        await site.close();
      }
    };
    const NUDGE = ['div.nudge', 'Page scrolls sideways at 375px: div.nudge extends past the right edge (to 377px)'];

    it('names a code block that reaches much farther than the element it found', async () => {
      expect(await beside('<pre class="log" style="width:900px">log</pre>')).toEqual([NUDGE, ['pre.log', 'Page scrolls sideways at 375px: pre.log extends past the right edge (to 900px)']]);
    });

    it('adds it from 40 px farther, and not under that', async () => {
      expect((await beside('<pre class="log" style="width:417px">log</pre>')).map(([selector]) => selector)).toEqual(['div.nudge', 'pre.log']);
      expect(await beside('<pre class="log" style="width:416px">log</pre>')).toEqual([NUDGE]);
    });

    it('adds nothing that is inside an element it found', async () => {
      expect((await beside('<div class="outer" style="width:390px"><pre class="log" style="width:900px">log</pre></div>')).map(([selector]) => selector)).toEqual(['div.nudge:nth-of-type(1)', 'div.outer:nth-of-type(2)']);
    });

    it('says how many more elements of the kind there are', async () => {
      const found = await beside('<p class="row" style="width:500px">a</p>'.repeat(3));
      expect(found.map(([, message]) => message)).toEqual([NUDGE[1], 'Page scrolls sideways at 375px: p.row:nth-of-type(1) extends past the right edge (to 500px) (and 2 more like it)']);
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
      ['the control is a link that leaves the page', '<section><a href="/next">Next</a>TRACK</section>'],
      ['the name is over three words', '<section><button type="button">Go to next page</button>TRACK</section>'],
      ['the class says next and the text says something else', '<section><button type="button" class="next">Subscribe</button>TRACK</section>'],
      ['the control is inside a nav', '<section><nav><button type="button">Next</button></nav>TRACK</section>'],
      ['the control is inside a pagination block', '<section><span class="post-pagination"><button type="button">Next</button></span>TRACK</section>'],
      ['the control is inside a breadcrumb', '<section><ol aria-label="Breadcrumb"><li><button type="button">Back</button></li></ol>TRACK</section>'],
    ])('still flags the box when %s', async (_name, body) => {
      expect(await clipped(body)).toEqual(['div.track']);
    });

    it.each([
      ['a link to a part of the page', '<section><a href="#two">Next</a>TRACK</section>'],
      ['a link with no address', '<section><a tabindex="0">Next</a>TRACK</section>'],
      ['an arrow button that only its label names', '<section><button type="button" aria-label="Next slide">&gt;</button>TRACK</section>'],
      ['a name of three words', '<section><button type="button">Go to next</button>TRACK</section>'],
    ])('says nothing with %s', async (_name, body) => {
      expect(await clipped(body)).toEqual([]);
    });

    it.each([
      ['one item only', '<div class="track"><div class="slides"><div class="slide">Card one with some text that is far too long for the screen</div></div></div>'],
      ['two items under each other', '<div class="track"><div class="slide">Card one with some text that is far too long for the screen</div><div class="slide">Card two</div></div>'],
    ])('still flags a box that holds %s, beside a next button', async (_name, box) => {
      expect(await clipped(`<section><button type="button">Next</button>${box}</section>`, '.slide{width:600px}')).toEqual(['div.track']);
    });

    // what a "previous" or "back" nearby used to hide: each is a clipped box with no carousel
    it.each([
      ['every card of a paginated list', 'trigger-cards-pagination.html', 'div.card'],
      ['a headline beside a "Back to blog" link', 'trigger-article-back-link.html', 'h1'],
      ['a card whose own link reads "Money-back guarantee"', 'trigger-card-own-link.html', 'div.card'],
    ])('flags %s', async (_name, page, selector) => {
      const r = await run(page, 375);
      expect(r.warnings).toEqual([]);
      expect(r.findings.map((f) => f.target)).toEqual([`clip:${selector}`]);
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
    'clean-hidden-on-purpose',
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
