/**
 * The request of a `failed-requests` or `duplicate-requests` finding, on its card (D407): method, address, the raw status or
 * browser error and the type, then why in plain words. `report.json` is input, so every text is escaped and the address is cut.
 */
import type { Finding } from '@smokejumper/core';
import { escapeHtml as e } from '../escape';
import { requestRaw, requestReason, type RequestFacts } from '../request-reason';
import { COPY } from './copy';

/** The longest address a card shows, in characters; the raw file holds the whole one. */
const ADDRESS_MAX = 300;
const CORS_MESSAGE = / was blocked by CORS policy$/;

const cutAddress = (url: string): string => {
  const chars = Array.from(url);
  return chars.length <= ADDRESS_MAX ? url : `${chars.slice(0, ADDRESS_MAX - 1).join('')}…`;
};

const field = (name: string, label: string, body: string): string => `<p data-field="${name}"><b>${e(label)}</b> ${body}</p>`;

export function requestFields(f: Finding): string {
  const request = f.request;
  if (request === undefined || (f.source !== 'failed-requests' && f.source !== 'duplicate-requests')) return '';
  // a CORS block is read from the console: the check records no status, no error and no method of its own for it
  const corsBlocked = request.status === undefined && request.failure === undefined && CORS_MESSAGE.test(f.message);
  const facts: RequestFacts = { status: request.status, failure: request.failure, resourceType: request.resourceType, corsBlocked };
  const address = request.url === '' ? COPY.findings.noAddress : cutAddress(request.url);
  const named = corsBlocked ? address : `${request.method} ${address}`;
  const raw = corsBlocked ? '' : [request.status === undefined && request.failure === undefined ? '' : requestRaw(facts), request.resourceType ?? ''].filter((part) => part !== '').join(', ');
  const asked = field('request', COPY.findings.request, `<code>${e(named)}</code>${raw === '' ? '' : ` <span class="muted">${e(raw)}</span>`}`);
  const said = requestReason(facts);
  // a duplicate that was answered has nothing to explain: its card says how often it was asked for
  if (f.source === 'duplicate-requests' && said.outcome !== 'failed') return asked;
  return `${asked}${field('reason', COPY.findings.reason, `<b>${e(said.title)}.</b> ${e(said.reason)}`)}`;
}
