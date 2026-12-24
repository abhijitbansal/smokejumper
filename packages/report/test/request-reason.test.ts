import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { requestOutcome, requestRaw, requestReason } from '../src/request-reason';

const CANCEL_CAUSES = 'This usually means that the page moved on, its own code cancelled the call, or a download started. It is not counted as a failure.';

describe('requestOutcome', () => {
  it.each([
    ['a status of 399 that was aborted', { status: 399, failure: 'net::ERR_ABORTED' }, 'cancelled'],
    ['a status of 400 that was aborted', { status: 400, failure: 'net::ERR_ABORTED' }, 'failed'],
    ['an abort with no status', { failure: 'net::ERR_ABORTED' }, 'cancelled'],
    ['another error after a 200', { status: 200, failure: 'net::ERR_CONNECTION_RESET' }, 'failed'],
    ['another error with no status', { failure: 'net::ERR_FAILED' }, 'failed'],
    ['an error with no text', { failure: '' }, 'failed'],
    ['a status of 400', { status: 400 }, 'failed'],
    ['a status of 399', { status: 399 }, 'ok'],
    ['a status of 200', { status: 200 }, 'ok'],
    ['a request still open', { pendingMs: 8000 }, 'pending'],
    ['an answered request still open', { status: 200, pendingMs: 8000 }, 'pending'],
    ['a refused request still marked open', { status: 500, pendingMs: 8000 }, 'failed'],
    ['nothing recorded', {}, 'unknown'],
    ['a CORS block the console reported', { corsBlocked: true }, 'failed'],
  ] as const)('calls %s %s', (_name, facts, outcome) => {
    expect(requestOutcome(facts)).toBe(outcome);
    expect(requestReason(facts).outcome).toBe(outcome);
  });
});

describe('requestReason: statuses', () => {
  it.each([
    [400, 'Bad request (400)', 'could not read or accept the request'],
    [401, 'Sign-in needed (401)', 'does not know who is asking'],
    [403, 'Not allowed (403)', 'refused to do it'],
    [404, 'Not found (404)', 'there is nothing at this address'],
    [405, 'Method not allowed (405)', 'does not accept this method'],
    [408, 'The server stopped waiting (408)', 'stopped waiting for the request'],
    [409, 'Conflict (409)', 'clashes with what the server already has'],
    [410, 'Gone (410)', 'removed for good'],
    [413, 'Too large (413)', 'larger than the server accepts'],
    [415, 'Format not accepted (415)', 'does not accept the format'],
    [422, 'Data refused (422)', 'did not accept the data in it'],
    [429, 'Too many requests (429)', 'too many requests'],
    [500, 'Server error (500)', 'hit an error while it answered'],
    [501, 'Not supported by the server (501)', 'does not support what was asked'],
    [502, 'Bad gateway (502)', 'got a bad answer from the server behind it'],
    [503, 'Service unavailable (503)', 'cannot answer at the moment'],
    [504, 'Gateway timeout (504)', 'waited too long for the server behind it'],
    [418, 'Request refused (418)', 'a problem with the request'],
    [599, 'Server error (599)', 'a problem on the server'],
    [700, 'Unusual status (700)', 'not a standard web status'],
  ])('explains status %i as %s', (status, title, words) => {
    const said = requestReason({ status });
    expect(said.title).toBe(title);
    expect(said.reason).toContain(`The server answered ${status}`);
    expect(said.reason).toContain(words);
  });

  it('also names a browser error that came with a refusing status', () => {
    expect(requestReason({ status: 500, failure: 'net::ERR_ABORTED' }).reason).toContain('The browser also reported net::ERR_ABORTED.');
  });
});

describe('requestReason: cancelled', () => {
  it('says that the server answered and the browser stopped before the whole answer arrived', () => {
    expect(requestReason({ status: 200, failure: 'net::ERR_ABORTED' })).toEqual({
      outcome: 'cancelled',
      title: 'Cancelled by the browser',
      reason: `The server answered 200, but the browser stopped the request before the whole answer had arrived (net::ERR_ABORTED). ${CANCEL_CAUSES}`,
    });
  });

  it('says that no answer arrived when there is no status', () => {
    expect(requestReason({ failure: 'net::ERR_ABORTED' }).reason).toBe(`The browser stopped the request before an answer arrived (net::ERR_ABORTED). ${CANCEL_CAUSES}`);
  });
});

