/**
 * An image of another origin that fails: reported when the page shows a gap for it, never for a beacon or a tracking
 * pixel (amends R2). The scan of the page runs here against stand-ins of the images.
 */
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { buildReport, type CheckContext, type RawFinding } from '@smokejumper/core';
import { meta, outcome } from '../../core/test/report-builder-helpers';
import { failedRequests } from '../src/failed-requests';

const APP = 'http://app.test';
const CDN = 'http://img.example.test';
const NOTE = '(not gating: an image of another site; open the page to see the gap)';

interface Image {
  src: string;
  /** what it was drawn as; 0 for one that failed */
  naturalWidth?: number;
  complete?: boolean;
  hidden?: boolean;
  box?: [number, number];
  /** where the box starts, from the top left of the screen */
  at?: [number, number];
  /** the computed values that are not `auto` */
  css?: Record<string, string>;
  attributes?: Record<string, string>;
  /** the style of each element that holds it, the nearest first, below `body` */
  within?: Style[];
  /** the style of `body` */
  body?: Style;
  /** the image's own style */
  style?: Style;
  /** what its `style` attribute gives as a size; empty where it gives none */
  inline?: Partial<Record<'width' | 'height', string>>;
}

/** The tags of a pixel. */
const ASKS_0 = { width: '0', height: '0' };
const ASKS_1 = { width: '1', height: '1' };
/** What a broken image with alt words is drawn as: the box of its words, whatever size its tag or its style asks for. */
const WORDS: [number, number] = [24, 18];

type Style = Partial<Record<'overflowX' | 'overflowY' | 'transform' | 'translate', string>>;

interface FakeElement {
  style: Style;
  parentElement: FakeElement | null;
}

interface Answer {
  url: string;
  status?: number;
  failure?: string;
  type?: string;
  /** the address that answered with a redirect to `url` */
  from?: string;
}

/** How far the made-up page is scrolled down. */
const SCROLLED = 1000;

/** A made-up document that holds the images, each inside its holders, its `body` and its root. */
function documentOf(images: Image[]) {
  const documentElement: FakeElement = { style: { overflowX: 'hidden' }, parentElement: null };
  const elements = images.map(({ src, naturalWidth = 0, complete = true, hidden = false, box = [200, 150], at = [0, 0], css = {}, attributes = {}, within = [], body = {}, style = {}, inline = {} }) => {
    const top: FakeElement = { style: body, parentElement: documentElement };
    const holder = within.reduceRight<FakeElement>((parentElement, held) => ({ style: held, parentElement }), top);
    return {
      body: top,
      // as Chromium styles every image
      style: { overflowX: 'clip', overflowY: 'clip', width: '', height: '', ...inline, ...style },
      parentElement: holder,
      src,
      currentSrc: src,
      naturalWidth,
      complete,
      checkVisibility: () => !hidden,
      computedStyleMap: () => ({ get: (property: string) => css[property] ?? 'auto' }),
      getBoundingClientRect: () => ({ width: box[0], height: box[1], left: at[0], top: at[1], right: at[0] + box[0], bottom: at[1] + box[1] }),
      getAttribute: (name: string) => attributes[name] ?? null,
    };
  });
  return { documentElement, body: elements[0]?.body, images: elements };
}

const styleOf = ({ style }: FakeElement) => ({ overflowX: 'visible', overflowY: 'visible', transform: 'none', translate: 'none', ...style });

// the read calls the method of the prototype: an element named `images` or `querySelectorAll` takes the document's place
class FakeDocument {
  querySelectorAll(this: { images: unknown[] }) {
    return this.images;
  }
}

function readPage(expression: string, images: Image[]): unknown {
  const document = Object.assign(new FakeDocument(), documentOf(images));
  return new Function('document', 'window', 'getComputedStyle', 'Document', `return (${expression});`)(document, { scrollX: 0, scrollY: SCROLLED }, styleOf, FakeDocument) as unknown;
}

function emitter() {
  const listeners = new Map<string, (event: unknown) => void>();
  return { on: (event: string, listener: (event: unknown) => void) => listeners.set(event, listener), emit: (event: string, value: unknown) => listeners.get(event)?.(value) };
}

async function findings(answers: Answer[], images: Image[], ctx: Partial<CheckContext> = {}): Promise<RawFinding[]> {
  const context = emitter();
  const page = {
    ...emitter(),
    context: () => context,
    evaluate: async (expression: string) => readPage(expression, images),
  };
  const check = failedRequests.create({ origin: APP, suppressions: [], phase: () => 'load', ...ctx } as unknown as CheckContext);
  await check.setup(page as unknown as Page);
  for (const { url, status, failure, type = 'image', from } of answers) {
    const request = {
      url: () => url,
      method: () => 'GET',
      resourceType: () => type,
      headers: () => ({}),
      failure: () => (failure === undefined ? null : { errorText: failure }),
      redirectedFrom: () => (from === undefined ? null : { url: () => from, redirectedFrom: () => null }),
    };
    if (status !== undefined) page.emit('response', { status: () => status, request: () => request });
    else page.emit('requestfailed', request);
  }
  await check.collect(page as unknown as Page);
  return check.evaluate();
}

