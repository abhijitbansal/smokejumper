import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Budget, createLlmLogger, createModelClient } from '../src/index';
import type { ChatProvider, CompletionRequest, CompletionResult, ContentPart, LlmLogEntry, LlmLogger } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

const REMOTE = 'https://api.anthropic.com/v1';
const VerdictSchema = z.object({ verdict: z.enum(['pass', 'fail']) });

type Reply = string | Error | CompletionResult | ((req: CompletionRequest) => CompletionResult);

function scriptedProvider(replies: Reply[]): { provider: ChatProvider; requests: CompletionRequest[] } {
  const requests: CompletionRequest[] = [];
  return {
    requests,
    provider: {
      async complete(req) {
        requests.push(structuredClone(req));
        const next = replies.shift();
        if (next === undefined) throw new Error('no scripted reply left');
        if (next instanceof Error) throw next;
        if (typeof next === 'function') return next(req);
        if (typeof next === 'string') return { text: next, usage: { inputTokens: 1000, outputTokens: 100 } };
        return next;
      },
    },
  };
}

function memoryLogger(): LlmLogger & { entries: LlmLogEntry[] } {
  const entries: LlmLogEntry[] = [];
  return {
    entries,
    async append(e) {
      entries.push(structuredClone(e));
    },
  };
}

const roomy = () => new Budget({ maxUsd: 10, deadline: Number.POSITIVE_INFINITY });
const user: ContentPart[] = [{ type: 'text', text: 'Is the total right?' }];

