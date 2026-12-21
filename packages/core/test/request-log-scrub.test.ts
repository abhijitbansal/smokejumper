// The scrubber of a run touches the free text of a request log entry only (its address and its failure), and is applied before the cut.
import type { Page, Request as PwRequest } from 'playwright';
import { describe, expect, it } from 'vitest';
import { recordRequests, requestLogText, type RequestLogEntry } from '../src/request-log';

type Handler = (arg: unknown) => void;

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

const requestOf = (url: string): PwRequest =>
  ({ method: () => 'GET', url: () => url, resourceType: () => 'fetch', timing: () => ({}), sizes: () => Promise.resolve({}) }) as unknown as PwRequest;

describe('requestLogText with a scrubber', () => {
  it('scrubs the address and the failure, and no other field', () => {
    const entry: RequestLogEntry = {
      method: 'GET',
      url: 'http://h/document?x=document',
      resourceType: 'document',
      phase: 'load',
      failure: 'document failed',
      contentType: 'document',
      cacheControl: 'document',
      contentEncoding: 'document',
      initiatorType: 'document',
    };

    const parsed = JSON.parse(requestLogText([entry], (text) => text.replaceAll('document', 'X'))) as RequestLogEntry[];

    expect(parsed[0]).toEqual({ ...entry, url: 'http://h/X?x=X', failure: 'X failed' });
  });
});

describe('recordRequests with a scrubber', () => {
  it('replaces a known value before the 10,000-character cut, so no start of it stays in the log', () => {
    const secret = 'SECRETVALUE-123456';
    const url = `http://h/a?pad=${'p'.repeat(9_990 -'http://h/a?pad='.length)}${secret}${'q'.repeat(500)}`;
    expect(url.indexOf(secret)).toBeLessThan(10_000);
    expect(url.indexOf(secret) + secret.length).toBeGreaterThan(10_000);
    const { page, fire } = fakePage();
    const recorder = recordRequests(page, () => 'load', (text) => text.replaceAll(secret, 'REDACTED'));

    fire('request', requestOf(url));

    expect(recorder.entries[0]?.url).not.toContain('SECRET');
    expect(recorder.entries[0]?.url).toContain('REDACTED');
  });

  it('leaves the address of the memory entry as the page wrote it when it is not cut (the write-time scrub takes the value out)', () => {
    const { page, fire } = fakePage();
    const recorder = recordRequests(page, () => 'load', (text) => text.replaceAll('SECRETVALUE-123456', 'REDACTED'));

    fire('request', requestOf('http://h/a?k=SECRETVALUE-123456'));

    expect(recorder.entries[0]?.url).toBe('http://h/a?k=SECRETVALUE-123456');
  });
});
