import type { ChatMessage } from './provider';

export interface Pricing {
  inputPerMTok: number;
  outputPerMTok: number;
}

/** USD per million tokens for the default models and a few common cheap ones (D37). */
const BUILT_IN: ReadonlyMap<string, Pricing> = new Map([
  ['claude-haiku-5-5', { inputPerMTok: 0.1, outputPerMTok: 0.5 }],
  ['claude-sonnet-5-5', { inputPerMTok: 2, outputPerMTok: 10 }],
  ['claude-sonnet-5-6', { inputPerMTok: 2, outputPerMTok: 10 }],
  ['claude-sonnet-5', { inputPerMTok: 2, outputPerMTok: 10 }],
  ['claude-opus-5-6', { inputPerMTok: 4, outputPerMTok: 20 }],
  ['claude-opus-5-5', { inputPerMTok: 4, outputPerMTok: 20 }],
  ['claude-opus-5', { inputPerMTok: 5, outputPerMTok: 25 }],
  ['claude-fable-5-2', { inputPerMTok: 8, outputPerMTok: 40 }],
  ['claude-fable-5-1', { inputPerMTok: 10, outputPerMTok: 50 }],
  ['claude-fable-5', { inputPerMTok: 10, outputPerMTok: 50 }],
  ['claude-haiku-4-5', { inputPerMTok: 1, outputPerMTok: 5 }],
  ['claude-sonnet-4-5', { inputPerMTok: 3, outputPerMTok: 15 }],
  ['claude-opus-4-5', { inputPerMTok: 5, outputPerMTok: 25 }],
  ['gpt-4o-mini', { inputPerMTok: 0.15, outputPerMTok: 0.6 }],
  ['gpt-4.1-mini', { inputPerMTok: 0.4, outputPerMTok: 1.6 }],
]);

/** What an unknown model on a remote endpoint is charged against the budget. A large model can cost more: `model.pricing` sets the real price. */
export const FALLBACK_PRICING: Readonly<Pricing> = Object.freeze({ inputPerMTok: 3, outputPerMTok: 15 });

const FREE: Readonly<Pricing> = Object.freeze({ inputPerMTok: 0, outputPerMTok: 0 });
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

const TOKENS_PER_IMAGE = 1600;
const CHARS_PER_TOKEN = 4;

/** The whole 127.0.0.0/8 loopback range, which the config accepts as a model.baseURL. */
const LOOPBACK_V4 = /^127(\.\d{1,3}){3}$/;

function isLocalEndpoint(baseURL: string): boolean {
  try {
    const { hostname } = new URL(baseURL);
    return LOCAL_HOSTS.has(hostname) || LOOPBACK_V4.test(hostname);
  } catch {
    return false;
  }
}

function builtInPrice(model: string): Pricing | undefined {
  const exact = BUILT_IN.get(model);
  if (exact) return exact;
  // Dated or tagged ids ("claude-haiku-4-5-20251001", "...@20251001") match their base id; the
  // character after the base must not be a letter or digit, so "claude-haiku-4-50" stays unknown. A short number after
  // the base is a later version ("claude-opus-5-9" is not "claude-opus-5"): it stays unknown too, and warns.
  let best: { id: string; pricing: Pricing } | undefined;
  for (const [id, pricing] of BUILT_IN) {
    if (model.length > id.length && model.startsWith(id) && !/^(?:[A-Za-z0-9]|-\d{1,2}(?!\d))/.test(model.slice(id.length))) {
      if (!best || id.length > best.id.length) best = { id, pricing };
    }
  }
  return best?.pricing;
}

/**
 * Price used for the budget (D37): an override (exact id) wins; then any model on a localhost
 * endpoint is free; then the built-in table (exact id, else by prefix); anything else is priced at
 * $3/$15 per million tokens, with a warning.
 */
export function priceFor(
  model: string,
  baseURL: string,
  overrides?: Record<string, Pricing>,
): { pricing: Pricing; warning?: string } {
  if (overrides && Object.hasOwn(overrides, model)) {
    const o = overrides[model] as Pricing;
    return { pricing: { inputPerMTok: o.inputPerMTok, outputPerMTok: o.outputPerMTok } };
  }
  if (isLocalEndpoint(baseURL)) return { pricing: { ...FREE } };
  const known = builtInPrice(model);
  if (known) return { pricing: { ...known } };
  return {
    pricing: { ...FALLBACK_PRICING },
    warning: `unknown model "${model}": priced at $${FALLBACK_PRICING.inputPerMTok}/$${FALLBACK_PRICING.outputPerMTok} per million tokens for the budget`,
  };
}

/** Rough input size: ceil(text chars / 4) over every message, plus 1600 tokens per image part. */
export function estimateInputTokens(messages: ChatMessage[]): number {
  let chars = 0;
  let images = 0;
  for (const message of messages) {
    if (typeof message.content === 'string') {
      chars += message.content.length;
      continue;
    }
    for (const part of message.content) {
      if (part.type === 'text') chars += part.text.length;
      else images += 1;
    }
  }
  return Math.ceil(chars / CHARS_PER_TOKEN) + images * TOKENS_PER_IMAGE;
}

/** Output-size estimate for a reply whose usage the server did not report. */
export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}
