import OpenAI from 'openai';
import { estimateInputTokens, estimateTextTokens } from './pricing';
import type { ChatMessage, ChatProvider, CompletionRequest, CompletionResult, ContentPart } from './provider';

const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * The one real provider: any OpenAI-compatible chat completions endpoint (Anthropic's compatibility
 * endpoint, OpenAI, OpenRouter, Ollama, MLX). No `response_format` (D35): servers differ in support,
 * so the model client validates JSON itself.
 */
export function createOpenAICompatibleProvider(opts: {
  baseURL: string;
  apiKey: string;
  timeoutMs?: number;
}): ChatProvider {
  // The SDK treats an empty baseURL as "use api.openai.com": that would send this key to another vendor.
  if (!isHttpURL(opts.baseURL)) {
    throw new TypeError(`model baseURL must be an absolute http(s) URL (got ${JSON.stringify(opts.baseURL)})`);
  }
  const client = new OpenAI({
    baseURL: opts.baseURL,
    apiKey: opts.apiKey,
    timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxRetries: 1,
    // Config is the only source of truth: never pick up OPENAI_* ids from the environment and send
    // them to a different vendor's endpoint.
    organization: null,
    project: null,
    adminAPIKey: null,
  });

  return {
    async complete(req: CompletionRequest): Promise<CompletionResult> {
      const messages = req.messages.map(toOpenAIMessage);
      let response: OpenAI.ChatCompletion;
      try {
        response = await client.chat.completions.create({
          model: req.model,
          messages,
          max_tokens: req.maxTokens, // the widest-supported field across compatible servers
          // Only when the request sets one: Haiku 5.5 answers 400 to any non-default temperature (D231).
          ...(req.temperature === undefined ? {} : { temperature: req.temperature }),
        });
      } catch (err) {
        throw new Error(redact(errorText(err), opts.apiKey));
      }
      const text = replyText(response);
      const usage = response.usage as Partial<Record<'prompt_tokens' | 'completion_tokens', unknown>> | undefined;
      return {
        text,
        usage: {
          inputTokens: tokenCount(usage?.prompt_tokens) ?? estimateInputTokens(req.messages),
          outputTokens: tokenCount(usage?.completion_tokens) ?? estimateTextTokens(text),
        },
      };
    },
  };
}

function isHttpURL(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function toOpenAIMessage(message: ChatMessage): OpenAI.ChatCompletionMessageParam {
  if (message.role === 'user') {
    if (typeof message.content === 'string') return { role: 'user', content: message.content };
    if (!message.content.some((p) => p.type === 'image')) return { role: 'user', content: joinText(message.content) };
    return { role: 'user', content: message.content.map(toOpenAIPart) };
  }
  const content = typeof message.content === 'string' ? message.content : joinText(message.content);
  return message.role === 'system' ? { role: 'system', content } : { role: 'assistant', content };
}

function joinText(parts: ContentPart[]): string {
  return parts
    .map((p) => {
      if (p.type !== 'text') throw new Error('image parts are only allowed in user messages');
      return p.text;
    })
    .join('\n\n');
}

function toOpenAIPart(part: ContentPart): OpenAI.ChatCompletionContentPart {
  if (part.type === 'text') return { type: 'text', text: part.text };
  return { type: 'image_url', image_url: { url: `data:${part.mediaType};base64,${part.base64}` } };
}

function replyText(response: OpenAI.ChatCompletion): string {
  const content: unknown = response.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    // a few compatible servers answer with content parts instead of a string
    return content
      .map((p: unknown) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : ''))
      .join('');
  }
  return '';
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

/** Servers sometimes echo the key in an error; never let it reach a log line. */
function redact(text: string, secret: string): string {
  if (secret === '') return text;
  return text.split(secret).join('[redacted]');
}
