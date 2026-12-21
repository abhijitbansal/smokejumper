/** The card of a finding about a request says which request and why, and names its raw file for what it is (D407). */
import type { Finding } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { finding, report, tab, textOf } from './helpers';

const URL_X = 'http://localhost:3100/api/x';

const requestFinding = (request: Finding['request'], over: Partial<Finding> = {}): Finding =>
  finding({ source: 'failed-requests', selector: undefined, message: 'GET /api/x returned 500 (fetch)', request, ...over });

/** The card of the one finding, and its field `name` as a reader sees it ('' when the card has none). */
const card = (f: Finding): string => /<article [\s\S]*?<\/article>/.exec(tab(renderHtml(report([f])), 'findings'))?.[0] ?? '';
const field = (html: string, name: string): string => textOf(new RegExp(`<p data-field="${name}">[\\s\\S]*?</p>`).exec(html)?.[0] ?? '');

describe('the card of a finding about a request', () => {
  it('shows the request of a failed one with its method, address, status and type, and the reason', () => {
    const html = card(requestFinding({ method: 'POST', url: URL_X, status: 500, resourceType: 'fetch' }));
    expect(field(html, 'request')).toBe(`Request POST ${URL_X} status 500, fetch`);
    expect(field(html, 'reason')).toBe('Reason Server error (500). The server answered 500: it hit an error while it answered. The cause is on the server, and the server log usually has it.');
  });

  it('gives the browser error of a request that got no answer', () => {
    const html = card(requestFinding({ method: 'GET', url: URL_X, resourceType: 'script', failure: 'net::ERR_CONNECTION_REFUSED' }));
    expect(field(html, 'request')).toBe(`Request GET ${URL_X} net::ERR_CONNECTION_REFUSED, script`);
    expect(field(html, 'reason')).toContain('Reason Connection refused. Nothing accepted the connection');
  });

  it('says of a CORS block that the browser blocked it, and claims no method the check did not record', () => {
    const html = card(requestFinding({ method: 'GET', url: 'https://api.test/items' }, { message: 'Request to https://api.test/items was blocked by CORS policy' }));
    expect(field(html, 'request')).toBe('Request https://api.test/items');
    expect(field(html, 'reason')).toContain('Reason Blocked by a CORS rule.');
  });

  it('says so when a CORS finding has no address', () => {
    const html = card(requestFinding({ method: 'GET', url: '' }, { message: 'Request to another origin was blocked by CORS policy' }));
    expect(field(html, 'request')).toBe('Request address not recorded');
  });

  it('shows the request of a duplicate, with a reason only when it was also refused', () => {
    const duplicate = (status: number): string => card(requestFinding({ method: 'GET', url: URL_X, status }, { source: 'duplicate-requests', message: 'GET /api/x was requested 2 times within 40 ms' }));
    expect(field(duplicate(200), 'request')).toBe(`Request GET ${URL_X} status 200`);
    expect(field(duplicate(200), 'reason')).toBe('');
    expect(field(duplicate(503), 'reason')).toContain('Service unavailable (503).');
  });

  it('shows no request block for a finding of another check, or one with no request', () => {
    expect(card(requestFinding({ method: 'GET', url: URL_X, status: 404 }, { source: 'console' }))).not.toContain('data-field="request"');
    expect(card(requestFinding(undefined))).not.toContain('data-field="request"');
    // control: the same finding of failed-requests has it
    expect(card(requestFinding({ method: 'GET', url: URL_X, status: 404 }))).toContain('data-field="request"');
  });

  it('escapes the request and cuts a long address at 300 characters', () => {
    const url = `http://h/<img src=x>${'a'.repeat(400)}`;
    const html = card(requestFinding({ method: '<x>M', url, resourceType: '<u>', failure: '"><s>' }));
    expect(html).toContain(`<code>&lt;x&gt;M http://h/&lt;img src=x&gt;${'a'.repeat(279)}…</code>`);
    for (const raw of ['<img src=x>', '<x>M', '<u>', '<s>']) expect(html).not.toContain(raw);
  });

  it('keeps the link to the raw file and calls it what it is', () => {
    const html = card(requestFinding({ method: 'GET', url: URL_X, status: 500 }));
    expect(html).toContain('<a href="requests/products@375.json">all requests (JSON file)</a>');
  });
});
