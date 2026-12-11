import type { ChatProvider, CompletionRequest, CompletionResult } from '../../src/index';

export interface FakeModel {
  provider: ChatProvider;
  requests: CompletionRequest[];
}

/** Answers by the step or expectation text found in the prompt; fails the call when nothing matches. */
export function fakeModel(answers: Array<{ when: string; reply: unknown }>, usage = { inputTokens: 200, outputTokens: 40 }): FakeModel {
  const requests: CompletionRequest[] = [];
  return {
    requests,
    provider: {
      async complete(req): Promise<CompletionResult> {
        requests.push(structuredClone(req));
        const user = req.messages.find((m) => m.role === 'user');
        const text = typeof user?.content === 'string' ? user.content : (user?.content ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('\n');
        const hit = answers.find((a) => text.includes(a.when));
        if (!hit) throw new Error(`fake model has no answer for: ${text.slice(0, 120)}`);
        return { text: JSON.stringify(hit.reply), usage };
      },
    },
  };
}
