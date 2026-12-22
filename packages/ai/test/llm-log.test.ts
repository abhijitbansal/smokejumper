import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createLlmLogger } from '../src/index';
import type { LlmLogEntry } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

function entry(over: Partial<LlmLogEntry> = {}): LlmLogEntry {
  return {
    ts: '2026-12-03T10:00:00.000Z',
    purpose: 'resolver',
    model: 'claude-haiku-4-5',
    attempt: 1,
    ok: true,
    durationMs: 12,
    costUsd: 0.0015,
    usage: { inputTokens: 1000, outputTokens: 100 },
    request: { system: 'sys', user: [{ type: 'text', text: 'step: Click Save' }] },
    response: { text: '{"actions": []}' },
    ...over,
  };
}

async function tempFile(): Promise<string> {
  const dir = await makeTempDir('sj-llm-');
  return join(dir, 'runs', '20261203-100000-abcd', 'llm.jsonl');
}

describe('createLlmLogger', () => {
  it('creates the directory and appends one JSON line per entry', async () => {
    const file = await tempFile();
    const logger = createLlmLogger(file);
    await logger.append(entry());
    await logger.append(entry({ attempt: 2, ok: false, error: 'actions: Too small' }));
    const lines = (await readFile(file, 'utf8')).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('');
    expect(JSON.parse(lines[0]!)).toEqual(entry());
    expect(JSON.parse(lines[1]!)).toMatchObject({ attempt: 2, ok: false, error: 'actions: Too small' });
  });

  it('logs image parts as {type, mediaType, ref, sha256, bytes} and never the base64', async () => {
    const file = await tempFile();
    const png = Buffer.from('pretend these are png bytes, long enough to matter');
    const b64 = png.toString('base64');
    await createLlmLogger(file).append(
      entry({
        purpose: 'judge',
        request: {
          system: 'sys',
          user: [
            { type: 'text', text: 'judge this' },
            { type: 'image', mediaType: 'image/png', base64: b64, ref: 'screenshots/checkout@1440.png' },
            { type: 'image', mediaType: 'image/jpeg', base64: b64 },
          ],
        },
      }),
    );
    const raw = await readFile(file, 'utf8');
    expect(raw).not.toContain(b64);
    expect(raw).not.toContain('base64');
    const line = JSON.parse(raw);
    const sha256 = createHash('sha256').update(png).digest('hex');
    expect(line.request.user).toEqual([
      { type: 'text', text: 'judge this' },
      { type: 'image', mediaType: 'image/png', ref: 'screenshots/checkout@1440.png', sha256, bytes: png.length },
      { type: 'image', mediaType: 'image/jpeg', sha256, bytes: png.length },
    ]);
  });

  it('puts every text of a line through the scrub it was given, and hashes an image as it was', async () => {
    const file = await tempFile();
    const png = Buffer.from('png bytes');
    const scrub = (text: string): string => text.replaceAll('hunter2-long-value', 'REDACTED');
    await createLlmLogger(file, scrub).append(
      entry({
        request: {
          system: 'key hunter2-long-value',
          user: [{ type: 'text', text: 'page hunter2-long-value' }, { type: 'image', mediaType: 'image/png', base64: png.toString('base64') }],
          correction: 'you said hunter2-long-value',
        },
        response: { text: 'the page shows hunter2-long-value' },
        error: 'bad answer: hunter2-long-value',
      }),
    );
    const raw = await readFile(file, 'utf8');
    expect(raw).not.toContain('hunter2');
    expect(JSON.parse(raw)).toMatchObject({
      request: { system: 'key REDACTED', correction: 'you said REDACTED', user: [{ text: 'page REDACTED' }, { sha256: createHash('sha256').update(png).digest('hex') }] },
      response: { text: 'the page shows REDACTED' },
      error: 'bad answer: REDACTED',
    });
  });

  it('keeps every line whole under concurrent appends', async () => {
    const file = await tempFile();
    const logger = createLlmLogger(file);
    await Promise.all(
      Array.from({ length: 40 }, (_, i) => logger.append(entry({ attempt: i, response: { text: String(i).repeat(20_000) } }))),
    );
    const lines = (await readFile(file, 'utf8')).trimEnd().split('\n');
    expect(lines).toHaveLength(40);
    const attempts = lines.map((l) => JSON.parse(l).attempt as number);
    expect([...attempts].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i));
  });

  it('records the correction text of a retry attempt', async () => {
    const file = await tempFile();
    await createLlmLogger(file).append(
      entry({ attempt: 2, request: { system: 's', user: [{ type: 'text', text: 'u' }], correction: 'Your answer did not match' } }),
    );
    expect(JSON.parse(await readFile(file, 'utf8')).request.correction).toBe('Your answer did not match');
  });
});
