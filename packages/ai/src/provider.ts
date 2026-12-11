/**
 * The provider seam. Everything above it (model client, flow executor, judge, planner) talks to a
 * ChatProvider; the OpenAI-compatible adapter and the test fakes are the only implementations.
 */
/** What a model call is for; recorded on every llm.jsonl line. */
export type ModelPurpose = 'planner' | 'resolver' | 'judge';

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: 'image/png' | 'image/jpeg'; base64: string; ref?: string };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
}

export interface CompletionRequest {
  model: string;
  messages: ChatMessage[];
  maxTokens: number;
  temperature?: number;
}

export interface CompletionResult {
  text: string;
  usage: { inputTokens: number; outputTokens: number };
}

export interface ChatProvider {
  complete(req: CompletionRequest): Promise<CompletionResult>;
}
