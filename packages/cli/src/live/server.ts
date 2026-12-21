/**
 * The server of `report --live` (D413): the page, the files of the run it links to, and the ignore entries. It listens on
 * 127.0.0.1 only, on a free port. `guard.ts` says who may ask; this module answers, and no request ends it.
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MAX_IGNORE_ENTRIES } from '@smokejumper/core';
import { MAX_IGNORE_REASON } from '@smokejumper/spec';
import { servedFile } from './files';
import { admit, IGNORES_PATH, tokenProblem, writeProblem, type GuardAt, type Refusal } from './guard';
import { LiveRefusal, type LiveIgnores } from './ignores';

/**
 * The largest body of a write: room for a save of every entry that the file takes (one `{"id":…,"everywhere":false}` and its comma
 * for each), a reason of the longest length with every character escaped to six bytes, and the rest of the object.
 */
const SAVE_ITEM_BYTES = JSON.stringify({ id: 'a'.repeat(12), everywhere: false }).length + 1;
const ESCAPED_CHAR_BYTES = 6;
const ENVELOPE_BYTES = 1024;
export const MAX_BODY_BYTES = MAX_IGNORE_ENTRIES * SAVE_ITEM_BYTES + MAX_IGNORE_REASON * ESCAPED_CHAR_BYTES + ENVELOPE_BYTES;
/** How long a request may take to arrive, its head included. */
const REQUEST_TIMEOUT_MS = 10_000;
const HEADERS_TIMEOUT_MS = 5_000;
const MAX_CONNECTIONS = 64;

export interface LiveServer {
  url: string;
  port: number;
  key: string;
  /** stops listening, cuts what is open and waits for a write that is under way */
  close(): Promise<void>;
}

export interface LiveServerInput {
  runDir: string;
  ignores: LiveIgnores;
  /** the live page for the token it is to send, and the policy its `<meta>` states */
  page: (token: string) => { html: string; policy: string };
}

interface Site extends GuardAt {
  runDir: string;
  ignores: LiveIgnores;
  html: Buffer;
  policy: string;
}

const INERT = "default-src 'none'; frame-ancestors 'none'; sandbox";
const COMMON_HEADERS: Record<string, string> = {
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
};

function answer(res: ServerResponse, status: number, type: string, body: Buffer | string, policy = INERT): void {
  res.writeHead(status, { ...COMMON_HEADERS, 'Content-Security-Policy': policy, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  res.end(res.req.method === 'HEAD' ? undefined : body);
}

const say = (res: ServerResponse, status: number, message: string): void => answer(res, status, 'text/plain; charset=utf-8', `${message}\n`);
const refuse = (res: ServerResponse, refusal: Refusal): void => say(res, refusal.status, refusal.message);
const json = (res: ServerResponse, status: number, value: unknown): void => answer(res, status, 'application/json; charset=utf-8', JSON.stringify(value));

/** The body, or null when it is over the limit; the rest of a body that is too long is read and dropped. */
function bodyOf(req: IncomingMessage): Promise<string | null> {
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) {
    req.resume();
    return Promise.resolve(null);
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) return void chunks.push(chunk);
      chunks.length = 0;
      resolve(null);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function write(req: IncomingMessage, res: ServerResponse, site: Site): Promise<void> {
  const problem = writeProblem(req, site);
  if (problem !== null) return refuse(res, problem);
  const text = await bodyOf(req);
  if (text === null) {
    res.shouldKeepAlive = false;
    return json(res, 413, { error: `The body is over ${Math.ceil(MAX_BODY_BYTES / 1024)} KB. Nothing was written` });
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(res, 400, { error: 'The body is not JSON. Nothing was written' });
  }
  json(res, 200, await site.ignores.apply(body));
}

async function entries(req: IncomingMessage, res: ServerResponse, site: Site): Promise<void> {
  if (req.method === 'POST') return write(req, res, site);
  if (req.method !== 'GET') return say(res, 405, 'Method not allowed');
  const problem = tokenProblem(req, site);
  if (problem !== null) return refuse(res, problem);
  json(res, 200, await site.ignores.state());
}

async function handle(req: IncomingMessage, res: ServerResponse, site: Site): Promise<void> {
  const admitted = admit(req, site);
  if (!('parts' in admitted)) return refuse(res, admitted);
  const path = admitted.parts.join('/');
  if (path === IGNORES_PATH) return entries(req, res, site);
  if (req.method !== 'GET' && req.method !== 'HEAD') return say(res, 405, 'Method not allowed');
  if (path === '') return answer(res, 200, 'text/html; charset=utf-8', site.html, `${site.policy}; frame-ancestors 'none'`);
  const file = await servedFile(site.runDir, admitted.parts);
  if (file === null) return say(res, 404, 'Not found');
  answer(res, 200, file.type, file.bytes);
}

/** A refusal in its own words; anything else is a bare 500: no path and no stack reaches the page. */
function failed(res: ServerResponse, error: unknown): void {
  if (res.headersSent) return void res.destroy();
  if (error instanceof LiveRefusal) return json(res, error.status, { error: error.message });
  json(res, 500, { error: 'Something went wrong. Nothing is known to have been written' });
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      // a failed accept (no file handles left) costs that connection, never the command
      server.on('error', () => undefined);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

export async function startLiveServer(input: LiveServerInput): Promise<LiveServer> {
  const key = randomBytes(32).toString('base64url');
  const token = randomBytes(32).toString('base64url');
  const { html, policy } = input.page(token);
  const site: Site = { port: 0, key, token, runDir: input.runDir, ignores: input.ignores, html: Buffer.from(html), policy };
  const limits = { requestTimeout: REQUEST_TIMEOUT_MS, headersTimeout: HEADERS_TIMEOUT_MS, connectionsCheckingInterval: 1000 };
  // the two-argument form: a request that fails, however it fails, is answered here and never ends the process
  const server = createServer(limits, (req, res) => void handle(req, res, site).catch((e: unknown) => failed(res, e)));
  server.maxConnections = MAX_CONNECTIONS;
  site.port = await listen(server);
  const close = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await input.ignores.settled();
  };
  return { url: `http://127.0.0.1:${site.port}/${key}/`, port: site.port, key, close };
}