describe('createModelClient', () => {
  it('parses valid JSON in a ```json fence and charges the actual usage', async () => {
    const { provider, requests } = scriptedProvider(['Here you go:\n```json\n{"verdict": "pass"}\n```']);
    const budget = roomy();
    const client = createModelClient({ provider, budget, logger: memoryLogger(), baseURL: REMOTE });
    const result = await client.call('judge', { model: 'claude-haiku-4-5', system: 'sys', user, schema: VerdictSchema, maxTokens: 400 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual({ verdict: 'pass' });
    // haiku: 1000 input tokens at $1/M + 100 output tokens at $5/M
    expect(result.costUsd).toBeCloseTo(0.0015, 12);
    expect(client.calls).toBe(1);
    expect(budget.spentUsd).toBeCloseTo(0.0015, 12);
    expect(client.spentUsd).toBe(budget.spentUsd);
    expect(client.budget).toBe(budget);
    expect(requests).toEqual([
      {
        model: 'claude-haiku-4-5',
        maxTokens: 400,
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: user },
        ],
      },
    ]);
  });

  it('retries once with the validation error, then returns invalid', async () => {
    const { provider, requests } = scriptedProvider(['{"verdict": "maybe"}', '{"verdict": "perhaps"}']);
    const budget = roomy();
    const client = createModelClient({ provider, budget, logger: memoryLogger(), baseURL: REMOTE });
    const result = await client.call('judge', { model: 'claude-haiku-4-5', system: 'sys', user, schema: VerdictSchema, maxTokens: 400 });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('invalid');
    expect(result.error).toContain('verdict');
    expect(client.calls).toBe(2);
    expect(budget.spentUsd).toBeCloseTo(0.003, 12);

    expect(requests).toHaveLength(2);
    const retry = requests[1]!.messages;
    expect(retry.slice(0, 3)).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: user },
      { role: 'assistant', content: '{"verdict": "maybe"}' },
    ]);
    expect(retry).toHaveLength(4);
    const correction = retry[3]!;
    expect(correction.role).toBe('user');
    expect(correction.content).toMatch(/^Your answer did not match the required JSON schema: verdict: .+\. Reply with only the corrected JSON\.$/);
    expect(correction.content).toContain('"pass"');
  });

  it('sends the extraction error back when the reply has no JSON, and succeeds on the retry', async () => {
    const { provider, requests } = scriptedProvider(['I think it passes.', '{"verdict": "pass"}']);
    const client = createModelClient({ provider, budget: roomy(), logger: memoryLogger(), baseURL: REMOTE });
    const result = await client.call('judge', { model: 'claude-haiku-4-5', system: 'sys', user, schema: VerdictSchema, maxTokens: 400 });

    expect(result).toEqual({ ok: true, value: { verdict: 'pass' }, costUsd: expect.closeTo(0.003, 12) });
    expect(requests[1]!.messages[3]).toEqual({
      role: 'user',
      content:
        'Your answer did not match the required JSON schema: no JSON object or array found in the reply. Reply with only the corrected JSON.',
    });
    expect(client.calls).toBe(2);
  });

  it('refuses before calling the provider when the estimate does not fit the budget', async () => {
    const { provider, requests } = scriptedProvider(['{"verdict": "pass"}']);
    const logger = memoryLogger();
    const budget = new Budget({ maxUsd: 0.001, deadline: Number.POSITIVE_INFINITY });
    const client = createModelClient({ provider, budget, logger, baseURL: REMOTE });
    // 400 output tokens at $5/M alone is $0.002
    const result = await client.call('judge', { model: 'claude-haiku-4-5', system: 'sys', user, schema: VerdictSchema, maxTokens: 400 });

    expect(result).toEqual({ ok: false, reason: 'budget' });
    expect(requests).toHaveLength(0);
    expect(client.calls).toBe(0);
    expect(logger.entries).toHaveLength(0);
    expect(budget.exhausted).toBe('usd');
  });

  it('estimates input tokens plus maxTokens at the model price', async () => {
    const pricing = { dollar: { inputPerMTok: 1_000_000, outputPerMTok: 1_000_000 } }; // $1 per token
    const req = { model: 'dollar', system: 'abcd', user: [{ type: 'text', text: 'efgh' }] as ContentPart[], schema: VerdictSchema, maxTokens: 100 };
    // estimate = ceil(ceil(8 chars / 4) * 1.5) = 3 input tokens + 100 output tokens = $103 (R1: input estimate x1.5)
    const fits = scriptedProvider([{ text: '{"verdict":"pass"}', usage: { inputTokens: 2, outputTokens: 5 } }]);
    const exact = createModelClient({ provider: fits.provider, budget: new Budget({ maxUsd: 103, deadline: Infinity }), logger: memoryLogger(), baseURL: REMOTE, pricing });
    expect((await exact.call('resolver', req)).ok).toBe(true);
    expect(exact.spentUsd).toBe(7);

    const short = scriptedProvider(['{"verdict":"pass"}']);
    const tight = createModelClient({ provider: short.provider, budget: new Budget({ maxUsd: 102.5, deadline: Infinity }), logger: memoryLogger(), baseURL: REMOTE, pricing });
    expect(await tight.call('resolver', req)).toEqual({ ok: false, reason: 'budget' });
    expect(short.requests).toHaveLength(0);
  });

  it('stops before the retry when the time budget runs out', async () => {
    let now = 0;
    const budget = new Budget({ maxUsd: 10, deadline: 1_000, now: () => now });
    const { provider, requests } = scriptedProvider([
      () => {
        now = 5_000; // the first call took the run past its deadline
        return { text: 'not json', usage: { inputTokens: 10, outputTokens: 10 } };
      },
    ]);
    const client = createModelClient({ provider, budget, logger: memoryLogger(), baseURL: REMOTE });
    const result = await client.call('resolver', { model: 'claude-haiku-4-5', system: 's', user, schema: VerdictSchema, maxTokens: 50 });
    expect(result).toEqual({ ok: false, reason: 'budget' });
    expect(requests).toHaveLength(1);
    expect(client.calls).toBe(1);
    expect(budget.exhausted).toBe('time');
  });

  // an error is cut at 1,000 characters and ends up in the report: its secrets are masked before the cut
  it('keeps no part of a secret that the cut of a provider error would split', async () => {
    const token = 'gh' + 'p_' + 'a1B2'.repeat(9); // built from parts, so no committed file holds it
    const { provider } = scriptedProvider([new Error(`${'x '.repeat(490)}${token} tail`)]);
    const client = createModelClient({ provider, budget: roomy(), logger: memoryLogger(), baseURL: REMOTE });
    const result = await client.call('planner', { model: 'claude-sonnet-4-5', system: 's', user, schema: VerdictSchema, maxTokens: 50 });
    const error = result.ok ? '' : (result.error ?? '');
    expect(error).toContain('ghp_…REDACTED');
    expect(error.includes(token.slice(0, 5))).toBe(false);
  });

  it('returns error without retrying when the provider throws', async () => {
    const { provider, requests } = scriptedProvider([new Error('connect ECONNREFUSED 127.0.0.1:9')]);
    const logger = memoryLogger();
    const budget = roomy();
    const client = createModelClient({ provider, budget, logger, baseURL: REMOTE });
    const result = await client.call('planner', { model: 'claude-sonnet-4-5', system: 's', user, schema: VerdictSchema, maxTokens: 50 });
    expect(result).toEqual({ ok: false, reason: 'error', error: 'connect ECONNREFUSED 127.0.0.1:9' });
    expect(requests).toHaveLength(1);
    expect(client.calls).toBe(1);
    expect(budget.spentUsd).toBe(0);
    expect(logger.entries).toHaveLength(1);
    expect(logger.entries[0]).toMatchObject({ purpose: 'planner', attempt: 1, ok: false, costUsd: 0, error: 'connect ECONNREFUSED 127.0.0.1:9' });
    expect(logger.entries[0]!.response).toBeUndefined();
  });

  it('logs one JSONL line per attempt, with images as {ref, sha256, bytes} and no base64', async () => {
    const dir = await makeTempDir('sj-client-');
    const file = join(dir, 'run', 'llm.jsonl');
    const png = Buffer.from('a screenshot, or close enough');
    const b64 = png.toString('base64');
    const parts: ContentPart[] = [
      { type: 'text', text: 'Judge the invariants.' },
      { type: 'image', mediaType: 'image/png', base64: b64, ref: 'screenshots/checkout@1440.png' },
    ];
    const { provider } = scriptedProvider(['{"verdict": 1}', '```json\n{"verdict": "fail"}\n```']);
    const client = createModelClient({ provider, budget: roomy(), logger: createLlmLogger(file), baseURL: REMOTE });
    const result = await client.call('judge', { model: 'claude-haiku-4-5', system: 'judge system', user: parts, schema: VerdictSchema, maxTokens: 300 });
    expect(result.ok).toBe(true);

    const raw = await readFile(file, 'utf8');
    expect(raw).not.toContain(b64);
    const lines = raw.trimEnd().split('\n').map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(client.calls).toBe(lines.length);
    const image = { type: 'image', mediaType: 'image/png', ref: 'screenshots/checkout@1440.png', sha256: createHash('sha256').update(png).digest('hex'), bytes: png.length };
    for (const [i, line] of lines.entries()) {
      expect(line).toMatchObject({ purpose: 'judge', model: 'claude-haiku-4-5', attempt: i + 1, usage: { inputTokens: 1000, outputTokens: 100 } });
      expect(line.request.system).toBe('judge system');
      expect(line.request.user).toEqual([{ type: 'text', text: 'Judge the invariants.' }, image]);
      expect(new Date(line.ts).toISOString()).toBe(line.ts);
      expect(line.durationMs).toBeGreaterThanOrEqual(0);
      expect(line.costUsd).toBeCloseTo(0.0015, 12);
    }
    expect(lines[0]).toMatchObject({ ok: false, response: { text: '{"verdict": 1}' } });
    expect(lines[0].error).toContain('verdict');
    expect(lines[0].request.correction).toBeUndefined();
    expect(lines[1]).toMatchObject({ ok: true, response: { text: '```json\n{"verdict": "fail"}\n```' } });
    expect(lines[1].error).toBeUndefined();
    expect(lines[1].request.correction).toMatch(/^Your answer did not match the required JSON schema/);
  });

  it('is free on a localhost endpoint and honours pricing overrides', async () => {
    const local = scriptedProvider(['{"verdict":"pass"}']);
    const localBudget = new Budget({ maxUsd: 0, deadline: Infinity });
    const free = createModelClient({ provider: local.provider, budget: localBudget, logger: memoryLogger(), baseURL: 'http://localhost:11434/v1' });
    expect(await free.call('resolver', { model: 'llama3.2', system: 's', user, schema: VerdictSchema, maxTokens: 500 })).toEqual({
      ok: true,
      value: { verdict: 'pass' },
      costUsd: 0,
    });
    expect(free.warnings).toEqual([]);

    const priced = scriptedProvider(['{"verdict":"pass"}']);
    const client = createModelClient({
      provider: priced.provider,
      budget: roomy(),
      logger: memoryLogger(),
      baseURL: REMOTE,
      pricing: { 'claude-haiku-4-5': { inputPerMTok: 2, outputPerMTok: 10 } },
    });
    const result = await client.call('resolver', { model: 'claude-haiku-4-5', system: 's', user, schema: VerdictSchema, maxTokens: 50 });
    expect(result.ok && result.costUsd).toBeCloseTo(0.003, 12); // 1000 * 2/M + 100 * 10/M
  });

  it('collects one pricing warning per unknown model', async () => {
    const { provider } = scriptedProvider(['{"verdict":"pass"}', '{"verdict":"pass"}']);
    const client = createModelClient({ provider, budget: roomy(), logger: memoryLogger(), baseURL: 'https://llm.example.com/v1' });
    await client.call('resolver', { model: 'mystery', system: 's', user, schema: VerdictSchema, maxTokens: 10 });
    await client.call('resolver', { model: 'mystery', system: 's', user, schema: VerdictSchema, maxTokens: 10 });
    expect(client.warnings).toEqual(['unknown model "mystery": priced at $3/$15 per million tokens for the budget']);
  });

  it('falls back to estimates when a provider reports unusable usage numbers', async () => {
    const { provider } = scriptedProvider([{ text: '{"verdict":"pass"}', usage: { inputTokens: Number.NaN, outputTokens: -3 } }]);
    const budget = roomy();
    const client = createModelClient({ provider, budget, logger: memoryLogger(), baseURL: REMOTE });
    const result = await client.call('resolver', { model: 'claude-haiku-4-5', system: 'abcd', user: [{ type: 'text', text: 'efgh' }], schema: VerdictSchema, maxTokens: 10 });
    // 2 estimated input tokens at $1/M + ceil(18 chars / 4) = 5 output tokens at $5/M
    expect(result.ok && result.costUsd).toBeCloseTo(0.000027, 12);
    expect(budget.spentUsd).toBeCloseTo(0.000027, 12);
  });

  describe('budget reservations under concurrency', () => {
    // maxUsd fits one call's estimate (about $0.002 at maxTokens 400) but not two.
    const fitsOne = () => new Budget({ maxUsd: 0.003, deadline: Number.POSITIVE_INFINITY });
    const request = { model: 'claude-haiku-4-5', system: 'sys', user, schema: VerdictSchema, maxTokens: 400 };

    it('two concurrent calls on a budget that fits one make exactly one provider call and one budget refusal', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let providerCalls = 0;
      const provider: ChatProvider = {
        async complete() {
          providerCalls += 1;
          await gate;
          return { text: '{"verdict":"pass"}', usage: { inputTokens: 100, outputTokens: 10 } };
        },
      };
      const client = createModelClient({ provider, budget: fitsOne(), logger: memoryLogger(), baseURL: REMOTE });
      const first = client.call('judge', request);
      const second = client.call('judge', request);
      expect(await second).toEqual({ ok: false, reason: 'budget' });
      release();
      const done = await first;
      expect(done.ok).toBe(true);
      expect(providerCalls).toBe(1);
      expect(client.budget.reservedUsd).toBe(0);
      expect(client.budget.spentUsd).toBeCloseTo((100 * 1 + 10 * 5) / 1_000_000, 12);
    });

    it('settles to the actual cost, so the freed headroom admits the next call', async () => {
      const cheap = (text: string): CompletionResult => ({ text, usage: { inputTokens: 100, outputTokens: 10 } });
      const { provider } = scriptedProvider([cheap('{"verdict":"pass"}'), cheap('{"verdict":"fail"}')]);
      const client = createModelClient({ provider, budget: fitsOne(), logger: memoryLogger(), baseURL: REMOTE });
      expect((await client.call('judge', request)).ok).toBe(true);
      expect((await client.call('judge', request)).ok).toBe(true);
      expect(client.calls).toBe(2);
    });

    it('refuses the second call when the first one actually cost enough to leave no room', async () => {
      const { provider } = scriptedProvider(['{"verdict":"pass"}']);
      const client = createModelClient({ provider, budget: fitsOne(), logger: memoryLogger(), baseURL: REMOTE });
      expect((await client.call('judge', request)).ok).toBe(true);
      expect(await client.call('judge', request)).toEqual({ ok: false, reason: 'budget' });
      expect(client.calls).toBe(1);
    });

    it('a provider error releases the reservation and spends nothing', async () => {
      const { provider } = scriptedProvider([new Error('503 upstream'), '{"verdict":"pass"}']);
      const budget = fitsOne();
      const client = createModelClient({ provider, budget, logger: memoryLogger(), baseURL: REMOTE });
      expect(await client.call('judge', request)).toEqual({ ok: false, reason: 'error', error: '503 upstream' });
      expect(budget.reservedUsd).toBe(0);
      expect(budget.spentUsd).toBe(0);
      expect((await client.call('judge', request)).ok).toBe(true);
    });
  });

  describe('actual cost above the estimate (R1)', () => {
    const request = { model: 'claude-haiku-4-5', system: 'sys', user, schema: VerdictSchema, maxTokens: 400 };
    it('stops starting calls as soon as spent reaches the maximum, even when each call cost twice its reservation', async () => {
      // estimate at x1.5 input is about $0.0020; a call that really used 4000 input tokens costs about $0.0060
      const heavy: CompletionResult = { text: '{"verdict":"pass"}', usage: { inputTokens: 4000, outputTokens: 400 } };
      const { provider, requests } = scriptedProvider([heavy, heavy, heavy, heavy]);
      const budget = new Budget({ maxUsd: 0.0085, deadline: Number.POSITIVE_INFINITY });
      const client = createModelClient({ provider, budget, logger: memoryLogger(), baseURL: REMOTE });
      expect((await client.call('judge', request)).ok).toBe(true);
      expect((await client.call('judge', request)).ok).toBe(true);
      expect(budget.spentUsd).toBeGreaterThanOrEqual(0.0085);
      expect(budget.exhausted).toBe('usd');
      expect(await client.call('judge', request)).toEqual({ ok: false, reason: 'budget' });
      expect(requests).toHaveLength(2);
    });
    it('reserves 1.5 times the input estimate plus the output cap', async () => {
      const big: ContentPart[] = [{ type: 'text', text: 'x'.repeat(40_000) }]; // about 10,000 tokens
      const { provider, requests } = scriptedProvider(['{"verdict":"pass"}']);
      // $1 per M input: 10,000 tokens = 0.01 at x1, 0.015 at x1.5; plus 400 output tokens at $5/M = 0.002
      const tight = new Budget({ maxUsd: 0.0165, deadline: Number.POSITIVE_INFINITY });
      const refused = createModelClient({ provider, budget: tight, logger: memoryLogger(), baseURL: REMOTE });
      expect(await refused.call('judge', { ...request, user: big })).toEqual({ ok: false, reason: 'budget' });
      expect(requests).toHaveLength(0);
      const roomy = new Budget({ maxUsd: 0.02, deadline: Number.POSITIVE_INFINITY });
      const ok = createModelClient({ provider, budget: roomy, logger: memoryLogger(), baseURL: REMOTE });
      expect((await ok.call('judge', { ...request, user: big })).ok).toBe(true);
    });
  });
});