const said = (found: RawFinding[]) => found.map((f) => [f.target, f.severity, f.gating, f.message]);

describe('an image of another origin that the page shows a gap for', () => {
  it('is reported when its request is refused, and does not gate', async () => {
    const found = await findings([{ url: `${CDN}/a.png`, status: 403 }], [{ src: `${CDN}/a.png` }]);

    expect(said(found)).toEqual([['GET img.example.test/a.png 403', 'medium', false, `Cross-origin image ${CDN}/a.png failed: 403 ${NOTE}`]]);
    expect(found[0]!.request).toEqual({ method: 'GET', url: `${CDN}/a.png`, resourceType: 'image', status: 403 });
  });

  it('is reported when the browser blocks it', async () => {
    const found = await findings([{ url: `${CDN}/a.png`, failure: 'net::ERR_BLOCKED_BY_ORB' }], [{ src: `${CDN}/a.png` }]);

    expect(found.map((f) => f.target)).toEqual(['GET img.example.test/a.png net::ERR_BLOCKED_BY_ORB']);
  });

  it('is reported when the picture that was asked for redirects to one that fails', async () => {
    const found = await findings([{ url: `${CDN}/stored/a.png`, status: 404, from: `${CDN}/a.png` }], [{ src: `${CDN}/a.png` }]);

    expect(found.map((f) => f.target)).toEqual(['GET img.example.test/stored/a.png 404']);
  });

  it('gates on an origin of apiOrigins, which is the app itself', async () => {
    const found = await findings([{ url: `${CDN}/a.png`, status: 404 }], [{ src: `${CDN}/a.png` }], { apiOrigins: [CDN] });

    expect(said(found)).toEqual([['GET img.example.test/a.png 404', 'medium', true, `Cross-origin image ${CDN}/a.png failed: 404`]]);
  });

  it('is reported when it has no size of its own, which leaves no box at all', async () => {
    expect(await findings([{ url: `${CDN}/a.png`, status: 404 }], [{ src: `${CDN}/a.png`, box: [0, 0] }])).toHaveLength(1);
  });

  it.each<[string, Partial<Image>]>([
    ['reaches into the document from its left edge', { at: [-50, 0] }],
    ['is above the screen and below the top of a scrolled page', { at: [0, -500] }],
    ['is right of the screen, as the next slide of a carousel is', { at: [5000, 0] }],
    ['is drawn although CSS gives it a width of 0, as `min-width: 100%` fills a box', { box: [300, 200], css: { width: '0px' } }],
    ['is drawn although CSS gives it a height of 0', { box: [300, 200], css: { height: '0px' } }],
    // the side that CSS gives 0 is the one that has to be drawn 0
    ['is drawn wide although CSS gives it a width of 0, with no height', { box: [300, 0], css: { width: '0px' } }],
    ['is drawn high although CSS gives it a height of 0, with no width', { box: [0, 200], css: { height: '0px' } }],
    ['lies above the screen in a box that scrolls', { at: [0, -9999], within: [{ overflowY: 'auto' }] }],
    ['lies left in a box that hides what overflows, as a slide gone by', { at: [-9999, 0], within: [{}, { overflowX: 'hidden', overflowY: 'hidden' }] }],
    ['lies left in a box that a transform moved', { at: [-9999, 0], within: [{ transform: 'matrix(1, 0, 0, 1, -9999, 0)' }] }],
    ['was moved left by its own transform', { at: [-9999, 0], style: { translate: '-9999px' } }],
    // a tag that asks for a pixel says nothing about a picture that the page sizes itself
    ['asks for 0 by 0 but is sized inline, drawn as its words', { box: WORDS, attributes: ASKS_0, inline: { width: '100%', height: 'auto' } }],
    ['asks for 0 by 0 but is sized inline, drawn 0 by 0 as with empty alt words', { box: [0, 0], attributes: ASKS_0, inline: { width: '100%', height: 'auto' } }],
    ['asks for 0 by 0 but is sized inline, drawn 16 by 16 as with no alt', { box: [16, 16], attributes: ASKS_0, inline: { width: '100%', height: 'auto' } }],
    ['asks for 0 by 0 but has a srcset', { box: WORDS, attributes: { ...ASKS_0, srcset: 'a.png 1x' } }],
    ['asks for 0 by 0 but has sizes', { box: WORDS, attributes: { ...ASKS_0, sizes: '100vw' } }],
    ['asks for 1 by 1 but is given 300 by 200 inline', { box: [300, 200], attributes: ASKS_1, inline: { width: '300px', height: '200px' }, css: { width: '300px', height: '200px' } }],
    ['asks for 1 by 1 but is given only a height inline', { box: WORDS, attributes: ASKS_1, inline: { height: '200px' } }],
    ['asks for a width of 1 but is computed 2 px wide, as by a style sheet', { box: [2, 150], attributes: { width: '1' }, css: { width: '2px' } }],
    ['asks for a height of 0 but is computed 200 px high, as by a style sheet', { box: [300, 200], attributes: { height: '0' }, css: { height: '200px' } }],
  ])('is reported when it %s', async (_name, image) => {
    expect(await findings([{ url: `${CDN}/a.png`, status: 404 }], [{ src: `${CDN}/a.png`, ...image }])).toHaveLength(1);
  });
});

