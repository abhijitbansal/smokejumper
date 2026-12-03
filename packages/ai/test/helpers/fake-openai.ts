import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: any;
}
export interface CannedResponse {
  status?: number;
  body?: unknown;
  /** never answer: lets a test exercise the client timeout */
  hang?: boolean;
}
export interface FakeOpenAI {
  baseURL: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

/**
 * A loopback stand-in for an OpenAI-compatible server: POST /v1/chat/completions answers the
 * canned responses in order (or from a function) and records every request body and header.
 */
export async function startFakeOpenAI(
  responses: CannedResponse[] | ((req: RecordedRequest) => CannedResponse),
): Promise<FakeOpenAI> {
  const requests: RecordedRequest[] = [];
  const queue = Array.isArray(responses) ? [...responses] : null;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const recorded: RecordedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: raw ? JSON.parse(raw) : undefined,
      };
      requests.push(recorded);
      if (recorded.method !== 'POST' || recorded.url !== '/v1/chat/completions') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `no route ${recorded.method} ${recorded.url}` } }));
        return;
      }
      const canned = queue
        ? (queue.shift() ?? { status: 500, body: { error: { message: 'no canned response left' } } })
        : (responses as (r: RecordedRequest) => CannedResponse)(recorded);
      if (canned.hang) return;
      res.writeHead(canned.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(canned.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A chat.completion body as the OpenAI API returns it; `usage` is omitted when not given. */
export function chatCompletion(
  text: string | null,
  usage?: { prompt_tokens: number; completion_tokens: number },
): Record<string, unknown> {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: 0,
    model: 'test-model',
    choices: [
      { index: 0, message: { role: 'assistant', content: text, refusal: null }, finish_reason: 'stop', logprobs: null },
    ],
    ...(usage ? { usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } } : {}),
  };
}
