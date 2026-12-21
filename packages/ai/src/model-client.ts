import type { ZodType } from 'zod';
import { redactText } from '@smokejumper/core';
import type { Budget } from './budget';
import { extractJson, summarizeIssues } from './json';
import type { LlmLogEntry, LlmLogger } from './llm-log';
import { estimateInputTokens, estimateTextTokens, priceFor, type Pricing } from './pricing';
import type { ChatMessage, ChatProvider, CompletionResult, ContentPart, ModelPurpose } from './provider';

export type CallResult<T> =
  | { ok: true; value: T; costUsd: number }
  | { ok: false; reason: 'budget' | 'error' | 'invalid'; error?: string };

export interface ModelCallRequest<T> {
  model: string;
  system: string;
  user: ContentPart[];
  schema: ZodType<T>;
  maxTokens: number;
}

export interface ModelClient {
  call<T>(purpose: ModelPurpose, req: ModelCallRequest<T>): Promise<CallResult<T>>;
  /** provider calls made, failed ones included */
  readonly calls: number;
  /** mirrors the budget, which may be shared with other clients */
  readonly spentUsd: number;
  readonly budget: Budget;
  /** pricing warnings (unknown models), one per model, in first-use order */
  readonly warnings: readonly string[];
}

/** One answer plus one retry that sends the validation error back (D35). */
const MAX_ATTEMPTS = 2;
/** chars/4 undercounts CJK, emoji and code, so the reservation holds the input estimate x1.5 (R1) */
const INPUT_ESTIMATE_MARGIN = 1.5;
const MAX_ERROR_CHARS = 1_000;

interface ClientDeps {
  provider: ChatProvider;
  budget: Budget;
  logger: LlmLogger;
}

/** What one attempt came to: the end of the call (no budget, a provider error), or a charged answer to check. */
type AttemptEnd<T> = { final: CallResult<T> } | { attemptUsd: number; text: string; checked: ReturnType<typeof validate<T>> };

/** One attempt: reserve, ask the provider, charge the real usage, validate the reply, log it. */
async function runAttempt<T>(
  deps: ClientDeps,
  counter: { calls: number },
  pricing: Pricing,
  purpose: ModelPurpose,
  req: ModelCallRequest<T>,
  messages: ChatMessage[],
  correction: string | undefined,
  attempt: number,
): Promise<AttemptEnd<T>> {
  const estimateUsd = costUsd(pricing, Math.ceil(estimateInputTokens(messages) * INPUT_ESTIMATE_MARGIN), req.maxTokens);
  const reservation = deps.budget.reserve(estimateUsd);
  if (!reservation) return { final: { ok: false, reason: 'budget' } };

  const base: Pick<LlmLogEntry, 'ts' | 'purpose' | 'model' | 'attempt' | 'request'> = {
    ts: new Date().toISOString(),
    purpose,
    model: req.model,
    attempt,
    request: { system: req.system, user: req.user, ...(correction !== undefined ? { correction } : {}) },
  };
  const started = performance.now();
  counter.calls += 1;
  let result: CompletionResult;
  try {
    result = await deps.provider.complete({ model: req.model, messages: [...messages], maxTokens: req.maxTokens });
  } catch (err) {
    reservation.release();
    const error = clip(err instanceof Error ? err.message || err.name : String(err));
    await deps.logger.append({ ...base, ok: false, durationMs: since(started), costUsd: 0, error });
    return { final: { ok: false, reason: 'error', error } };
  }
  const durationMs = since(started);
  const usage = usageOf(result, messages);
  const attemptUsd = costUsd(pricing, usage.inputTokens, usage.outputTokens);
  reservation.settle(attemptUsd);

  const checked = validate(result.text, req.schema);
  await deps.logger.append({
    ...base,
    ok: checked.ok,
    durationMs,
    costUsd: attemptUsd,
    usage,
    response: { text: result.text },
    ...(checked.ok ? {} : { error: checked.error }),
  });
  return { attemptUsd, text: result.text, checked };
}

/** The attempts of one call: at most MAX_ATTEMPTS, the second one told what was wrong with the first (D35). */
async function callModel<T>(deps: ClientDeps, counter: { calls: number }, pricing: Pricing, purpose: ModelPurpose, req: ModelCallRequest<T>): Promise<CallResult<T>> {
  const messages: ChatMessage[] = [
    { role: 'system', content: req.system },
    { role: 'user', content: req.user },
  ];
  let correction: string | undefined;
  let totalUsd = 0;
  let lastError = '';

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const end = await runAttempt(deps, counter, pricing, purpose, req, messages, correction, attempt);
    if ('final' in end) return end.final;
    totalUsd += end.attemptUsd;
    if (end.checked.ok) return { ok: true, value: end.checked.value, costUsd: totalUsd };

    lastError = end.checked.error;
    if (attempt < MAX_ATTEMPTS) {
      correction = `Your answer did not match the required JSON schema: ${end.checked.error.replace(/[.\s]+$/, '')}. Reply with only the corrected JSON.`;
      messages.push({ role: 'assistant', content: end.text }, { role: 'user', content: correction });
    }
  }
  return { ok: false, reason: 'invalid', error: lastError };
}

/**
 * Every model call goes through here: the budget is checked before each attempt (D37, input estimate
 * plus `maxTokens` of output), the actual usage is charged after it, the reply's JSON is validated
 * with the caller's zod schema, and every attempt is logged.
 */
export function createModelClient(opts: {
  provider: ChatProvider;
  budget: Budget;
  logger: LlmLogger;
  baseURL: string;
  pricing?: Record<string, Pricing>;
}): ModelClient {
  const { budget } = opts;
  const counter = { calls: 0 };
  const warnings: string[] = [];
  const prices = new Map<string, Pricing>();

  const priceOf = (model: string): Pricing => {
    let pricing = prices.get(model);
    if (!pricing) {
      const priced = priceFor(model, opts.baseURL, opts.pricing);
      if (priced.warning) warnings.push(priced.warning);
      pricing = priced.pricing;
      prices.set(model, pricing);
    }
    return pricing;
  };

  return {
    call: async (purpose, req) => callModel(opts, counter, priceOf(req.model), purpose, req),
    get calls() {
      return counter.calls;
    },
    get spentUsd() {
      return budget.spentUsd;
    },
    get budget() {
      return budget;
    },
    get warnings() {
      return warnings;
    },
  };
}

function usageOf(result: CompletionResult, messages: ChatMessage[]): { inputTokens: number; outputTokens: number } {
  return {
    inputTokens: tokens(result.usage?.inputTokens) ?? estimateInputTokens(messages),
    outputTokens: tokens(result.usage?.outputTokens) ?? estimateTextTokens(result.text),
  };
}

function validate<T>(text: string, schema: ZodType<T>): { ok: true; value: T } | { ok: false; error: string } {
  const extracted = extractJson(text);
  if (!extracted.ok) return extracted;
  const parsed = schema.safeParse(extracted.value);
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, error: clip(summarizeIssues(parsed.error.issues)) };
}

function costUsd(pricing: Pricing, inputTokens: number, outputTokens: number): number {
  return (inputTokens * pricing.inputPerMTok + outputTokens * pricing.outputPerMTok) / 1_000_000;
}

function tokens(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function since(started: number): number {
  return Math.max(0, Math.round(performance.now() - started));
}

function clip(text: string): string {
  // masked before it is cut: a secret across the cut has no shape any more
  const safe = redactText(text);
  return safe.length > MAX_ERROR_CHARS ? `${safe.slice(0, MAX_ERROR_CHARS)}…` : safe;
}
