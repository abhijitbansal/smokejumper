import { fc, test } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { redactText, type RequestLogEntry } from '@smokejumper/core';
import { DEFAULT_PERF, DEV_SERVER_SKIPPED, PERF_AUDITS } from '@smokejumper/spec';
import { auditBudgets, auditImages, auditRequests, auditUnusedJs, unusedBytes, type ImageSample } from '../src/perf-audits';
import { e, opts } from './perf-audits-shared';

describe('unusedBytes', () => {
  it('applies ranges in the order given, a later one overwriting an earlier one', () => {
    // the top-level function covers the file, a nested function that never ran is carved out of it
    expect(unusedBytes(100, [{ ranges: [{ startOffset: 0, endOffset: 100, count: 1 }, { startOffset: 20, endOffset: 60, count: 0 }] }])).toBe(40);
    // a later function can mark an earlier unused span used again
    expect(unusedBytes(100, [{ ranges: [{ startOffset: 0, endOffset: 100, count: 0 }] }, { ranges: [{ startOffset: 10, endOffset: 30, count: 2 }] }])).toBe(80);
  });

  it('counts offsets that no range covers as unused', () => {
    expect(unusedBytes(50, [])).toBe(50);
    expect(unusedBytes(0, [])).toBe(0);
    expect(unusedBytes(100, [{ ranges: [{ startOffset: 0, endOffset: 30, count: 1 }] }])).toBe(70);
  });

  it('ignores the part of a range past the end of the source', () => {
    expect(unusedBytes(10, [{ ranges: [{ startOffset: 5, endOffset: 500, count: 1 }] }])).toBe(5);
  });
});

describe('auditUnusedJs', () => {
  const script = (sourceLength: number, unused: number, url = 'http://app.test/_next/static/chunks/app.js') => ({ url, sourceLength, unused });
  const fired = (sourceLength: number, unused: number): string[] =>
    auditUnusedJs([script(sourceLength, unused)], { origin: opts.origin, thresholds: DEFAULT_PERF }).map((i) => i.ruleId);

  it.each<[string, number, number]>([
    ['66.7 percent and 390.6 KB unused', 600_000, 400_000],
    ['one unused byte past 60 percent of a file over 250 KB unused', 426_668, 256_001],
    ['one unused byte past the 250 KB floor of a mostly unused file', 300_000, 256_001],
  ])('fires on %s', (_name, sourceLength, unused) => {
    expect(fired(sourceLength, unused)).toEqual(['unused-js']);
  });

  it.each<[string, number, number]>([
    ['the measured Next chunk: 67 percent but 150.4 KB unused', 229_281, 153_992],
    ['exactly 60 percent', 1_000_000, 600_000],
    ['one byte under 60 percent of a file over 250 KB unused', 426_668, 256_000],
    ['exactly the 250 KB floor of a mostly unused file', 300_000, 256_000],
    ['a fully used file', 600_000, 0],
    ['an empty file', 0, 0],
  ])('does not fire on %s', (_name, sourceLength, unused) => {
    expect(fired(sourceLength, unused)).toEqual([]);
  });

  it('reports the percent, the limit and the sizes of the script', () => {
    const [issue] = auditUnusedJs([script(600_000, 400_000, 'http://app.test/js/app.js?v=2')], { origin: opts.origin, thresholds: DEFAULT_PERF });
    expect(issue).toEqual({
      ruleId: 'unused-js',
      severity: 'low',
      target: 'unused-js /js/app.js?v=2',
      message: '/js/app.js?v=2 is 67% unused on this page (390.6 KB of 585.9 KB)',
      actual: 67,
      threshold: 60,
      unit: 'percent',
      url: 'http://app.test/js/app.js?v=2',
      path: '/js/app.js?v=2',
    });
  });

  const audited = (url: string, apiOrigins: string[] = []) =>
    auditUnusedJs([{ url, sourceLength: 1_000_000, unused: 900_000 }], { origin: 'http://app.test', apiOrigins, thresholds: DEFAULT_PERF }).length;

  it('leaves out the script of another site, unless it is a named origin', () => {
    expect([audited('http://cdn.vendor.test/v.js'), audited('http://cdn.vendor.test/v.js', ['http://cdn.vendor.test'])]).toEqual([0, 1]);
  });

  it('names the host of a script from another origin of the site, as the other audits do', () => {
    const [issue] = auditUnusedJs([script(600_000, 400_000, 'http://cdn.app.test/v.js')], { origin: opts.origin, thresholds: DEFAULT_PERF });
    expect(issue).toMatchObject({ target: 'unused-js cdn.app.test/v.js', path: '/v.js' });
  });

  it('moves with the configured percent and floor', () => {
    const at = (over: Partial<typeof DEFAULT_PERF>) =>
      auditUnusedJs([script(1_000_000, 600_000)], { origin: opts.origin, thresholds: { ...DEFAULT_PERF, ...over } }).map((i) => i.ruleId);
    expect([at({ unusedJsPercent: 59 }), at({ unusedJsPercent: 60 }), at({ unusedJsPercent: 59, unusedJsMinKb: 585 }), at({ unusedJsPercent: 59, unusedJsMinKb: 586 })]).toEqual([
      ['unused-js'],
      [],
      ['unused-js'],
      [],
    ]);
  });

  it('gives one issue for a script loaded twice, the one with more unused', () => {
    const issues = auditUnusedJs([script(600_000, 400_000), script(600_000, 500_000)], { origin: opts.origin, thresholds: DEFAULT_PERF });
    expect(issues.map((i) => i.actual)).toEqual([83]);
  });

  it('skips a url it cannot read', () => {
    expect(auditUnusedJs([script(600_000, 400_000, 'not a url')], { origin: opts.origin, thresholds: DEFAULT_PERF })).toEqual([]);
  });
});

