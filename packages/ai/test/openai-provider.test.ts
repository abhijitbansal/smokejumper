import { afterEach, describe, expect, it } from 'vitest';
import { createOpenAICompatibleProvider, estimateInputTokens } from '../src/index';
import type { ChatMessage } from '../src/index';
import { chatCompletion, startFakeOpenAI, type FakeOpenAI } from './helpers/fake-openai';

const PNG_B64 = Buffer.from('fake png bytes').toString('base64');

let fake: FakeOpenAI | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

describe('createOpenAICompatibleProvider', () => {
  it('sends model, max_tokens and an image as a data: URL, and maps usage', async () => {
    fake = await startFakeOpenAI([{ body: chatCompletion('{"ok":true}', { prompt_tokens: 120, completion_tokens: 7 }) }]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test' });
    const result = await provider.complete({
      model: 'claude-haiku-4-5',
      maxTokens: 300,
      messages: [
        { role: 'system', content: 'you are a test' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'look at this' },
            { type: 'image', mediaType: 'image/png', base64: PNG_B64, ref: 'screenshots/a.png' },
          ],
        },
      ],
    });
    expect(result).toEqual({ text: '{"ok":true}', usage: { inputTokens: 120, outputTokens: 7 } });

    expect(fake.requests).toHaveLength(1);
    const req = fake.requests[0]!;
    expect(req.url).toBe('/v1/chat/completions');
    expect(req.headers.authorization).toBe('Bearer sk-test');
    expect(req.body.model).toBe('claude-haiku-4-5');
    expect(req.body.max_tokens).toBe(300);
    expect(req.body.response_format).toBeUndefined(); // D35
    expect(req.body.messages).toEqual([
      { role: 'system', content: 'you are a test' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look at this' },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_B64}` } },
        ],
      },
    ]);
  });

  it('sends no temperature key when the request sets none (Haiku 5.5 rejects a non-default value)', async () => {
    fake = await startFakeOpenAI([{ body: chatCompletion('hi', { prompt_tokens: 3, completion_tokens: 1 }) }]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test' });
    await provider.complete({ model: 'claude-haiku-5-5', maxTokens: 10, messages: [{ role: 'user', content: 'q' }] });
    const body = fake.requests[0]!.body;
    expect(Object.keys(body)).not.toContain('temperature');
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model']); // positive control: the body was captured
  });

  it('sends temperature 0 when the request asks for 0 (a falsy value is still set)', async () => {
    fake = await startFakeOpenAI([{ body: chatCompletion('hi', { prompt_tokens: 3, completion_tokens: 1 }) }]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test' });
    await provider.complete({ model: 'm', maxTokens: 10, temperature: 0, messages: [{ role: 'user', content: 'q' }] });
    expect(fake.requests[0]!.body.temperature).toBe(0);
  });

  it('passes an explicit temperature and string contents through', async () => {
    fake = await startFakeOpenAI([{ body: chatCompletion('hi', { prompt_tokens: 3, completion_tokens: 1 }) }]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test' });
    await provider.complete({
      model: 'gpt-4o-mini',
      maxTokens: 10,
      temperature: 0.7,
      messages: [
        { role: 'system', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] },
        { role: 'user', content: 'question' },
        { role: 'assistant', content: 'previous answer' },
        { role: 'user', content: 'follow-up' },
      ],
    });
    const body = fake.requests[0]!.body;
    expect(body.temperature).toBe(0.7);
    expect(body.messages).toEqual([
      { role: 'system', content: 'a\n\nb' },
      { role: 'user', content: 'question' },
      { role: 'assistant', content: 'previous answer' },
      { role: 'user', content: 'follow-up' },
    ]);
  });

  it('estimates usage when the server reports none', async () => {
    fake = await startFakeOpenAI([{ body: chatCompletion('12345678') }]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test' });
    const messages: ChatMessage[] = [
      { role: 'system', content: 'abcdefgh' },
      { role: 'user', content: [{ type: 'text', text: 'ijkl' }, { type: 'image', mediaType: 'image/jpeg', base64: PNG_B64 }] },
    ];
    const result = await provider.complete({ model: 'local', maxTokens: 50, messages });
    expect(result.usage).toEqual({ inputTokens: estimateInputTokens(messages), outputTokens: 2 });
    expect(result.usage.inputTokens).toBe(3 + 1600);
  });

  it('estimates only the usage field that is missing or not a number', async () => {
    fake = await startFakeOpenAI([
      { body: { ...chatCompletion('abcde'), usage: { prompt_tokens: 42 } } },
      { body: { ...chatCompletion('abcde'), usage: { prompt_tokens: 'many', completion_tokens: 9 } } },
    ]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test' });
    const messages: ChatMessage[] = [{ role: 'user', content: 'abcd' }];
    expect((await provider.complete({ model: 'm', maxTokens: 5, messages })).usage).toEqual({ inputTokens: 42, outputTokens: 2 });
    expect((await provider.complete({ model: 'm', maxTokens: 5, messages })).usage).toEqual({ inputTokens: 1, outputTokens: 9 });
  });

  it('returns empty text when the reply has no content', async () => {
    fake = await startFakeOpenAI([{ body: chatCompletion(null, { prompt_tokens: 5, completion_tokens: 0 }) }]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test' });
    const result = await provider.complete({ model: 'm', maxTokens: 5, messages: [{ role: 'user', content: 'x' }] });
    expect(result.text).toBe('');
  });

  it('joins text parts when a server answers with content parts instead of a string', async () => {
    const body = chatCompletion(null, { prompt_tokens: 5, completion_tokens: 3 }) as { choices: Array<{ message: Record<string, unknown> }> };
    body.choices[0]!.message.content = [{ type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }];
    fake = await startFakeOpenAI([{ body }]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test' });
    const result = await provider.complete({ model: 'm', maxTokens: 5, messages: [{ role: 'user', content: 'x' }] });
    expect(result.text).toBe('{"a":1}');
  });

  it('throws on an API error without echoing the API key', async () => {
    fake = await startFakeOpenAI([
      { status: 401, body: { error: { message: 'Incorrect API key provided: sk-secret-123', type: 'invalid_request_error' } } },
    ]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-secret-123' });
    const err = await provider
      .complete({ model: 'm', maxTokens: 5, messages: [{ role: 'user', content: 'x' }] })
      .then(() => null, (e: unknown) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toContain('401');
    expect(err!.message).toContain('[redacted]');
    expect(err!.message).not.toContain('sk-secret-123');
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain('sk-secret-123');
    expect(fake.requests).toHaveLength(1); // a 401 is not retried
  });

  it('redacts a short key too (R4), and leaves other text alone', async () => {
    fake = await startFakeOpenAI([{ status: 401, body: { error: { message: 'Incorrect API key provided: abc123, and more', type: 'invalid_request_error' } } }]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'abc123' });
    const err = await provider.complete({ model: 'm', maxTokens: 5, messages: [{ role: 'user', content: 'x' }] }).then(() => null, (e: unknown) => e as Error);
    expect(err!.message).toContain('Incorrect API key provided: [redacted], and more');
    expect(err!.message).not.toContain('abc123');
  });

  it('times out after timeoutMs and retries exactly once', async () => {
    fake = await startFakeOpenAI(() => ({ hang: true }));
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test', timeoutMs: 150 });
    const started = Date.now();
    await expect(
      provider.complete({ model: 'm', maxTokens: 5, messages: [{ role: 'user', content: 'x' }] }),
    ).rejects.toThrow(/timed out/i);
    expect(fake.requests).toHaveLength(2); // maxRetries: 1
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('does not forward OPENAI_ORG_ID or OPENAI_PROJECT_ID from the environment', async () => {
    const saved = { org: process.env.OPENAI_ORG_ID, project: process.env.OPENAI_PROJECT_ID };
    process.env.OPENAI_ORG_ID = 'org-should-not-leak';
    process.env.OPENAI_PROJECT_ID = 'proj-should-not-leak';
    try {
      fake = await startFakeOpenAI([{ body: chatCompletion('{}', { prompt_tokens: 1, completion_tokens: 1 }) }]);
      const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test' });
      await provider.complete({ model: 'm', maxTokens: 5, messages: [{ role: 'user', content: 'x' }] });
      const headers = fake.requests[0]!.headers;
      expect(headers['openai-organization']).toBeUndefined();
      expect(headers['openai-project']).toBeUndefined();
    } finally {
      if (saved.org === undefined) delete process.env.OPENAI_ORG_ID;
      else process.env.OPENAI_ORG_ID = saved.org;
      if (saved.project === undefined) delete process.env.OPENAI_PROJECT_ID;
      else process.env.OPENAI_PROJECT_ID = saved.project;
    }
  });

  it('refuses a baseURL that is not an absolute http(s) URL, so the SDK never falls back to api.openai.com', () => {
    for (const baseURL of ['', '   ', 'api.anthropic.com/v1', 'ftp://llm.example.com/v1', 'not a url']) {
      expect(() => createOpenAICompatibleProvider({ baseURL, apiKey: 'sk-test' }), JSON.stringify(baseURL)).toThrow(
        'model baseURL must be an absolute http(s) URL',
      );
    }
    expect(() => createOpenAICompatibleProvider({ baseURL: 'http://localhost:11434/v1', apiKey: 'ollama' })).not.toThrow();
  });

  it('rejects an image outside a user message before sending anything', async () => {
    fake = await startFakeOpenAI([{ body: chatCompletion('{}') }]);
    const provider = createOpenAICompatibleProvider({ baseURL: fake.baseURL, apiKey: 'sk-test' });
    await expect(
      provider.complete({
        model: 'm',
        maxTokens: 5,
        messages: [{ role: 'system', content: [{ type: 'image', mediaType: 'image/png', base64: PNG_B64 }] }],
      }),
    ).rejects.toThrow('image parts are only allowed in user messages');
    expect(fake.requests).toHaveLength(0);
  });
});
