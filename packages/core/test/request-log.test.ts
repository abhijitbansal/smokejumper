import type { Page, Request as PwRequest } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { pairResourceTiming, READ_SETTLE_MS, recordRequests, REQUEST_LOG_KEYS, timingFrom, type ResourceTimingSample } from '../src/request-log';

describe('timingFrom', () => {
  it('rounds each phase and gives null for a phase Chromium did not measure', () => {
    expect(
      timingFrom({ domainLookupStart: 1, domainLookupEnd: 4, connectStart: 4, connectEnd: 10, requestStart: 10.4, responseStart: 52.6, responseEnd: 60 }),
    ).toEqual({ dnsMs: 3, connectMs: 6, ttfbMs: 42, downloadMs: 7 });
    expect(
      timingFrom({ domainLookupStart: -1, domainLookupEnd: -1, connectStart: -1, connectEnd: -1, requestStart: 5, responseStart: 9, responseEnd: -1 }),
    ).toEqual({ dnsMs: null, connectMs: null, ttfbMs: 4, downloadMs: null });
  });

  it('gives null for a phase whose end is before its start, and 0 for an equal pair', () => {
    expect(
      timingFrom({ domainLookupStart: 5, domainLookupEnd: 3, connectStart: 2, connectEnd: 2, requestStart: 8, responseStart: 7, responseEnd: 9 }),
    ).toEqual({ dnsMs: null, connectMs: 0, ttfbMs: null, downloadMs: 2 });
  });
});

describe('pairResourceTiming', () => {
  const s = (startTime: number, transferSize: number): ResourceTimingSample => ({
    name: 'http://h/a.json',
    initiatorType: 'fetch',
    renderBlockingStatus: 'non-blocking',
    transferSize,
    decodedBodySize: 1200,
    startTime,
  });

  it('pairs the k-th request of a URL with its k-th sample by start time', () => {
    expect(pairResourceTiming(['http://h/a.json', 'http://h/b.js', 'http://h/a.json'], [s(50, 0), s(10, 300)])).toEqual([
      { initiatorType: 'fetch', renderBlocking: false, fromCache: false },
      undefined,
      { initiatorType: 'fetch', renderBlocking: false, fromCache: true },
    ]);
  });

  it('gives undefined for a request that has no sample left', () => {
    expect(pairResourceTiming(['http://h/a.json', 'http://h/a.json'], [s(10, 300)])).toEqual([
      { initiatorType: 'fetch', renderBlocking: false, fromCache: false },
      undefined,
    ]);
  });

  it('reads a blocking status, and no cache hit from a cross-origin sample with both sizes 0', () => {
    expect(
      pairResourceTiming(
        ['http://h/x.css'],
        [{ name: 'http://h/x.css', initiatorType: 'link', renderBlockingStatus: 'blocking', transferSize: 0, decodedBodySize: 0, startTime: 1 }],
      ),
    ).toEqual([{ initiatorType: 'link', renderBlocking: true, fromCache: false }]);
  });

  it('treats a sample with no render blocking status as not blocking', () => {
    const sample: ResourceTimingSample = { name: 'http://h/i.png', initiatorType: 'img', transferSize: 10, decodedBodySize: 10, startTime: 1 };
    expect(pairResourceTiming(['http://h/i.png'], [sample])).toEqual([{ initiatorType: 'img', renderBlocking: false, fromCache: false }]);
  });
});

type Handler = (arg: unknown) => void;

/** The three recorder events of a page, fired by the test; a request is a stub with only what the recorder reads. */
function fakePage(): { page: Page; fire(event: string, arg: unknown): void } {
  const handlers = new Map<string, Handler[]>();
  const page = {
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
  } as unknown as Page;
  return { page, fire: (event, arg) => handlers.get(event)?.forEach((h) => h(arg)) };
}

function fakeRequest(over: { sizes: () => Promise<unknown>; headers?: Record<string, string> }): PwRequest {
  return {
    method: () => 'GET',
    url: () => 'http://h/a.json',
    resourceType: () => 'fetch',
    timing: () => ({ startTime: 0, domainLookupStart: -1, domainLookupEnd: -1, connectStart: -1, connectEnd: -1, requestStart: 1, responseStart: 3, responseEnd: 9 }),
    sizes: over.sizes,
    response: async () => ({ headers: () => over.headers ?? {} }),
  } as unknown as PwRequest;
}

