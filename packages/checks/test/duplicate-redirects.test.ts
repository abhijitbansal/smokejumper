/**
 * The hops of one redirect chain are one request (D458): a loop, or a redirect back to an address, is not the page asking
 * twice. A fake page sends the events here; a real redirect runs in duplicate-requests.browser.test.ts.
 */
import { fc, it as prop } from '@fast-check/vitest';
import type { Page, Request as PwRequest } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { duplicateRequests, findDuplicateRequests, type DuplicateLogEntry } from '../src/duplicate-requests';

const ORIGIN = 'http://app.test';
const opts = { windowMs: 1000, allow: [] };

const hop = (chain: string, t: number, over: Partial<DuplicateLogEntry> = {}): DuplicateLogEntry => ({
  chain,
  t,
  method: 'GET',
  url: `${ORIGIN}/api/a`,
  bodyHash: '',
  phase: 'load',
  headers: {},
  ...over,
});
const counts = (log: DuplicateLogEntry[]): number[] => findDuplicateRequests(log, opts).map((g) => g.count);

describe('findDuplicateRequests with redirect chains', () => {
  it('says nothing of a redirect loop, however often the browser asked the same address', () => {
    expect(counts(Array.from({ length: 20 }, (_, i) => hop('one', i * 3, { status: 302 })))).toEqual([]);
  });

  it('counts two chains that ask one address as two requests', () => {
    expect(counts([hop('one', 0), hop('one', 3), hop('two', 5), hop('two', 8)])).toEqual([2]);
  });

  it('counts a hop of a chain beside a request of its own for the same address', () => {
    expect(counts([hop('one', 0, { url: `${ORIGIN}/api/old` }), hop('one', 3), hop('two', 4)])).toEqual([2]);
  });

  it('times a chain from its first hop', () => {
    // the hops of the first chain end at 900, within a second of the second chain; the chains start 1500 ms apart
    expect(counts([hop('one', 0), hop('one', 900), hop('two', 1500)])).toEqual([]);
  });

  it.each<[string, Partial<DuplicateLogEntry>]>([
    ['a 500', { status: 500 }],
    ['no answer', { failed: true }],
  ])('excuses the retry of a chain that ended with %s', (_name, end) => {
    expect(counts([hop('one', 0, { status: 302 }), hop('one', 3, end), hop('two', 100, { status: 200 })])).toEqual([]);
  });

  it('gives the group the status its last chain ended with', () => {
    const log = [hop('one', 0, { status: 302 }), hop('one', 3, { status: 200 }), hop('two', 5, { status: 302 }), hop('two', 8, { status: 404 })];
    expect(findDuplicateRequests(log, opts)).toMatchObject([{ count: 2, status: 404 }]);
  });

  it('takes an address that redirects and is polled for a poll', () => {
    expect(counts([0, 300, 600].flatMap((t) => [hop(`poll ${t}`, t, { status: 302 }), hop(`poll ${t}`, t + 5, { status: 200 })]))).toEqual([]);
  });

  it('still counts requests that are in no chain', () => {
    const { chain: _chain, ...alone } = hop('none', 0);
    expect(counts([alone, { ...alone, t: 3 }])).toEqual([2]);
  });

  prop.prop([fc.array(fc.tuple(fc.integer({ min: 0, max: 3000 }), fc.constantFrom('/a', '/b', '/c'), fc.constantFrom(200, 302, 500)), { maxLength: 30 })])(
    'never flags one chain alone, wherever it goes and however long it takes',
    (hops) => {
      expect(counts(hops.map(([t, path, status]) => hop('one', t, { url: `${ORIGIN}${path}`, status })))).toEqual([]);
    },
  );
});

interface Sent {
  url: string;
  from?: Sent;
}

/** The part of a Playwright request the check reads. */
function requestOf(sent: Sent, made: Map<Sent, PwRequest>): PwRequest {
  const known = made.get(sent);
  if (known !== undefined) return known;
  const from = sent.from === undefined ? null : requestOf(sent.from, made);
  const request = {
    resourceType: () => 'fetch',
    url: () => sent.url,
    method: () => 'GET',
    postDataBuffer: () => null,
    headers: () => ({}),
    redirectedFrom: () => from,
  } as unknown as PwRequest;
  made.set(sent, request);
  return request;
}

async function flagged(sent: Sent[]): Promise<string[]> {
  const listeners: Array<(req: PwRequest) => void> = [];
  const page = {
    on: (event: string, listener: (req: PwRequest) => void) => {
      if (event === 'request') listeners.push(listener);
    },
  } as unknown as Page;
  const ctx = { origin: ORIGIN, suppressions: [], devServer: false, phase: () => 'load' } as unknown as CheckContext;
  const session = duplicateRequests.create(ctx);
  await session.setup(page);
  const made = new Map<Sent, PwRequest>();
  for (const one of sent) for (const listener of listeners) listener(requestOf(one, made));
  return (await session.evaluate()).map((f) => `${f.target} x${String(f.details?.['count'])}`);
}

const chain = (...urls: string[]): Sent[] => {
  const sent: Sent[] = [];
  for (const url of urls) sent.push({ url, ...(sent.length === 0 ? {} : { from: sent[sent.length - 1]! }) });
  return sent;
};

describe('duplicate-requests on the requests of a page', () => {
  const A = `${ORIGIN}/api/a`;
  const B = `${ORIGIN}/api/b`;

  it('says nothing of a chain that comes back to its address', async () => {
    expect(await flagged(chain(A, B, A, B))).toEqual([]);
  });

  it('says nothing of a chain that comes back through another origin, which it does not count', async () => {
    expect(await flagged(chain(A, 'http://other.test/x', A))).toEqual([]);
  });

  it('counts two chains of one address, and each address they pass', async () => {
    expect(await flagged([...chain(A, B), ...chain(A, B)])).toEqual(['GET /api/a x2', 'GET /api/b x2']);
  });
});