describe('auditImages', () => {
  const PHOTO = 'http://app.test/photo.bmp';
  const photoEntry = (over: Partial<RequestLogEntry> = {}): RequestLogEntry =>
    e({ url: PHOTO, resourceType: 'image', bodyBytes: 360_054, contentType: 'image/bmp', ...over });
  const img = (over: Partial<ImageSample> = {}): ImageSample => ({
    src: PHOTO,
    naturalWidth: 400,
    naturalHeight: 300,
    renderedWidth: 100,
    renderedHeight: 75,
    top: 10,
    lazy: false,
    selector: 'main > img',
    ...over,
  });
  const imageOpts = { origin: opts.origin, viewportHeight: 900, devicePixelRatio: 1, thresholds: DEFAULT_PERF };
  const ids = (image: ImageSample, log: RequestLogEntry[] = [photoEntry()], over: Partial<typeof imageOpts> = {}): string[] =>
    auditImages([image], log, { ...imageOpts, ...over }).map((i) => i.ruleId);

  it.each<[string, ImageSample, RequestLogEntry[], Partial<typeof imageOpts>, string[]]>([
    ['400x300 shown at 100x75 (16 times the pixels)', img(), [photoEntry()], {}, ['oversized-image']],
    ['200x200 shown at 100x100 (exactly 4 times)', img({ naturalWidth: 200, naturalHeight: 200, renderedWidth: 100, renderedHeight: 100 }), [photoEntry()], {}, []],
    ['201x200 shown at 100x100 (just over 4 times)', img({ naturalWidth: 201, naturalHeight: 200, renderedWidth: 100, renderedHeight: 100 }), [photoEntry()], {}, ['oversized-image']],
    ['a device pixel ratio of 2 (the image is needed at 4 times the pixels)', img(), [photoEntry()], { devicePixelRatio: 2 }, []],
    // 500x100 shown at 100x100 needs a fifth of its pixels, so a right-sized copy saves four fifths of the body
    ['a right-sized copy would save exactly 100 KB', img({ naturalWidth: 500, naturalHeight: 100, renderedWidth: 100, renderedHeight: 100 }), [photoEntry({ bodyBytes: 128_000 })], {}, ['oversized-image']],
    ['a right-sized copy would save just under 100 KB', img({ naturalWidth: 500, naturalHeight: 100, renderedWidth: 100, renderedHeight: 100 }), [photoEntry({ bodyBytes: 127_999 })], {}, []],
    ['a large body that is mostly needed', img({ naturalWidth: 500, naturalHeight: 100, renderedWidth: 100, renderedHeight: 100 }), [photoEntry({ bodyBytes: 110_000 })], {}, []],
  ])('oversized-image: %s', (_name, image, log, over, expected) => {
    expect(ids(image, log, over)).toEqual(expected);
  });

  it.each<[number, string[]]>([
    [204_800, []],
    [204_801, ['oversized-image']],
  ])('oversized-image: a body of %i bytes with a configured floor of 200 KB', (bodyBytes, expected) => {
    expect(ids(img(), [photoEntry({ bodyBytes })], { thresholds: { ...DEFAULT_PERF, oversizedImageMinKb: 200 } })).toEqual(expected);
  });

  it.each<[string, ImageSample, RequestLogEntry[], string[]]>([
    ['exactly two viewport heights down', img({ renderedWidth: 400, renderedHeight: 300, top: 1800 }), [photoEntry()], []],
    ['one pixel past two viewport heights', img({ renderedWidth: 400, renderedHeight: 300, top: 1801 }), [photoEntry()], ['lazy-offscreen']],
    ['far down with loading="lazy"', img({ renderedWidth: 400, renderedHeight: 300, top: 5000, lazy: true }), [photoEntry()], []],
    ['far down with a body of exactly 10 KB', img({ renderedWidth: 400, renderedHeight: 300, top: 5000 }), [photoEntry({ bodyBytes: 10_240 })], []],
    ['far down with a body of 10 KB and one byte', img({ renderedWidth: 400, renderedHeight: 300, top: 5000 }), [photoEntry({ bodyBytes: 10_241 })], ['lazy-offscreen']],
  ])('lazy-offscreen: %s', (_name, image, log, expected) => {
    expect(ids(image, log)).toEqual(expected);
  });

  it('gives both rules for a large image shown small far down the page, oversized-image first', () => {
    expect(ids(img({ top: 5000 }))).toEqual(['oversized-image', 'lazy-offscreen']);
  });

  it.each<[string, ImageSample, RequestLogEntry[]]>([
    ['a data: source', img({ src: 'data:image/png;base64,AAAA', top: 5000 }), [photoEntry()]],
    ['a blob: source with a log entry', img({ src: 'blob:http://app.test/0b0b', top: 5000 }), [photoEntry({ url: 'blob:http://app.test/0b0b' })]],
    ['a data: source with a log entry', img({ src: 'data:image/png;base64,AAAA', top: 5000 }), [photoEntry({ url: 'data:image/png;base64,AAAA' })]],
    ['a source that is not a url', img({ src: 'not a url', top: 5000 }), [photoEntry({ url: 'not a url' })]],
    ['no log entry for the source', img({ top: 5000 }), []],
    ['a log entry for another url', img({ top: 5000 }), [photoEntry({ url: 'http://app.test/other.bmp' })]],
    ['a 404 answer', img({ top: 5000 }), [photoEntry({ status: 404 })]],
    ['a 3xx answer', img({ top: 5000 }), [photoEntry({ status: 304 })]],
    ['a log entry that never finished', img({ top: 5000 }), [photoEntry({ status: undefined })]],
    ['an SVG', img({ top: 5000 }), [photoEntry({ contentType: 'image/svg+xml' })]],
    ['an SVG with a charset', img({ top: 5000 }), [photoEntry({ contentType: 'image/svg+xml; charset=utf-8' })]],
    ['a rendered size of 0x0', img({ renderedWidth: 0, renderedHeight: 0 }), [photoEntry()]],
    ['a natural width of 0 (a broken image)', img({ naturalWidth: 0, top: 5000 }), [photoEntry()]],
  ])('reports nothing for %s', (_name, image, log) => {
    expect(auditImages([image], log, imageOpts)).toEqual([]);
  });

  it('reads an image whose log entry has no body size or content type as no issue', () => {
    expect(ids(img({ top: 5000 }), [e({ url: PHOTO, resourceType: 'image' })])).toEqual([]);
  });

  it('audits an image whose response had no content-type header, as a raster image', () => {
    expect(ids(img({ top: 5000 }), [photoEntry({ contentType: undefined })])).toEqual(['oversized-image', 'lazy-offscreen']);
  });

  it('joins the image to the log by the redacted source', () => {
    const secret = 'http://app.test/photo.bmp?token=abcdef0123456789abcdef0123456789';
    const logged = redactText(secret);
    expect(logged).not.toBe(secret);
    expect(ids(img({ src: secret }), [photoEntry({ url: logged })])).toEqual(['oversized-image']);
    // positive control: the unredacted url is not what the log holds
    expect(ids(img({ src: secret }), [photoEntry({ url: secret })])).toEqual([]);
  });

  it('describes the oversized image with its selector, ratio and size', () => {
    const [issue] = auditImages([img()], [photoEntry()], imageOpts);
    expect(issue).toEqual({
      ruleId: 'oversized-image',
      severity: 'low',
      target: 'oversized-image /photo.bmp',
      message: 'Image /photo.bmp is 400x300 but shown at 100x75 (16.0 times the pixels needed), 351.6 KB',
      actual: 16,
      threshold: 4,
      unit: 'ratio',
      url: PHOTO,
      path: '/photo.bmp',
      selector: 'main > img',
    });
  });

  it('rounds the ratio to one decimal', () => {
    const [issue] = auditImages([img({ naturalWidth: 201, naturalHeight: 200, renderedWidth: 100, renderedHeight: 100 })], [photoEntry()], imageOpts);
    expect(issue).toMatchObject({ actual: 4, message: expect.stringContaining('(4.0 times the pixels needed)') });
    const [other] = auditImages([img({ naturalWidth: 230, naturalHeight: 200, renderedWidth: 100, renderedHeight: 100 })], [photoEntry()], imageOpts);
    expect(other).toMatchObject({ actual: 4.6 });
  });

  it('describes the lazy-offscreen image with its distance, the limit and the selector', () => {
    const [issue] = auditImages([img({ renderedWidth: 400, renderedHeight: 300, top: 4012.4, selector: 'footer img' })], [photoEntry()], imageOpts);
    expect(issue).toEqual({
      ruleId: 'lazy-offscreen',
      severity: 'info',
      target: 'lazy-offscreen /photo.bmp',
      message: 'Image /photo.bmp starts 4012 px down the page and has no loading="lazy"',
      actual: 4012,
      threshold: 1800,
      unit: 'px',
      url: PHOTO,
      path: '/photo.bmp',
      selector: 'footer img',
    });
  });

  it('names the host of an image from another origin', () => {
    const cdn = 'http://cdn.test/photo.bmp';
    const [issue] = auditImages([img({ src: cdn })], [photoEntry({ url: cdn })], imageOpts);
    expect(issue).toMatchObject({ target: 'oversized-image cdn.test/photo.bmp', path: '/photo.bmp' });
  });

  it('moves with the configured thresholds', () => {
    const at = (over: Partial<typeof DEFAULT_PERF>) => ids(img({ top: 5000 }), [photoEntry()], { thresholds: { ...DEFAULT_PERF, ...over } });
    expect(at({ oversizedImageRatio: 16 })).toEqual(['lazy-offscreen']);
    expect(at({ oversizedImageMinKb: 352 })).toEqual(['lazy-offscreen']);
    expect(at({ lazyImageMinKb: 352 })).toEqual(['oversized-image']);
  });

  it('gives one issue for an image shown twice, the larger ratio, and keeps the order by target', () => {
    const second = 'http://app.test/a.bmp';
    const issues = auditImages(
      [img({ selector: 'a' }), img({ selector: 'b', renderedWidth: 50, renderedHeight: 37 }), img({ src: second })],
      [photoEntry(), photoEntry({ url: second })],
      imageOpts,
    );
    expect(issues.map((i) => [i.target, i.selector])).toEqual([
      ['oversized-image /a.bmp', 'main > img'],
      ['oversized-image /photo.bmp', 'b'],
    ]);
  });

  test.prop(
    [
      fc.record({
        src: fc.constantFrom(PHOTO, 'data:image/png;base64,AAAA', 'blob:http://app.test/x'),
        naturalWidth: fc.integer({ min: 0, max: 5000 }),
        naturalHeight: fc.integer({ min: 0, max: 5000 }),
        renderedWidth: fc.integer({ min: 0, max: 2000 }),
        renderedHeight: fc.integer({ min: 0, max: 2000 }),
        top: fc.integer({ min: 0, max: 100_000 }),
        lazy: fc.boolean(),
        selector: fc.constant('img'),
      }),
    ],
    { numRuns: 300 },
  )('an image with no log entry never gives an issue', (image) => {
    expect(auditImages([image], [], imageOpts)).toEqual([]);
  });
});

