import { createHash } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { scrubDeep } from '@smokejumper/core';
import type { ContentPart, ModelPurpose } from './provider';

/** One provider attempt, as the model client reports it (image parts still carry their base64). */
export interface LlmLogEntry {
  ts: string;
  purpose: ModelPurpose;
  model: string;
  attempt: number;
  ok: boolean;
  durationMs: number;
  costUsd: number;
  usage?: { inputTokens: number; outputTokens: number };
  /** `correction` is the follow-up message of a retry attempt (the previous reply is the line before). */
  request: { system: string; user: ContentPart[]; correction?: string };
  response?: { text: string };
  error?: string;
}

/** An image as written to llm.jsonl: enough to find the screenshot again, never its bytes. */
export interface LoggedImage {
  type: 'image';
  mediaType: string;
  ref?: string;
  sha256: string;
  bytes: number;
}
export type LoggedPart = { type: 'text'; text: string } | LoggedImage;

/** One line of llm.jsonl. */
export type LlmLogLine = Omit<LlmLogEntry, 'request'> & {
  request: { system: string; user: LoggedPart[]; correction?: string };
};

export interface LlmLogger {
  append(entry: LlmLogEntry): Promise<void>;
}

/**
 * JSONL logger for `<runDir>/llm.jsonl`: one line per provider attempt, appended in call order.
 * Image parts are replaced here, at the sink, by `{ type, mediaType, ref, sha256, bytes }`, so no
 * caller can write base64 to disk by accident. The logger never sees an API key. With `scrub` (the caller's known secrets)
 * every text of a line goes through it as it is written (D424); what is sent to the model is not changed.
 */
export function createLlmLogger(file: string, scrub?: (text: string) => string): LlmLogger {
  let tail: Promise<void> = Promise.resolve();
  return {
    append(entry: LlmLogEntry): Promise<void> {
      const line = `${JSON.stringify(scrub ? scrubDeep(toLine(entry), scrub) : toLine(entry))}\n`;
      const write = tail.then(async () => {
        await mkdir(dirname(file), { recursive: true });
        await appendFile(file, line, 'utf8');
      });
      tail = write.catch(() => undefined); // one failed write must not block the ones after it
      return write;
    },
  };
}

function toLine(entry: LlmLogEntry): LlmLogLine {
  const { request } = entry;
  // built key by key so every line reads in the same order
  return {
    ts: entry.ts,
    purpose: entry.purpose,
    model: entry.model,
    attempt: entry.attempt,
    ok: entry.ok,
    durationMs: entry.durationMs,
    costUsd: entry.costUsd,
    ...(entry.usage ? { usage: { inputTokens: entry.usage.inputTokens, outputTokens: entry.usage.outputTokens } } : {}),
    request: {
      system: request.system,
      user: request.user.map(toLoggedPart),
      ...(request.correction !== undefined ? { correction: request.correction } : {}),
    },
    ...(entry.response ? { response: { text: entry.response.text } } : {}),
    ...(entry.error !== undefined ? { error: entry.error } : {}),
  };
}

function toLoggedPart(part: ContentPart): LoggedPart {
  if (part.type === 'text') return { type: 'text', text: part.text };
  const bytes = Buffer.from(part.base64, 'base64');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return part.ref !== undefined
    ? { type: 'image', mediaType: part.mediaType, ref: part.ref, sha256, bytes: bytes.length }
    : { type: 'image', mediaType: part.mediaType, sha256, bytes: bytes.length };
}
