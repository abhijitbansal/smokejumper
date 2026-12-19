import type { Page, Request as PwRequest } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  isLongRequest,
  isStream,
  pairResourceTiming,
  READ_SETTLE_MS,
  recordRequests,
  REQUEST_LOG_KEYS,
  timingFrom,
  type RequestLogEntry,
  type ResourceTimingSample,
} from '../src/request-log';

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
    isClosed: () => false,
  } as unknown as Page;
  return { page, fire: (event, arg) => handlers.get(event)?.forEach((h) => h(arg)) };
}

function fakeRequest(over: { sizes: () => Promise<unknown> }): PwRequest {
  return {
    method: () => 'GET',
    url: () => 'http://h/a.json',
    resourceType: () => 'fetch',
    timing: () => ({ startTime: 0, domainLookupStart: -1, domainLookupEnd: -1, connectStart: -1, connectEnd: -1, requestStart: 1, responseStart: 3, responseEnd: 9 }),
    sizes: over.sizes,
  } as unknown as PwRequest;
}

/** The response event of `req`: the headers are read here, at the start of the response, not when the request finishes. */
function fakeResponse(req: PwRequest, headers: Record<string, string>, status = 200): unknown {
  return { request: () => req, status: () => status, headers: () => headers };
}

describe('recordRequests with a request that cannot be sized', () => {
  it('settle resolves, the size fields stay out, and the other reads still land', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const headers = { 'content-type': 'application/json', 'set-cookie': 'sid=SECRET-SID', 'x-other': 'v' };
    const req = fakeRequest({ sizes: () => Promise.reject(new Error('Target page, context or browser has been closed')) });
    fire('request', req);
    fire('response', fakeResponse(req, headers));
    fire('requestfinished', req);
    await expect(recorder.settle()).resolves.toBeUndefined();
    expect(recorder.entries).toEqual([
      {
        method: 'GET', url: 'http://h/a.json', resourceType: 'fetch', phase: 'load', status: 200,
        ms: expect.any(Number), timing: { dnsMs: null, connectMs: null, ttfbMs: 2, downloadMs: 6 },
        contentType: 'application/json',
      },
    ]);
  });

  it('a request that never finishes keeps its first four fields and gets pendingMs after settle', async () => {
    vi.useFakeTimers();
    try {
      const { page, fire } = fakePage();
      const recorder = recordRequests(page);
      fire('request', fakeRequest({ sizes: () => new Promise(() => {}) }));
      await vi.advanceTimersByTimeAsync(2500);
      await recorder.settle();
      expect(recorder.entries.map((e) => Object.keys(e))).toEqual([['method', 'url', 'resourceType', 'phase', 'pendingMs']]);
      expect(recorder.entries[0]?.pendingMs).toBe(2500);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a request that finishes after a settle loses the pendingMs that settle gave it', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const req = fakeRequest({ sizes: async () => ({ responseHeadersSize: 1, responseBodySize: 2 }) });
    fire('request', req);
    await recorder.settle();
    expect(recorder.entries[0]).toHaveProperty('pendingMs');
    fire('requestfinished', req);
    await recorder.settle();
    expect(recorder.entries[0]).not.toHaveProperty('pendingMs');
    expect(recorder.entries[0]?.ms).toBeGreaterThanOrEqual(0);
  });

  it('a response that started and never ended has its headers and a pendingMs', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const req = fakeRequest({ sizes: () => new Promise(() => {}) });
    fire('request', req);
    fire('response', fakeResponse(req, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'content-encoding': 'gzip', 'set-cookie': 'sid=SECRET-SID' }));
    await recorder.settle();
    expect(recorder.entries[0]).toMatchObject({ status: 200, contentType: 'text/event-stream', cacheControl: 'no-cache', contentEncoding: 'gzip', pendingMs: expect.any(Number) });
    expect(JSON.stringify(recorder.entries)).not.toContain('SECRET');
  });

  it('settle gives up on a read that never answers after the read timeout, and keeps what landed before it', async () => {
    vi.useFakeTimers();
    try {
      const { page, fire } = fakePage();
      const recorder = recordRequests(page);
      const hung = fakeRequest({ sizes: () => new Promise(() => {}) });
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
      ...(fakeRequest({ sizes: async () => ({ responseHeadersSize: 1, responseBodySize: 2 }) }) as object),
      url: () => `http://h/a?token=abc&q=${'x'.repeat(20_000)}`,
    } as unknown as PwRequest;
    fire('request', request);
    fire('response', fakeResponse(request, { 'cache-control': 'c'.repeat(20_000) }));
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
      'contentType', 'contentEncoding', 'cacheControl', 'fromCache', 'timing', 'initiatorType', 'renderBlocking', 'pendingMs',
    ]);
  });
});

