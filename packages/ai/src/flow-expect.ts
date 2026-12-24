import { captureAriaSnapshot, type FlowResult } from '@smokejumper/core';
import { cacheKey } from './cache';
import { check, msg, OffOriginError } from './flow-actions';
import { NewTabError } from './flow-tabs';
import { RESOLVER_MAX_TOKENS, type FlowRunCtx, type Skip } from './flow-types';
import { refusingMask } from './mask-answer';
import { buildResolverPrompt } from './prompts/resolver';
import { parseExpectRule } from './rules';
import { ResolverExpectOutputSchema, type Assertion } from './schemas';

type ExpectResult = NonNullable<FlowResult['expect']>;
/** What asking the model for assertions came to: no answer to give, a refusal to ask, a failed call, or the assertions. */
type Answer = { skipped: Skip } | { refused: string } | { error: string } | { assertions: Assertion[] };

function remember(ctx: FlowRunCtx, key: string, index: number, text: string, assertions: Assertion[], by: 'rules' | 'model'): void {
  ctx.cache.set({
    key,
    flowId: ctx.flow.id,
    stepIndex: index,
    stepText: text,
    kind: 'expect',
    assertions,
    resolvedBy: by,
    ...(by === 'model' ? { model: ctx.env.model } : {}),
    updatedAt: new Date().toISOString(),
  });
}

async function ask(ctx: FlowRunCtx, text: string, previousError?: string): Promise<Answer> {
  const { client, model } = ctx.env;
  if (!client) return { skipped: 'skipped-no-model' };
  // the cached assertions poll, so a redirect can land after the check at the top: the page is looked at again before it is snapshotted
  const strayed = ctx.guard.foreignOrigin(ctx.page);
  if (strayed !== null) return { refused: new OffOriginError(strayed).message };
  const late = ctx.halted();
  if (late !== null) return { refused: late.message };
  const shown = {
    mode: 'expect' as const,
    text,
    url: ctx.page.url(),
    // whole: the prompt masks it and then cuts it
    ariaSnapshot: await captureAriaSnapshot(ctx.page, Number.POSITIVE_INFINITY),
  };
  // the error is sent but is not part of `shown`, which the answer is compared with: the tool writes the mask into it
  const prompt = buildResolverPrompt({ ...shown, ...(previousError ? { previousError } : {}) });
  const res = await client.call('resolver', { model, system: prompt.system, user: prompt.user, schema: refusingMask(ResolverExpectOutputSchema, shown), maxTokens: RESOLVER_MAX_TOKENS });
  if (!res.ok) return res.reason === 'budget' ? { skipped: 'skipped-budget' } : { error: `${res.reason}${res.error ? `: ${res.error}` : ''}` };
  ctx.counters.calls += 1;
  return { assertions: res.value.assertions };
}

// The checks poll, so a navigation that the guard stopped can land while one runs: what it read is of a half-navigating
// page, and it is not remembered as a working expectation (F6).
function stoppedWhileChecking(ctx: FlowRunCtx, text: string): ExpectResult | null {
  const late = ctx.halted();
  return late === null ? null : { text, status: 'failed', error: late.message };
}

async function expectCached(ctx: FlowRunCtx, text: string, assertions: Assertion[]): Promise<ExpectResult> {
  try {
    await check(ctx, assertions);
    return stoppedWhileChecking(ctx, text) ?? { text, status: 'passed' };
  } catch (e) {
    // a tab on another origin that opened late: nothing is read from any tab, and no replacement is asked for
    if (e instanceof NewTabError) return { text, status: 'failed', error: e.message };
    // D34: a cached assertion never heals; the model may only propose a replacement for a person to review.
    const error = msg(e);
    const proposal = await ask(ctx, text, error);
    if ('refused' in proposal) return { text, status: 'failed', error: proposal.refused };
    return { text, status: 'failed', error, ...('assertions' in proposal ? { proposed: proposal.assertions } : {}) };
  }
}

async function expectByRule(ctx: FlowRunCtx, key: string, index: number, text: string, byRule: Assertion[]): Promise<ExpectResult> {
  try {
    await check(ctx, byRule);
  } catch (e) {
    return { text, status: 'failed', error: msg(e) };
  }
  const stoppedByRule = stoppedWhileChecking(ctx, text);
  if (stoppedByRule !== null) return stoppedByRule;
  remember(ctx, key, index, text, byRule, 'rules');
  return { text, status: 'passed' };
}

async function expectByModel(ctx: FlowRunCtx, key: string, index: number, text: string): Promise<ExpectResult> {
  const answer = await ask(ctx, text);
  if ('refused' in answer) return { text, status: 'failed', error: answer.refused };
  if ('skipped' in answer) return { text, status: answer.skipped };
  if ('error' in answer) return { text, status: 'failed', error: `the model gave no usable assertions (${answer.error})` };
  try {
    await check(ctx, answer.assertions);
  } catch (e) {
    return { text, status: 'failed', error: msg(e), proposed: answer.assertions };
  }
  const stoppedByModel = stoppedWhileChecking(ctx, text);
  if (stoppedByModel !== null) return stoppedByModel;
  remember(ctx, key, index, text, answer.assertions, 'model');
  return { text, status: 'passed' };
}

/** The expectation of a flow: its cached assertions, then its rule, then the model's. */
export async function resolveExpect(ctx: FlowRunCtx, index: number, text: string): Promise<ExpectResult> {
  const drifted = ctx.guard.foreignOrigin(ctx.page);
  if (drifted !== null) return { text, status: 'failed', error: new OffOriginError(drifted).message };
  // a stopped navigation leaves the page half-navigating: nothing is checked on it, and no model is asked about it (B6)
  const halted = ctx.halted();
  if (halted !== null) return { text, status: 'failed', error: halted.message };
  const key = cacheKey(ctx.spec.frontmatter.route, ctx.flow.id, index, text);
  const cached = ctx.cache.get(key);
  if (cached?.kind === 'expect' && cached.assertions && cached.assertions.length > 0) return expectCached(ctx, text, cached.assertions);
  const byRule = parseExpectRule(text);
  if (byRule) return expectByRule(ctx, key, index, text, byRule);
  return expectByModel(ctx, key, index, text);
}