describe('recordRequests with a request that cannot be sized', () => {
  it('settle resolves, the size fields stay out, and the other reads still land', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const req = fakeRequest({
      sizes: () => Promise.reject(new Error('Target page, context or browser has been closed')),
      headers: { 'content-type': 'application/json', 'set-cookie': 'sid=SECRET-SID', 'x-other': 'v' },
    });
    fire('request', req);
    fire('requestfinished', req);
    await expect(recorder.settle()).resolves.toBeUndefined();
    expect(recorder.entries).toEqual([
      {
        method: 'GET', url: 'http://h/a.json', resourceType: 'fetch', phase: 'load',
        ms: expect.any(Number), timing: { dnsMs: null, connectMs: null, ttfbMs: 2, downloadMs: 6 },
        contentType: 'application/json',
      },
    ]);
  });

  it('a request that never finishes keeps its first four fields after settle', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    fire('request', fakeRequest({ sizes: () => new Promise(() => {}) }));
    await recorder.settle();
    expect(recorder.entries.map((e) => Object.keys(e))).toEqual([['method', 'url', 'resourceType', 'phase']]);
  });

  it('settle gives up on a read that never answers after the read timeout, and keeps what landed before it', async () => {
    vi.useFakeTimers();
    try {
      const { page, fire } = fakePage();
      const recorder = recordRequests(page);
      const hung = fakeRequest({ sizes: () => new Promise(() => {}), headers: { 'content-type': 'text/css' } });
      const sized = fakeRequest({ sizes: async () => ({ responseHeadersSize: 200, responseBodySize: 75 }) });
      for (const req of [hung, sized]) {
        fire('request', req);
        fire('requestfinished', req);
      }
      let settled = false;
      const done = recorder.settle().then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(READ_SETTLE_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(settled).toBe(true);
      expect(recorder.entries.map((e) => [e.transferBytes, e.bodyBytes])).toEqual([[undefined, undefined], [275, 75]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('settle does not wait the read timeout when every read answers', async () => {
    vi.useFakeTimers();
    try {
      const { page, fire } = fakePage();
      const recorder = recordRequests(page);
      const req = fakeRequest({ sizes: async () => ({ responseHeadersSize: 1, responseBodySize: 2 }) });
      fire('request', req);
      fire('requestfinished', req);
      await recorder.settle(); // resolves with no timer advanced: it does not sit out the timeout
      expect(recorder.entries[0]?.bodyBytes).toBe(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('writes both size fields when sizes() answers, and neither when a size is unmeasured (-1)', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const sized = fakeRequest({ sizes: async () => ({ responseHeadersSize: 200, responseBodySize: 75 }) });
    const unmeasured = fakeRequest({ sizes: async () => ({ responseHeadersSize: -1, responseBodySize: 75 }) });
    for (const req of [sized, unmeasured]) {
      fire('request', req);
      fire('requestfinished', req);
    }
    await recorder.settle();
    expect(recorder.entries.map((e) => [e.transferBytes, e.bodyBytes])).toEqual([[275, 75], [undefined, 75]]);
  });
});

describe('recordRequests with oversized values', () => {
  // a log of a page that asks for one long URL many times must stay small enough to be written as one string
  it('cuts a URL and a header value at 10,000 characters, after redaction', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const request = {
      ...(fakeRequest({ sizes: async () => ({ responseHeadersSize: 1, responseBodySize: 2 }), headers: { 'cache-control': 'c'.repeat(20_000) } }) as object),
      url: () => `http://h/a?token=abc&q=${'x'.repeat(20_000)}`,
    } as unknown as PwRequest;
    fire('request', request);
    fire('requestfinished', request);
    await recorder.settle();
    const [entry] = recorder.entries;
    expect(entry?.url.slice(0, 25)).toBe('http://h/a?token=REDACTED');
    expect(entry?.url).toMatch(/^.{10000}…\[\+10028 characters #[0-9a-f]{8}\]$/);
    expect(entry?.cacheControl).toMatch(/^c{10000}…\[\+10000 characters #[0-9a-f]{8}\]$/);
  });
});

// the failure text and the initiator type are read from the browser, and the page's own world answers the second
describe('recordRequests on the texts it takes from the page', () => {
  const credential = 'GET /a?token=abc';

  it('redacts the failure text of a request', () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const req = { ...(fakeRequest({ sizes: async () => ({}) }) as object), failure: () => ({ errorText: credential }) } as unknown as PwRequest;
    fire('request', req);
    fire('requestfailed', req);
    expect(recorder.entries[0]?.failure).toBe('GET /a?token=REDACTED');
  });

  it('redacts the initiator type that Resource Timing gives', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const req = fakeRequest({ sizes: async () => ({ responseHeadersSize: 1, responseBodySize: 2 }) });
    fire('request', req);
    fire('requestfinished', req);
    await recorder.settle();
    const sample = { name: 'http://h/a.json', initiatorType: credential, transferSize: 1, decodedBodySize: 1, startTime: 0 };
    await recorder.attachResourceTiming({ evaluate: async () => [sample] } as unknown as Page);
    expect(recorder.entries[0]?.initiatorType).toBe('GET /a?token=REDACTED');
  });

  it('leaves the initiator type out when the sample holds no text for it', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const req = fakeRequest({ sizes: async () => ({ responseHeadersSize: 1, responseBodySize: 2 }) });
    fire('request', req);
    fire('requestfinished', req);
    await recorder.settle();
    const sample = { name: 'http://h/a.json', transferSize: 0, decodedBodySize: 1, startTime: 0 };
    await recorder.attachResourceTiming({ evaluate: async () => [sample] } as unknown as Page);
    // positive control: the sample was joined
    expect(recorder.entries[0]?.fromCache).toBe(true);
    expect(recorder.entries[0]).not.toHaveProperty('initiatorType');
  });
});

describe('REQUEST_LOG_KEYS', () => {
  it('lists exactly the documented keys', () => {
    expect([...REQUEST_LOG_KEYS]).toEqual([
      'method', 'url', 'status', 'resourceType', 'failure', 'phase', 'ms', 'transferBytes', 'bodyBytes',
      'contentType', 'contentEncoding', 'cacheControl', 'fromCache', 'timing', 'initiatorType', 'renderBlocking',
    ]);
  });
});