describe('auditBudgets', () => {
  const m = { lcpMs: 2500, cls: 0.1, transferBytes: 1500 * 1024, requests: 80 };
  const b = { lcpMs: 2500, cls: 0.1, transferKb: 1500, requests: 80 };

  it('is silent at each budget and fires just over it', () => {
    expect(auditBudgets(b, m)).toEqual([]);
    expect(
      auditBudgets(b, { lcpMs: 2500.6, cls: 0.1001, transferBytes: 1500 * 1024 + 1, requests: 81 }).map((i) => [i.ruleId, i.target, i.severity, i.threshold]),
    ).toEqual([
      ['budget-lcp', 'budget:lcpMs', 'medium', 2500],
      ['budget-cls', 'budget:cls', 'medium', 0.1],
      ['budget-transfer', 'budget:transferKb', 'medium', 1500 * 1024],
      ['budget-requests', 'budget:requests', 'medium', 80],
    ]);
  });

  it('checks only the budgets that are set, and never a null LCP', () => {
    expect(auditBudgets({ requests: 1 }, { ...m, lcpMs: 99999 }).map((i) => i.ruleId)).toEqual(['budget-requests']);
    expect(auditBudgets({ lcpMs: 1 }, { ...m, lcpMs: null })).toEqual([]);
    expect(auditBudgets({}, m)).toEqual([]);
  });

  it('compares the LCP rounded to a whole millisecond, as the report shows it', () => {
    expect(auditBudgets({ lcpMs: 2500 }, { ...m, lcpMs: 2500.4 })).toEqual([]);
    expect(auditBudgets({ lcpMs: 2500 }, { ...m, lcpMs: 2500.5 }).map((i) => i.ruleId)).toEqual(['budget-lcp']);
  });

  it('cls: 0 fires on any shift, and requests: 1 fires at 2 and not at 1', () => {
    expect(auditBudgets({ cls: 0 }, { ...m, cls: 0 })).toEqual([]);
    expect(auditBudgets({ cls: 0 }, { ...m, cls: 0.0001 }).map((i) => i.ruleId)).toEqual(['budget-cls']);
    expect(auditBudgets({ requests: 1 }, { ...m, requests: 1 })).toEqual([]);
    expect(auditBudgets({ requests: 1 }, { ...m, requests: 2 }).map((i) => i.ruleId)).toEqual(['budget-requests']);
  });

  it('words each message with the measured value, the budget and the unit, and records actual, threshold and unit', () => {
    const issues = auditBudgets(b, { lcpMs: 3120.4, cls: 0.123456, transferBytes: 2048 * 1024 + 512, requests: 95 });
    expect(issues.map((i) => i.message)).toEqual([
      'LCP 3120 ms is over the budget of 2500 ms',
      'CLS 0.1235 is over the budget of 0.1',
      'The page transfers 2048.5 KB, over the budget of 1500 KB',
      'The page makes 95 requests, over the budget of 80',
    ]);
    expect(issues.map((i) => [i.actual, i.unit])).toEqual([
      [3120, 'ms'],
      [0.123456, 'score'],
      [2048 * 1024 + 512, 'bytes'],
      [95, 'count'],
    ]);
    // a budget finding has no resource, so no url, path or selector
    expect(issues.map((i) => [i.url, i.path, i.selector])).toEqual([[undefined, undefined, undefined], [undefined, undefined, undefined], [undefined, undefined, undefined], [undefined, undefined, undefined]]);
  });

  it('trims a whole CLS to no trailing decimals', () => {
    expect(auditBudgets({ cls: 0.1 }, { ...m, cls: 0.5 })[0]?.message).toBe('CLS 0.5 is over the budget of 0.1');
  });
});

