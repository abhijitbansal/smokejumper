import { describe, expect, it } from 'vitest';
import { estimateInputTokens, FALLBACK_PRICING, priceFor } from '../src/index';
import type { ChatMessage, ContentPart } from '../src/index';

const image: ContentPart = { type: 'image', mediaType: 'image/png', base64: 'iVBORw0KGgo=' };
const REMOTE = 'https://api.anthropic.com/v1';

describe('estimateInputTokens', () => {
  it('is ceil(text chars / 4) over every message plus 1600 per image part', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: 'abcd' },
      { role: 'user', content: [{ type: 'text', text: 'efghi' }, image, image] },
      { role: 'assistant', content: 'j' },
    ];
    // 4 + 5 + 1 = 10 chars -> ceil(10 / 4) = 3 tokens, plus two images.
    expect(estimateInputTokens(messages)).toBe(3 + 2 * 1600);
  });

  it('is 0 for empty messages and counts an image-only message', () => {
    expect(estimateInputTokens([])).toBe(0);
    expect(estimateInputTokens([{ role: 'user', content: '' }])).toBe(0);
    expect(estimateInputTokens([{ role: 'user', content: [image] }])).toBe(1600);
  });
});

describe('priceFor', () => {
  it('knows the built-in models (USD per million tokens)', () => {
    expect(priceFor('claude-haiku-4-5', REMOTE)).toEqual({ pricing: { inputPerMTok: 1, outputPerMTok: 5 } });
    expect(priceFor('claude-sonnet-4-5', REMOTE)).toEqual({ pricing: { inputPerMTok: 3, outputPerMTok: 15 } });
    expect(priceFor('claude-opus-4-5', REMOTE)).toEqual({ pricing: { inputPerMTok: 5, outputPerMTok: 25 } });
    expect(priceFor('gpt-4o-mini', 'https://api.openai.com/v1')).toEqual({ pricing: { inputPerMTok: 0.15, outputPerMTok: 0.6 } });
    expect(priceFor('gpt-4.1-mini', 'https://api.openai.com/v1')).toEqual({ pricing: { inputPerMTok: 0.4, outputPerMTok: 1.6 } });
  });

  it('prices the 5.5 defaults and keeps the 4.5 rows (Claude API model table, 2026-11-03)', () => {
    expect(priceFor('claude-haiku-5-5', REMOTE)).toEqual({ pricing: { inputPerMTok: 0.1, outputPerMTok: 0.5 } });
    expect(priceFor('claude-sonnet-5-5', REMOTE)).toEqual({ pricing: { inputPerMTok: 2, outputPerMTok: 10 } });
    expect(priceFor('claude-haiku-4-5', REMOTE)).toEqual({ pricing: { inputPerMTok: 1, outputPerMTok: 5 } });
    expect(priceFor('claude-sonnet-4-5', REMOTE)).toEqual({ pricing: { inputPerMTok: 3, outputPerMTok: 15 } });
  });

  it('matches dated or tagged ids by prefix', () => {
    expect(priceFor('claude-haiku-4-5-20251001', REMOTE).pricing).toEqual({ inputPerMTok: 1, outputPerMTok: 5 });
    expect(priceFor('claude-haiku-4-5@20251001', REMOTE).pricing).toEqual({ inputPerMTok: 1, outputPerMTok: 5 });
    expect(priceFor('gpt-4o-mini-2024-07-18', REMOTE).pricing).toEqual({ inputPerMTok: 0.15, outputPerMTok: 0.6 });
    expect(priceFor('claude-sonnet-4-5-20250929', REMOTE).warning).toBeUndefined();
  });

  it('does not treat a longer version number as a prefix match', () => {
    const r = priceFor('claude-haiku-4-50', REMOTE);
    expect(r.pricing).toEqual(FALLBACK_PRICING);
    expect(r.warning).toContain('unknown model "claude-haiku-4-50"');
  });

  it('prices any model on a localhost endpoint at $0', () => {
    for (const baseURL of [
      'http://localhost:11434/v1',
      'http://127.0.0.1:8080/v1',
      'http://[::1]:8080/v1',
      'http://0.0.0.0:1234/v1',
      'http://LOCALHOST:1234/v1',
      // any 127.x.x.x address is loopback, and the config accepts them as model.baseURL
      'http://127.0.0.5:8080/v1',
      'http://127.1.2.3/v1',
    ]) {
      expect(priceFor('llama3.2', baseURL), baseURL).toEqual({ pricing: { inputPerMTok: 0, outputPerMTok: 0 } });
      expect(priceFor('claude-haiku-4-5', baseURL).pricing, baseURL).toEqual({ inputPerMTok: 0, outputPerMTok: 0 });
    }
  });

  it('prices a model on a remote address next to the loopback range at the fallback, with a warning', () => {
    for (const baseURL of ['http://128.0.0.1/v1', 'http://126.255.255.255/v1', 'http://127.0.0.1.example.com/v1']) {
      const r = priceFor('llama3.2', baseURL);
      expect(r.pricing, baseURL).toEqual(FALLBACK_PRICING);
      expect(r.warning, baseURL).toContain('unknown model "llama3.2"');
    }
  });

  it('prices an unknown remote model at $3/$15 with a warning', () => {
    expect(priceFor('mystery-model', 'https://llm.example.com/v1')).toEqual({
      pricing: { inputPerMTok: 3, outputPerMTok: 15 },
      warning: 'unknown model "mystery-model": priced at $3/$15 per million tokens for the budget',
    });
    expect(FALLBACK_PRICING).toEqual({ inputPerMTok: 3, outputPerMTok: 15 });
  });

  it('treats an unparseable baseURL as remote', () => {
    expect(priceFor('mystery-model', 'not a url').pricing).toEqual(FALLBACK_PRICING);
  });

  it('lets an override win by exact id, over the table and over localhost', () => {
    const overrides = {
      'claude-haiku-4-5': { inputPerMTok: 2, outputPerMTok: 10 },
      'mystery-model': { inputPerMTok: 0.5, outputPerMTok: 1 },
    };
    expect(priceFor('claude-haiku-4-5', REMOTE, overrides)).toEqual({ pricing: { inputPerMTok: 2, outputPerMTok: 10 } });
    expect(priceFor('mystery-model', REMOTE, overrides)).toEqual({ pricing: { inputPerMTok: 0.5, outputPerMTok: 1 } });
    expect(priceFor('mystery-model', 'http://localhost:1/v1', overrides).pricing).toEqual({ inputPerMTok: 0.5, outputPerMTok: 1 });
    // exact id only: a dated id does not pick up the override for its prefix
    expect(priceFor('claude-haiku-4-5-20251001', REMOTE, overrides).pricing).toEqual({ inputPerMTok: 1, outputPerMTok: 5 });
  });

  it('ignores inherited object keys as overrides and as model ids', () => {
    expect(priceFor('toString', REMOTE, {}).pricing).toEqual(FALLBACK_PRICING);
    expect(priceFor('constructor', REMOTE).pricing).toEqual(FALLBACK_PRICING);
  });

  it.each([
    ['claude-fable-5-2', 8, 40],
    ['claude-fable-5-1', 10, 50],
    ['claude-fable-5', 10, 50],
    ['claude-opus-5-6', 4, 20],
    ['claude-opus-5-5', 4, 20],
    ['claude-opus-5', 5, 25],
    ['claude-sonnet-5-6', 2, 10],
    ['claude-sonnet-5', 2, 10],
  ])('charges the list price of %s, without a warning', (model, inputPerMTok, outputPerMTok) => {
    expect(priceFor(model, REMOTE)).toEqual({ pricing: { inputPerMTok, outputPerMTok } });
  });

  it.each(['claude-opus-5-9', 'claude-sonnet-5-10', 'claude-fable-5-3'])('does not take the later version %s for the model its name starts with', (model) => {
    const r = priceFor(model, REMOTE);
    expect(r.pricing).toEqual(FALLBACK_PRICING);
    expect(r.warning).toContain(`unknown model "${model}"`);
  });

  it('still takes a dated id for its model when the model name ends in one number', () => {
    expect(priceFor('claude-opus-5-20260401', REMOTE)).toEqual({ pricing: { inputPerMTok: 5, outputPerMTok: 25 } });
  });
});