describe('requestReason: browser errors', () => {
  it.each([
    ['net::ERR_CONNECTION_REFUSED', 'Connection refused', 'Nothing accepted the connection'],
    ['net::ERR_CONNECTION_RESET', 'Connection reset', 'was cut while it was in use'],
    ['net::ERR_CONNECTION_CLOSED', 'Connection closed', 'closed the connection'],
    ['net::ERR_CONNECTION_TIMED_OUT', 'Timed out', 'No answer came in time'],
    ['net::ERR_TIMED_OUT', 'Timed out', 'No answer came in time'],
    ['net::ERR_NAME_NOT_RESOLVED', 'Server name not found', 'could not find the name of the server'],
    ['net::ERR_INTERNET_DISCONNECTED', 'No network connection', 'had no network connection'],
    ['net::ERR_ADDRESS_UNREACHABLE', 'Address unreachable', 'found no network path'],
    ['net::ERR_EMPTY_RESPONSE', 'Empty answer', 'without sending anything'],
    ['net::ERR_TOO_MANY_REDIRECTS', 'Too many redirects', 'redirect loop'],
    ['net::ERR_CERT_AUTHORITY_INVALID', 'Certificate problem', "did not trust the server's certificate"],
    ['net::ERR_CERT_DATE_INVALID', 'Certificate problem', "did not trust the server's certificate"],
    ['net::ERR_SSL_PROTOCOL_ERROR', 'Secure connection failed', 'could not set up a secure connection'],
    ['net::ERR_BLOCKED_BY_CLIENT', 'Blocked in the browser', 'before it was sent'],
    ['net::ERR_BLOCKED_BY_RESPONSE', "Blocked by the answer's own rules", 'headers'],
    ['net::ERR_BLOCKED_BY_ORB', 'Blocked as the wrong kind of content', 'another site'],
    ['net::ERR_HTTP2_PROTOCOL_ERROR', 'Protocol error', 'HTTP/2'],
    ['net::ERR_INCOMPLETE_CHUNKED_ENCODING', 'Answer cut short', 'before its last part arrived'],
    ['net::ERR_CONTENT_LENGTH_MISMATCH', 'Answer cut short', 'did not match the size'],
    ['net::ERR_FAILED', 'The browser refused or lost the request', 'usually a cross-origin (CORS) block'],
  ])('explains %s as %s', (failure, title, words) => {
    const said = requestReason({ failure });
    expect(said.title).toBe(title);
    expect(said.reason).toContain(words);
  });

  // the three errors that a site gives a browser it takes for automated: the card must not put them all on a faulty server (D454)
  it.each(['net::ERR_HTTP2_PROTOCOL_ERROR', 'net::ERR_CONNECTION_RESET', 'net::ERR_EMPTY_RESPONSE'])('says of %s that some sites cut off automated browsers so', (failure) => {
    expect(requestReason({ failure }).reason).toContain('Some sites also cut off automated browsers this way.');
  });

  it('does not say so of a refused connection (control)', () => {
    expect(requestReason({ failure: 'net::ERR_CONNECTION_REFUSED' }).reason).not.toContain('automated');
  });

  it('names both the status and the error when the answer started and then broke off', () => {
    const said = requestReason({ status: 200, failure: 'net::ERR_CONNECTION_RESET' });
    expect(said.title).toBe('Connection reset');
    expect(said.reason.startsWith('The server answered 200 and the answer started, but it then broke off (net::ERR_CONNECTION_RESET).')).toBe(true);
    expect(said.reason).toContain('was cut while it was in use');
  });

  it('does not read ERR_FAILED out of a longer code', () => {
    expect(requestReason({ failure: 'net::ERR_FAILED_PRECONDITION' }).title).toBe('Unrecognised browser error');
  });

  it('shows an unknown error text and says the browser gave no more detail', () => {
    expect(requestReason({ failure: 'NS_ERROR_SOMETHING' })).toEqual({
      outcome: 'failed',
      title: 'Unrecognised browser error',
      reason: 'The browser reported "NS_ERROR_SOMETHING" and gave no more detail.',
    });
  });

  it('cuts a very long error text in the reason', () => {
    expect(requestReason({ failure: 'x'.repeat(500) }).reason).toBe(`The browser reported "${'x'.repeat(119)}…" and gave no more detail.`);
  });

  it('says so when the error has no text', () => {
    expect(requestReason({ failure: '' }).reason).toBe('The browser reported an error with no text and gave no more detail.');
  });

  it('explains a CORS block the console reported', () => {
    const said = requestReason({ corsBlocked: true });
    expect(said.title).toBe('Blocked by a CORS rule');
    expect(said.reason).toContain('did not allow this page to read it');
  });
});