describe('auditRequests properties', () => {
  const urls = ['http://app.test/a.js', 'http://app.test/api/x', 'http://api.test/y', 'http://other.test/z', 'http://app.test/img.png'];
  const entry = fc.record(
    {
      method: fc.constantFrom('GET', 'POST'),
      url: fc.constantFrom(...urls),
      status: fc.integer({ min: 100, max: 599 }),
      resourceType: fc.constantFrom('script', 'stylesheet', 'image', 'font', 'media', 'fetch', 'xhr', 'document', 'websocket', 'eventsource'),
      phase: fc.constant('load'),
      failure: fc.constant('net::ERR_FAILED'),
      ms: fc.integer({ min: 0, max: 60_000 }),
      pendingMs: fc.integer({ min: 0, max: 60_000 }),
      transferBytes: fc.integer({ min: 0, max: 5_000_000 }),
      bodyBytes: fc.integer({ min: 0, max: 5_000_000 }),
      contentType: fc.constantFrom('application/json', 'text/css', 'image/png', 'text/event-stream'),
      contentEncoding: fc.constantFrom('', 'gzip', 'identity'),
      cacheControl: fc.constantFrom('', 'no-store', 'max-age=600'),
      fromCache: fc.boolean(),
      renderBlocking: fc.boolean(),
    },
    { requiredKeys: ['method', 'url', 'resourceType', 'phase'] },
  );

  test.prop([fc.array(entry, { maxLength: 12 })], { numRuns: 300 })('with devServer no issue is of a rule in DEV_SERVER_SKIPPED', (log) => {
    const skipped: readonly string[] = DEV_SERVER_SKIPPED;
    const ruleIds = auditRequests(log, { ...opts, devServer: true }).map((i) => i.ruleId);
    expect(ruleIds.filter((id) => skipped.includes(id))).toEqual([]);
  });

  const neverCounted: Array<(e: RequestLogEntry) => RequestLogEntry> = [
    (x) => ({ ...x, failure: 'net::ERR_FAILED' }),
    (x) => ({ ...x, resourceType: 'media' }),
    (x) => ({ ...x, resourceType: 'websocket' }),
    (x) => ({ ...x, resourceType: 'eventsource' }),
    (x) => ({ ...x, contentType: 'text/event-stream' }),
  ];

  test.prop([fc.array(fc.tuple(entry, fc.constantFrom(...neverCounted)), { maxLength: 12 })], { numRuns: 300 })(
    'slow-request never reads a failed request, media, a stream or a path of perf.longRequests, finished or not',
    (pairs) => {
      const log = pairs.map(([x, never]) => never(x));
      expect(auditRequests(log, opts).filter((i) => i.ruleId === 'slow-request')).toEqual([]);
    },
  );

  test.prop([fc.array(entry, { maxLength: 12 })], { numRuns: 300 })('slow-request reads nothing when perf.longRequests lists every path', (log) => {
    expect(auditRequests(log, { ...opts, longRequests: ['/**'] }).filter((i) => i.ruleId === 'slow-request')).toEqual([]);
  });

  test.prop([fc.array(entry, { maxLength: 12 }), fc.boolean()], { numRuns: 300 })(
    'slow-request gates only for a finished own-origin request over the fail limit, and a pending one only warns',
    (log, devServer) => {
      const issues = auditRequests(log, { ...opts, devServer }).filter((i) => i.ruleId === 'slow-request');
      for (const issue of issues) {
        expect(issue.target.startsWith(`slow-request ${issue.band} `)).toBe(true);
        if (issue.pending) expect([issue.band, issue.gates, issue.severity]).toEqual(['warn', undefined, 'medium']);
        if (issue.gates) {
          expect([issue.band, issue.severity, issue.pending]).toEqual(['fail', 'high', undefined]);
          expect(issue.actual).toBeGreaterThan(opts.thresholds.slowFailMs);
          expect([opts.origin, ...opts.apiOrigins]).toContain(new URL(issue.url as string).origin);
        } else {
          expect(issue.band).toBe('warn');
        }
      }
    },
  );

  test.prop([fc.array(entry, { maxLength: 12 }), fc.boolean()], { numRuns: 300 })('issues are unique by rule and target and ordered by PERF_AUDITS', (log, devServer) => {
    const issues = auditRequests(log, { ...opts, devServer });
    const keys = issues.map((i) => `${i.ruleId} ${i.target}`);
    expect(new Set(keys).size).toBe(keys.length);
    const order = issues.map((i) => (PERF_AUDITS as readonly string[]).indexOf(i.ruleId));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});