describe('isStream', () => {
  const entry = (over: Partial<RequestLogEntry>): RequestLogEntry => ({ method: 'GET', url: 'http://h/x', resourceType: 'fetch', phase: 'load', ...over });

  it.each<[string, Partial<RequestLogEntry>, boolean]>([
    ['a websocket', { resourceType: 'websocket' }, true],
    ['an EventSource', { resourceType: 'eventsource' }, true],
    ['an event stream content type', { contentType: 'text/event-stream' }, true],
    ['an event stream content type with a charset', { contentType: 'text/event-stream; charset=utf-8' }, true],
    ['a fetch of ndjson (not on the list)', { contentType: 'application/x-ndjson' }, false],
    ['a fetch with no content type', {}, false],
    ['a document', { resourceType: 'document', contentType: 'text/html' }, false],
    ['a type that only contains the stream name', { contentType: 'application/text/event-stream' }, false],
  ])('is %s: %s', (_name, over, expected) => {
    expect(isStream(entry(over))).toBe(expected);
  });
});

describe('isLongRequest', () => {
  it.each<[string, string, string[], boolean]>([
    ['matches the pathname', 'http://h/api/poll', ['/api/poll'], true],
    ['matches a glob of the list among others', 'http://h/api/poll/7', ['/events', '/api/poll/**'], true],
    ['ignores the letter case', 'http://h/API/Poll', ['/api/poll'], true],
    ['does not look at the query', 'http://h/other?next=/api/poll', ['/api/poll'], false],
    ['does not match a path outside the glob', 'http://h/api/other', ['/api/poll'], false],
    ['matches nothing with an empty list', 'http://h/api/poll', [], false],
    ['matches nothing for a URL that cannot be read', 'not a url', ['/**'], false],
  ])('%s', (_name, url, globs, expected) => {
    expect(isLongRequest(url, globs)).toBe(expected);
  });
});