describe('requestReason: blocks and network changes (F14)', () => {
  it.each([
    ['net::ERR_BLOCKED_BY_CSP', 'Blocked by the content policy of the page', 'content security policy'],
    ['net::ERR_NETWORK_CHANGED', 'The network changed', 'changed while the request was on its way'],
    ['net::ERR_QUIC_PROTOCOL_ERROR', 'Protocol error', 'HTTP/3'],
    ['net::ERR_BLOCKED_BY_RESPONSE.NotSameOrigin', "Blocked by the answer's own rules", 'The headers of the answer'],
    ['net::ERR_BLOCKED_BY_RESPONSE.NotSameOriginAfterDefaultedToSameOriginByCoep', "Blocked by the answer's own rules", 'The headers of the answer'],
  ])('explains %s', (failure, title, part) => {
    const said = requestReason({ failure });
    expect(said.title).toBe(title);
    expect(said.reason).toContain(part);
  });
});

describe('a request for a page that did not load (F3)', () => {
  const download = { status: 200, failure: 'net::ERR_ABORTED', resourceType: 'document', pageDidNotLoad: true };

  it('is failed although the browser only stopped it, because the page did not load', () => {
    expect(requestOutcome(download)).toBe('failed');
    expect(requestReason(download)).toEqual({
      outcome: 'failed',
      title: 'The page did not load',
      reason: 'The server answered 200, but the browser stopped the request for the page itself (net::ERR_ABORTED), so the page did not load. The usual cause is an address that answers with a file to download.',
    });
  });

  it('says so when no answer arrived', () => {
    expect(requestReason({ failure: 'net::ERR_ABORTED', pageDidNotLoad: true }).reason).toBe(
      'The browser stopped the request for the page itself (net::ERR_ABORTED), so the page did not load. The usual cause is an address that answers with a file to download.',
    );
  });

  it('keeps the words of the status for a page that was refused', () => {
    expect(requestReason({ status: 404, failure: 'net::ERR_ABORTED', pageDidNotLoad: true }).title).toBe('Not found (404)');
  });
});

describe('requestReason: requests that did not fail', () => {
  it.each([
    [{ status: 200 }, 'Answered', 'The server answered 200.'],
    [{ status: 302 }, 'Redirected', 'The server answered 302 and sent the browser to another address.'],
    [{ pendingMs: 8400, resourceType: 'fetch' }, 'Still waiting', 'This request had not finished when the check of the page ended, 8 s after it started.'],
    [{ pendingMs: 8400, resourceType: 'eventsource' }, 'Still open', 'This connection was still open when the check of the page ended. A connection of this kind is meant to stay open.'],
    [{}, 'Nothing recorded', 'The browser recorded no answer and no error for this request.'],
  ])('explains %j', (facts, title, reason) => {
    expect(requestReason(facts)).toMatchObject({ title, reason });
  });
});

describe('requestRaw', () => {
  it.each([
    [{ status: 500 }, 'status 500'],
    [{ failure: 'net::ERR_FAILED' }, 'net::ERR_FAILED'],
    [{ status: 200, failure: 'net::ERR_ABORTED' }, 'status 200, net::ERR_ABORTED'],
    [{}, 'no status or error recorded'],
  ])('gives %j as %s', (facts, text) => {
    expect(requestRaw(facts)).toBe(text);
  });
});

prop.prop([fc.option(fc.integer({ min: -1, max: 1000 }), { nil: undefined }), fc.option(fc.string(), { nil: undefined })])(
  'requestReason always has a title and a whole sentence, and never only "failed"',
  (status, failure) => {
    const { title, reason } = requestReason({ status, failure });
    expect(title.length).toBeGreaterThan(0);
    expect(title.toLowerCase()).not.toBe('failed');
    expect(reason.endsWith('.')).toBe(true);
    expect(reason.split(' ').length).toBeGreaterThan(3);
  },
);
