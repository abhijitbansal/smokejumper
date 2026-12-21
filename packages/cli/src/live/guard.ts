/**
 * Who may ask the server of `report --live` for what (D413). It listens on this computer only, and that is not enough: any page
 * the reader's browser has open can send requests here, and a name can be made to resolve to 127.0.0.1. So every request names
 * the address as it is (`Host`), carries a key nobody can guess in its path, and a write also proves it comes from the page.
 * Nothing here reads a file or a body.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export interface GuardAt {
  port: number;
  /** the first part of every path; without it there is nothing to find */
  key: string;
  /** only in the served page; sent as a header by its script */
  token: string;
}

export const TOKEN_HEADER = 'x-smokejumper-token';
/** The address under the key that reads and writes the ignore entries. */
export const IGNORES_PATH = 'api/ignores';

export type Refusal = { status: 400 | 403 | 404 | 405 | 415; message: string };

/** Compared by their digests, so the time taken says nothing about how much of a guess was right, whatever its length. */
function sameSecret(given: string, secret: string): boolean {
  const digest = (text: string): Buffer => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(given), digest(secret));
}

/** The parts of the path after the key; null when the path does not start with the key. */
function underKey(url: string, key: string): string[] | null {
  const path = url.split(/[?#]/, 1)[0] as string;
  const [root, given = '', ...rest] = path.split('/');
  return root === '' && rest.length > 0 && sameSecret(given, key) ? rest : null;
}

const forbidden = (message: string): Refusal => ({ status: 403, message });

/** How many `Host` headers the request carries, as it was sent: `req.headers` holds the first only. */
function hostHeaders(req: IncomingMessage): number {
  let count = 0;
  for (let i = 0; i < req.rawHeaders.length; i += 2) if ((req.rawHeaders[i] as string).toLowerCase() === 'host') count += 1;
  return count;
}

/** What holds for every request: the name it was sent to, the key, and what the browser says about the page that sent it. */
export function admit(req: IncomingMessage, at: GuardAt): { parts: string[] } | Refusal {
  // Node keeps the first of two `Host` headers and drops the rest, so the one that was dropped was never looked at: HTTP answers 400
  if (hostHeaders(req) > 1) return { status: 400, message: 'Bad request: more than one Host header' };
  if (req.headers.host !== `127.0.0.1:${at.port}`) return forbidden('Forbidden');
  const parts = underKey(req.url ?? '', at.key);
  if (parts === null) return { status: 404, message: 'Not found' };
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return forbidden('Forbidden: the request comes from another site');
  return { parts };
}

/** The token of the page, which both reading and writing the entries need. */
export function tokenProblem(req: IncomingMessage, at: GuardAt): Refusal | null {
  const given = req.headers[TOKEN_HEADER];
  return typeof given === 'string' && sameSecret(given, at.token) ? null : forbidden('Forbidden: reload the page');
}

/**
 * What a write needs beyond the key and the token: the `Origin` of the page itself, which a browser sets and a page cannot, and
 * a JSON body, which no form and no cross-origin request without a preflight can send (and the preflight is never granted).
 */
export function writeProblem(req: IncomingMessage, at: GuardAt): Refusal | null {
  if (req.headers.origin !== `http://127.0.0.1:${at.port}`) return forbidden('Forbidden: the request does not come from this page');
  if (req.headers['content-type'] !== 'application/json') return { status: 415, message: 'The body must be application/json' };
  return tokenProblem(req, at);
}