describe('recordRequests settlePending', () => {
  /** A request that starts at once: `fire('request')`, with the time of the fake clock as its start. */
  function started(): { recorder: ReturnType<typeof recordRequests>; fire: (event: string, arg: unknown) => void; req: PwRequest } {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const req = fakeRequest({ sizes: async () => ({ responseHeadersSize: 1, responseBodySize: 2 }) });
    fire('request', req);
    return { recorder, fire, req };
  }
  const resolvedAt = async (work: Promise<void>, limits: number[]): Promise<number | null> => {
    let done = false;
    void work.then(() => { done = true; });
    let elapsed = 0;
    for (const limit of limits) {
      await vi.advanceTimersByTimeAsync(limit - elapsed);
      elapsed = limit;
      if (done) return elapsed;
    }
    return null;
  };

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('resolves at once when nothing is pending', async () => {
    const { page } = fakePage();
    await expect(recordRequests(page).settlePending(60_000)).resolves.toBeUndefined();
  });

  it('waits until the request has been pending for the limit plus a margin of 1 s, and not a millisecond less', async () => {
    const { recorder } = started();
    expect(await resolvedAt(recorder.settlePending(2000), [2999, 3000])).toBe(3000);
  });

  it('counts the time from the start of the request, not from the call', async () => {
    const { recorder } = started();
    await vi.advanceTimersByTimeAsync(2500);
    expect(await resolvedAt(recorder.settlePending(2000), [499, 500])).toBe(500);
  });

  it('returns when the request finishes, before the limit', async () => {
    const { recorder, fire, req } = started();
    const work = recorder.settlePending(60_000);
    await vi.advanceTimersByTimeAsync(1000);
    fire('requestfinished', req);
    expect(await resolvedAt(work, [0])).toBe(0);
  });

  it('returns when the request fails', async () => {
    const { recorder, fire, req } = started();
    const work = recorder.settlePending(60_000);
    expect(await resolvedAt(work, [100])).toBe(null); // positive control: it does wait while the request is pending
    fire('requestfailed', Object.assign(req, { failure: () => ({ errorText: 'net::ERR_ABORTED' }) }));
    expect(await resolvedAt(work, [0])).toBe(0);
  });

  it('stops waiting for a request whose response turns out to be an event stream', async () => {
    const { recorder, fire, req } = started();
    const work = recorder.settlePending(60_000);
    await vi.advanceTimersByTimeAsync(500);
    fire('response', fakeResponse(req, { 'content-type': 'text/event-stream' }));
    expect(await resolvedAt(work, [0])).toBe(0);
  });

  // The browser reports a request finished only when the page has read its body: an answered request whose body nobody
  // reads (a fire-and-forget `fetch` of a `no-store` response, a framework prefetch) never ends and is not hung.
  it('stops waiting 1 s after the response has started, whatever its type, and not a millisecond sooner', async () => {
    const { recorder, fire, req } = started();
    const work = recorder.settlePending(60_000);
    fire('response', fakeResponse(req, { 'content-type': 'application/x-ndjson' }));
    expect(await resolvedAt(work, [999, 1000])).toBe(1000);
  });

  it('gives a response that started late no more time than the request had left', async () => {
    const { recorder, fire, req } = started();
    const work = recorder.settlePending(2000); // the request may be open until 3000
    await vi.advanceTimersByTimeAsync(2800);
    fire('response', fakeResponse(req, { 'content-type': 'text/plain' }));
    expect(await resolvedAt(work, [199, 200])).toBe(200);
  });

  it('returns when a response that started finishes within that second, with its time recorded', async () => {
    const { recorder, fire, req } = started();
    const work = recorder.settlePending(60_000);
    fire('response', fakeResponse(req, { 'content-type': 'text/plain' }));
    await vi.advanceTimersByTimeAsync(400);
    fire('requestfinished', req);
    expect(await resolvedAt(work, [0])).toBe(0);
    expect(recorder.entries[0]?.ms).toBe(400);
  });

  // Known limits of that rule (D313), pinned so a change to them is a decision: once a request has been answered, the wait
  // for it ends 1 s later, however long its body takes or whether it ever ends. Its time is then not in the log at the
  // read, so the audit has no `ms` and, with a `status`, no "did not finish" either.
  it('gives up on a body that is slow after fast headers 1 s after the answer: no ms at the read, though it ends later', async () => {
    const { recorder, fire, req } = started();
    const work = recorder.settlePending(10_000);
    await vi.advanceTimersByTimeAsync(200);
    fire('response', fakeResponse(req, { 'content-type': 'application/json' }));
    expect(await resolvedAt(work, [999, 1000])).toBe(1000); // 1.2 s after the start, not at 11 s
    await recorder.settle();
    expect(recorder.entries[0]).toMatchObject({ status: 200 });
    expect(recorder.entries[0]?.ms).toBeUndefined(); // the 7 s the request will take is not seen by a read now
    await vi.advanceTimersByTimeAsync(5800);
    fire('requestfinished', req);
    expect(recorder.entries[0]?.ms).toBe(7000); // positive control: the recorder does learn it, only too late for the read
  });

  it('gives up on a body that never ends after its headers just as on an unread one: answered, so not "pending"', async () => {
    const { recorder, fire, req } = started();
    const work = recorder.settlePending(10_000);
    fire('response', fakeResponse(req, { 'content-type': 'application/json' }));
    expect(await resolvedAt(work, [999, 1000])).toBe(1000); // not 11 s
    await vi.advanceTimersByTimeAsync(60_000); // the body still has not ended
    await recorder.settle();
    expect(recorder.entries[0]).toMatchObject({ status: 200, pendingMs: 61_000 });
    expect(recorder.entries[0]?.ms).toBeUndefined();
  });

  it('does not wait for a stream that is open at the call, nor for a request the caller names', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const socket = { ...(fakeRequest({ sizes: async () => ({}) }) as object), resourceType: () => 'websocket' } as unknown as PwRequest;
    const named = { ...(fakeRequest({ sizes: async () => ({}) }) as object), url: () => 'http://h/poll' } as unknown as PwRequest;
    fire('request', socket);
    fire('request', named);
    await expect(recorder.settlePending(60_000, (e) => e.url.endsWith('/poll'))).resolves.toBeUndefined();
  });

  it('does not wait for a request that starts after the call', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    const work = recorder.settlePending(60_000);
    fire('request', fakeRequest({ sizes: async () => ({}) }));
    expect(await resolvedAt(work, [0])).toBe(0);
  });

  // spec 8.4: "A request that started later is judged only if it finished."
  it('gives pendingMs only to a request that was open at the call, not to one that started during the wait', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    fire('request', fakeRequest({ sizes: async () => ({}) }));
    const work = recorder.settlePending(2000);
    await vi.advanceTimersByTimeAsync(500);
    fire('request', fakeRequest({ sizes: async () => ({}) }));
    await vi.advanceTimersByTimeAsync(2500);
    await work;
    await recorder.settle();
    expect(recorder.entries.map((e) => e.pendingMs)).toEqual([3000, undefined]);
  });

  it('gives pendingMs to every open request when there was no wait', async () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page);
    fire('request', fakeRequest({ sizes: async () => ({}) }));
    await vi.advanceTimersByTimeAsync(500);
    fire('request', fakeRequest({ sizes: async () => ({}) }));
    await vi.advanceTimersByTimeAsync(100);
    await recorder.settle();
    expect(recorder.entries.map((e) => e.pendingMs)).toEqual([600, 100]);
  });
});