describe('an image of another origin that leaves no gap', () => {
  const failed: Answer = { url: `${CDN}/p.gif`, status: 403 };

  it.each<[string, Image[]]>([
    ['is on no img element, as a beacon or a CSS picture', []],
    ['is a pixel by its attributes', [{ src: `${CDN}/p.gif`, box: [0, 0], attributes: { width: '1', height: '1' } }]],
    ['is a pixel by its box', [{ src: `${CDN}/p.gif`, box: [1, 1] }]],
    // with alt words neither the box nor the computed size tells a pixel from a picture: what the tag asks is what is left
    ['asks for 1 by 1 and is drawn as its words', [{ src: `${CDN}/p.gif`, box: WORDS, attributes: ASKS_1 }]],
    ['asks for 0 by 0 and is drawn as its words', [{ src: `${CDN}/p.gif`, box: WORDS, attributes: ASKS_0 }]],
    ['asks for a width of 1 only', [{ src: `${CDN}/p.gif`, box: [300, 200], attributes: { width: '1' } }]],
    ['asks for 1 by 1, with inline sizes of auto and 1 px', [{ src: `${CDN}/p.gif`, box: WORDS, attributes: ASKS_1, inline: { width: 'auto', height: '1px' } }]],
    ['asks for 0 by 0, with inline sizes of 0', [{ src: `${CDN}/p.gif`, box: WORDS, attributes: ASKS_0, inline: { width: '0px', height: '0px' } }]],
    ['asks for 1 by 1 and is computed 1 by 1', [{ src: `${CDN}/p.gif`, box: WORDS, attributes: ASKS_1, css: { width: '1px', height: '1px' } }]],
    ['is drawn 1 px wide, although the page sizes it', [{ src: `${CDN}/p.gif`, box: [1, 150], attributes: { width: '1', srcset: 'p.gif 1x' }, inline: { height: '150px' } }]],
    ['is hidden', [{ src: `${CDN}/p.gif`, hidden: true }]],
    ['lies wholly left of the document', [{ src: `${CDN}/p.gif`, at: [-9999, 0] }]],
    ['lies wholly above the document', [{ src: `${CDN}/p.gif`, at: [0, -9999] }]],
    ['lies left of the document with the box that holds it', [{ src: `${CDN}/p.gif`, at: [-9999, 0], within: [{}] }]],
    ['lies left of a document whose body hides what overflows', [{ src: `${CDN}/p.gif`, at: [-9999, 0], body: { overflowX: 'hidden', overflowY: 'hidden' } }]],
    ['has a width of 0 from CSS', [{ src: `${CDN}/p.gif`, box: [0, 150], css: { width: '0px' } }]],
    ['has a height of 0 from CSS', [{ src: `${CDN}/p.gif`, box: [200, 0], css: { height: '0px' } }]],
    ['is capped at a width of 0', [{ src: `${CDN}/p.gif`, box: [0, 150], css: { 'max-width': '0px' } }]],
    ['loaded after all, on a second try', [{ src: `${CDN}/p.gif`, naturalWidth: 300 }]],
    ['is still loading', [{ src: `${CDN}/p.gif`, complete: false }]],
  ])('is not reported when it %s', async (_name, images) => {
    expect(await findings([failed], images)).toEqual([]);
  });

  it.each<[string, Answer]>([
    ['the page stopped asking for', { url: `${CDN}/p.gif`, failure: 'net::ERR_ABORTED' }],
    ['that was blocked on this side', { url: `${CDN}/p.gif`, failure: 'net::ERR_BLOCKED_BY_CLIENT' }],
    ['that is no image', { url: `${CDN}/p.gif`, status: 403, type: 'font' }],
  ])('is not reported for a request %s', async (_name, answer) => {
    expect(await findings([answer], [{ src: `${CDN}/p.gif` }])).toEqual([]);
  });
});

