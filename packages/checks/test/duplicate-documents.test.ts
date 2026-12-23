/**
 * A request is repeated within one document (D470): a run loads the start page of a flow and a first step goes there
 * again, both in one phase, and each load asks for its data once. A fake page sends the events here; a real reload runs
 * in duplicate-requests.browser.test.ts.
 */
import type { Page, Request as PwRequest } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CheckContext } from '@smokejumper/core';
import { duplicateRequests } from '../src/duplicate-requests';

const ORIGIN = 'http://app.test';
const MAIN = { name: 'main' };
const FRAME = { name: 'frame' };

type Listener = (event: unknown) => void;

/** What a page does, in order: a fetch, the request of a document, and the answer to the last one asked for. */
type Act = 'fetch' | 'load' | 'load asked' | 'load answered' | 'frame load';

async function flagged(acts: Act[]): Promise<string[]> {
  const listeners = new Map<string, Listener[]>();
  const page = {
    on: (event: string, listener: Listener) => listeners.set(event, [...(listeners.get(event) ?? []), listener]),
    mainFrame: () => MAIN,
  } as unknown as Page;
  const ctx = { origin: ORIGIN, suppressions: [], devServer: false, phase: () => 'flow:f:0' } as unknown as CheckContext;
  const session = duplicateRequests.create(ctx);
  await session.setup(page);
  const emit = (event: string, value: unknown): void => (listeners.get(event) ?? []).forEach((listener) => listener(value));
  const request = (type: 'fetch' | 'document', url: string, frame: unknown): PwRequest =>
    ({
      resourceType: () => type,
      url: () => url,
      method: () => 'GET',
      postDataBuffer: () => null,
      headers: () => ({}),
      redirectedFrom: () => null,
      isNavigationRequest: () => type === 'document',
      frame: () => frame,
      timing: () => ({ startTime: -1 }),
    }) as unknown as PwRequest;
  const answer = (sent: PwRequest): void => emit('response', { request: () => sent, status: () => 200 });
  let asked: PwRequest | undefined;
  for (const act of acts) {
    if (act === 'fetch') emit('request', request('fetch', `${ORIGIN}/api/a`, MAIN));
    if (act === 'load' || act === 'load asked' || act === 'frame load') {
      asked = request('document', `${ORIGIN}/`, act === 'frame load' ? FRAME : MAIN);
      emit('request', asked);
    }
    if (act === 'load' || act === 'load answered' || act === 'frame load') answer(asked!);
  }
  return (await session.evaluate()).map((f) => `${f.target} x${String(f.details?.['count'])}`);
}

describe('duplicate-requests across the loads of a page', () => {
  it('says nothing of one fetch in each load of the page, in one phase', async () => {
    expect(await flagged(['load', 'fetch', 'load', 'fetch'])).toEqual([]);
  });

  it.each<[string, Act[]]>([
    ['the first of two loads fetches twice', ['load', 'fetch', 'fetch', 'load', 'fetch']],
    ['the second of two loads fetches twice', ['load', 'fetch', 'load', 'fetch', 'fetch']],
    ['a frame of the page loads between two fetches', ['load', 'fetch', 'frame load', 'fetch']],
    ['the page asks again while the server has not answered the next document', ['load', 'fetch', 'load asked', 'fetch', 'load answered']],
  ])('still counts a repeat when %s', async (_when, acts) => {
    expect(await flagged(acts)).toEqual(['GET /api/a x2']);
  });
});
