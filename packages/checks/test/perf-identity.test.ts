// A perf finding is told apart by the address of the request, read from the request log. A wider mask of a path must not
// make two resources one, or move a finding off its baseline entry. Every value is made up.
import type { Page, Request } from 'playwright';
import { describe, expect, it } from 'vitest';
import { fingerprint, recordRequests } from '@smokejumper/core';
import { auditImages, auditRequests } from '../src/perf-audits';
import { e, opts } from './perf-audits-shared';

const FIRST = '9f8c2d1a7b6e5f4c3d2a1b0c9e8f7a6d';
const SECOND = '0a1b2c3d4e5f60718293a4b5c6d7e8f9';
const address = (token: string): string => `http://app.test/reset/${token}/app.js?token=abc`;

/** The entries the recorder keeps for requests of `urls`. */
function logOf(urls: readonly string[]) {
  const handlers = new Map<string, (request: unknown) => void>();
  const recorder = recordRequests({ on: (event: string, handler: (request: unknown) => void) => handlers.set(event, handler) } as unknown as Page);
  for (const url of urls) handlers.get('request')?.({ method: () => 'GET', url: () => url, resourceType: () => 'script' } as unknown as Request);
  return recorder.entries.map((entry) => ({ ...entry, status: 200, transferBytes: 400_000, cacheControl: 'max-age=600' }));
}

describe('a perf finding of a resource with a token in its path', () => {
  it('has the fingerprint it had before the path rules, one for each resource, and no token of a query', () => {
    const targets = auditRequests(logOf([address(FIRST), address(SECOND)]), opts)
      .filter((issue) => issue.ruleId === 'large-js')
      .map((issue) => issue.target);

    expect(targets.map((target) => fingerprint('perf', '/a', target))).toEqual(
      [FIRST, SECOND].map((token) => fingerprint('perf', '/a', `large-js /reset/${token}/app.js?token=REDACTED`)),
    );
  });

  it('still finds the log entry of an image at such an address', () => {
    const src = `http://app.test/reset/${FIRST}/big.png`;
    const image = { src, selector: 'img', naturalWidth: 4000, naturalHeight: 3000, renderedWidth: 200, renderedHeight: 150, top: 0, lazy: false };

    const issues = auditImages([image], [e({ url: src, resourceType: 'image', contentType: 'image/png', bodyBytes: 900_000 })], { ...opts, viewportHeight: 800, devicePixelRatio: 1 });

    expect(issues.map((issue) => issue.ruleId)).toEqual(['oversized-image']);
  });
});