describe('a page that cannot be asked for its images', () => {
  const failing = async (evaluate: () => Promise<unknown>) => {
    const context = emitter();
    const page = { ...emitter(), context: () => context, evaluate };
    const check = failedRequests.create({ origin: APP, suppressions: [], phase: () => 'load' } as unknown as CheckContext);
    await check.setup(page as unknown as Page);
    for (const [url, status] of [[`${CDN}/a.png`, 403], [`${APP}/own.png`, 404]] as const) {
      const request = { url: () => url, method: () => 'GET', resourceType: () => 'image', headers: () => ({}), failure: () => null, redirectedFrom: () => null };
      page.emit('response', { status: () => status, request: () => request });
    }
    return { check, collect: check.collect(page as unknown as Page) };
  };

  it('still reports what it heard when the read fails, and says which part it did not read', async () => {
    const { check, collect } = await failing(async () => {
      throw new Error('page.evaluate: Target page has been closed\n    at somewhere');
    });

    await collect;

    expect((await check.evaluate()).map((f) => f.target)).toEqual(['GET /own.png 404']);
    expect(check.warnings?.()).toEqual(['failed-requests: images of other sites could not be read: page.evaluate: Target page has been closed']);
  });

  it('gives up on a read that never answers, so that no pass waits for ever', async () => {
    vi.useFakeTimers();
    try {
      const { check, collect } = await failing(() => new Promise(() => {}));
      let done = false;
      void collect.then(() => (done = true));

      await vi.advanceTimersByTimeAsync(5000);

      expect(done).toBe(true);
      expect((await check.evaluate()).map((f) => f.target)).toEqual(['GET /own.png 404']);
      expect(check.warnings?.()).toEqual(['failed-requests: images of other sites could not be read: no answer from the page within 5 s']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a failed image of another origin whose path holds a token', () => {
  // the shape of a private file on a CDN: nothing in the path says that the run of hex is a secret
  const secret = '9f8c2d1a7b6e5f4c3d2a1b0c9e8f7a6d';
  const src = `${CDN}/private/${secret}/avatar.png`;

  it('is reported with that part masked, in the message and the address of the request', async () => {
    const found = await findings([{ url: src, status: 403 }], [{ src }]);
    const report = buildReport(outcome(found.map((f) => ({ ...f, checkId: 'failed-requests', route: '/a', url: 'http://app.test/a', viewport: 375, specId: 'a', evidence: {} }))), meta, { baseline: null, specs: [] });

    expect(report.findings[0]?.message).toBe(`Cross-origin image ${CDN}/private/REDACTED/avatar.png failed: 403 ${NOTE}`);
    expect(report.findings[0]?.request?.url).toBe(`${CDN}/private/REDACTED/avatar.png`);
    expect(JSON.stringify(report)).not.toContain(secret);
  });

  it.each(['/assets/logo.svg', '/images/summer-sale-banner-2024.png'])('leaves %s, a file name of words, as it is', async (path) => {
    const found = await findings([{ url: `${CDN}${path}`, status: 403 }], [{ src: `${CDN}${path}` }]);

    expect(found[0]?.request?.url).toBe(`${CDN}${path}`);
  });

  it.each([
    ['/img/hero.3f2b8c1e9a4d4e6f.jpg'],
    ['/img/hero-3f2b8c1e9a4d4e6f8b2a.webp'],
    [`/media/${secret}.png`],
    ['/wp-content/uploads/2024/06/IMG_20240612_101112.jpg'],
    ['/img/hero.3f2b8c1e9a4d4e6f@2x.png'],
  ])('keeps the hash of a file name, which opens nothing: %s', async (path) => {
    const found = await findings([{ url: `${CDN}${path}`, status: 403 }], [{ src: `${CDN}${path}` }]);

    expect(found[0]?.request?.url).toBe(`${CDN}${path}`);
  });

  it.each([
    // a file in a folder that is itself the token goes with it, and so does one that follows a word such as share
    [`/private/${secret}/hero.3f2b8c1e9a4d4e6f.jpg`, '/private/REDACTED/REDACTED'],
    [`/share/${secret}.png`, '/share/REDACTED'],
    [`/reset/MQ/${secret}.png`, '/reset/MQ/REDACTED'],
    [`/img/jane%40example.test.png`, '/img/REDACTED'],
    // a last segment with no file ending is no file name
    ['/photo-1506744038136-46273834b3fb', '/REDACTED'],
  ])('masks %s', async (path, shown) => {
    const found = await findings([{ url: `${CDN}${path}`, status: 403 }], [{ src: `${CDN}${path}` }]);

    expect(found[0]?.request?.url).toBe(`${CDN}${shown}`);
  });

  it('keeps the target it had, so the baseline still matches it', async () => {
    const found = await findings([{ url: src, status: 403 }], [{ src }]);

    expect(found.map((f) => f.target)).toEqual([`GET img.example.test/private/${secret}/avatar.png 403`]);
  });
});
