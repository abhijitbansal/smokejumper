import { captureAriaSnapshot, type StepResult } from '@smokejumper/core';
import { cacheKey } from './cache';
import { firstResolvable, msg, OffOriginError, runActions, SafetyStopError, whyUnresolved } from './flow-actions';
import { NewTabError } from './flow-tabs';
import { RESOLVER_MAX_TOKENS, type FlowRunCtx, type StepTrace } from './flow-types';
import { refusingMask } from './mask-answer';
import { buildResolverPrompt } from './prompts/resolver';
import { parseStepRule } from './rules';
import { ResolverStepOutputSchema, type Action, type CacheEntry } from './schemas';

/** What an earlier attempt at the step left behind, read lazily by the outcomes. */
interface StepState {
  healedFrom: Action[] | undefined;
  lastError: string;
}

/** The ways one step ends, and the cache entry it would remember. */
function stepOutcomes(ctx: FlowRunCtx, trace: StepTrace, st: StepState, key: string, index: number, text: string) {
  const done = (status: StepResult['status'], resolvedBy?: StepResult['resolvedBy'], error?: string): StepResult => ({
    index,
    text,
    status,
    ...(resolvedBy ? { resolvedBy } : {}),
    ...(error !== undefined ? { error } : {}),
  });
  const remember = (actions: Action[], fp: string | undefined, by: 'rules' | 'model'): void => {
    const entry: CacheEntry = {
      key,
      flowId: ctx.flow.id,
      stepIndex: index,
      stepText: text,
      kind: 'step',
      actions,
      ...(fp ? { domFingerprint: fp } : {}),
      resolvedBy: by,
      ...(by === 'model' ? { model: ctx.env.model } : {}),
      updatedAt: new Date().toISOString(),
      ...(st.healedFrom ? { healedFrom: st.healedFrom } : {}),
    };
    trace.pending = entry;
  };

  // leaving the app is deterministic: the step fails without a retry, and a retry would request the other origin again
  const leftApp = (origin: string, resolvedBy?: StepResult['resolvedBy']): StepResult => {
    trace.offOrigin = true;
    return done('failed', resolvedBy, new OffOriginError(origin).message);
  };

  // a tab on another origin, seen between two actions of the step: as deterministic as leaving the app
  const openedElsewhere = (e: NewTabError, resolvedBy: StepResult['resolvedBy']): StepResult => {
    trace.offOrigin = true;
    return done('failed', resolvedBy, e.message);
  };

  // the signed-in guard stopped the step's navigation: deterministic, so no rules, no model, no retry
  const stoppedBy = (e: SafetyStopError, resolvedBy: StepResult['resolvedBy']): StepResult => {
    trace.safetyStopped = true;
    return done('failed', resolvedBy, e.message);
  };

  // A step that sent something and then failed ends there: another way, or another attempt of the flow, would send it
  // again, and place an order twice
  const failedAfterSend = (e: unknown, resolvedBy: StepResult['resolvedBy']): StepResult => {
    const halted = ctx.halted();
    if (halted !== null) return stoppedBy(halted, resolvedBy);
    // what was sent can have left the app without the guard seeing it: a redirect hop is not routed
    const strayed = ctx.guard.foreignOrigin(ctx.page);
    if (strayed !== null) return leftApp(strayed, resolvedBy);
    trace.sent = true;
    return done('failed', resolvedBy, `${msg(e)}; the step had ${ctx.sent}, so nothing else was tried`);
  };

  // A navigation that the guard stopped after an earlier step returned, in another tab, or while the page loaded is on record:
  // a cached or rule action must not act on the half-navigating page, and no step goes on once the flow cannot (F5, D352).
  const resolvedBy = (): StepResult['resolvedBy'] => (st.healedFrom ? 'cache' : st.lastError ? 'rules' : undefined);
  const stopBefore = (): StepResult | null => {
    const halted = ctx.halted();
    return halted === null ? null : stoppedBy(halted, resolvedBy());
  };
  return { done, remember, leftApp, openedElsewhere, stoppedBy, failedAfterSend, resolvedBy, stopBefore };
}
type Outcomes = ReturnType<typeof stepOutcomes>;

/** The step's cached actions, or null when there are none or they no longer work (the step is then healed from them). */
async function tryCached(ctx: FlowRunCtx, st: StepState, o: Outcomes, cached: CacheEntry | undefined, index: number, text: string): Promise<StepResult | null> {
  if (!(cached?.kind === 'step' && cached.actions && cached.actions.length > 0)) return null;
  try {
    const fp = await runActions(ctx, cached.actions);
    if (cached.domFingerprint && fp && fp !== cached.domFingerprint) {
      ctx.env.warn(`${ctx.spec.id} flow ${ctx.flow.id} step ${index} ("${text}"): the target element differs from the one cached`);
    }
    return o.done('passed', 'cache');
  } catch (e) {
    if (e instanceof OffOriginError) return o.leftApp(e.origin, 'cache');
    if (e instanceof NewTabError) return o.openedElsewhere(e, 'cache');
    if (e instanceof SafetyStopError) return o.stoppedBy(e, 'cache');
    if (ctx.sent) return o.failedAfterSend(e, 'cache');
    st.healedFrom = cached.actions;
    st.lastError = msg(e);
    return null;
  }
}

/** The step's rule action, or null when no rule names one that can run. */
async function tryRules(ctx: FlowRunCtx, st: StepState, o: Outcomes, text: string): Promise<StepResult | null> {
  const alternatives = parseStepRule(text);
  if (!alternatives) return null;
  try {
    const alt = await firstResolvable(ctx, alternatives);
    // the stop can land while the element is looked for; the action is what it would act on (F5)
    const stoppedWhileLooking = o.stopBefore();
    if (stoppedWhileLooking !== null) return stoppedWhileLooking;
    if (!alt) return null;
    const fp = await runActions(ctx, [alt]);
    o.remember([alt], fp, 'rules');
    return o.done(st.healedFrom ? 'healed' : 'passed', 'rules');
  } catch (e) {
    if (e instanceof OffOriginError) return o.leftApp(e.origin, 'rules');
    if (e instanceof NewTabError) return o.openedElsewhere(e, 'rules');
    if (e instanceof SafetyStopError) return o.stoppedBy(e, 'rules');
    if (ctx.sent) return o.failedAfterSend(e, 'rules');
    st.lastError = msg(e);
    return null;
  }
}

/** Why the step looks for something that is not on the app, after a tab on another origin was closed; undefined when that is not so. */
async function neededElsewhere(ctx: FlowRunCtx, text: string): Promise<string | undefined> {
  const note = ctx.elsewhere?.();
  const alternatives = note === undefined ? null : parseStepRule(text);
  const why = alternatives ? await whyUnresolved(ctx, alternatives) : undefined;
  return why !== undefined && 'absent' in why ? `${why.reason}; ${note}` : undefined;
}

/** A step that needs a model and has none: what the rules could not do with it (D437). */
async function skippedWithReason(ctx: FlowRunCtx, trace: StepTrace, o: Outcomes, text: string): Promise<StepResult> {
  const alternatives = parseStepRule(text);
  const why = alternatives ? await whyUnresolved(ctx, alternatives) : { reason: 'this sentence is not one of the step forms' };
  if (why === undefined) return o.done('skipped-no-model');
  const note = ctx.elsewhere?.();
  // what is not on the app after a tab on another origin was closed may be on that site: a failure, and the same every time
  if (note !== undefined && 'absent' in why) {
    trace.offOrigin = true;
    return o.done('failed', undefined, `${why.reason}; ${note}`);
  }
  const cause = 'cause' in why ? { cause: why.cause } : {};
  return { ...o.done('skipped-no-model'), reason: note === undefined ? why.reason : `${why.reason}; ${note}`, ...cause };
}

/** The model's actions for a step nothing else could resolve. */
async function askModel(ctx: FlowRunCtx, trace: StepTrace, st: StepState, o: Outcomes, text: string): Promise<StepResult> {
  const { client, model } = ctx.env;
  // a stopped navigation leaves the page half-navigating: with no model it is a failure, not a step left to a model that is not there (F6),
  // and with one it is not snapshotted and no paid call is made for a flow that cannot go on
  const stoppedBeforeModel = o.stopBefore();
  if (stoppedBeforeModel !== null) return stoppedBeforeModel;
  if (!client) {
    if (st.healedFrom) return o.done('failed', undefined, `the cached actions no longer work (${st.lastError}) and no model is configured to heal the step`);
    // a rule action that ran and threw is a real failure; only a step nothing could resolve needs a model
    return st.lastError ? o.done('failed', 'rules', st.lastError) : skippedWithReason(ctx, trace, o, text);
  }
  // an earlier attempt (cached or rule actions) can have left the app without the guard seeing it: a redirect hop is not routed
  const strayed = ctx.guard.foreignOrigin(ctx.page);
  if (strayed !== null) return o.leftApp(strayed, o.resolvedBy());
  // what the step means may be on that site: the model would only find another thing of the app (D645)
  // but a step whose actions were found on the app, now or in an earlier run, is one of the app
  const elsewhere = st.healedFrom === undefined && st.lastError === '' ? await neededElsewhere(ctx, text) : undefined;
  if (elsewhere !== undefined) {
    trace.offOrigin = true;
    return o.done('failed', undefined, elsewhere);
  }
  const shown = {
    mode: 'step' as const,
    text,
    url: ctx.page.url(),
    // whole: the prompt masks it and then cuts it
    ariaSnapshot: await captureAriaSnapshot(ctx.page, Number.POSITIVE_INFINITY),
  };
  // the error is sent but is not part of `shown`, which the answer is compared with: the tool writes the mask into it
  const prompt = buildResolverPrompt({ ...shown, ...(st.lastError ? { previousError: st.lastError } : {}) });
  const res = await client.call('resolver', { model, system: prompt.system, user: prompt.user, schema: refusingMask(ResolverStepOutputSchema, shown), maxTokens: RESOLVER_MAX_TOKENS });
  if (!res.ok) {
    if (res.reason === 'budget') return o.done('skipped-budget');
    return o.done('failed', undefined, `the model gave no usable actions (${res.reason}${res.error ? `: ${res.error}` : ''})`);
  }
  ctx.counters.calls += 1;
  try {
    // the stop can land while the model is asked (a second or more): runActions reads it before the first action (B3, D354)
    const fp = await runActions(ctx, res.value.actions);
    o.remember(res.value.actions, fp, 'model');
    return o.done(st.healedFrom ? 'healed' : 'passed', 'model');
  } catch (e) {
    if (e instanceof OffOriginError) return o.leftApp(e.origin, 'model');
    if (e instanceof NewTabError) return o.openedElsewhere(e, 'model');
    if (e instanceof SafetyStopError) return o.stoppedBy(e, 'model');
    return ctx.sent ? o.failedAfterSend(e, 'model') : o.done('failed', 'model', msg(e));
  }
}

/** A step that failed after a tab on another origin was closed says so: it may be a step for that site. */
export async function resolveStep(ctx: FlowRunCtx, trace: StepTrace, index: number, text: string): Promise<StepResult> {
  const step = await resolveOnPage(ctx, trace, index, text);
  const note = ctx.elsewhere?.();
  if (step.status !== 'failed' || note === undefined || step.error?.includes(note) === true) return step;
  return { ...step, error: `${step.error ?? 'failed'}; ${note}` };
}

/** One step: its cached actions, then its rule, then the model; the first that works ends it. */
async function resolveOnPage(ctx: FlowRunCtx, trace: StepTrace, index: number, text: string): Promise<StepResult> {
  const key = cacheKey(ctx.spec.frontmatter.route, ctx.flow.id, index, text);
  const cached = ctx.cache.get(key);
  const st: StepState = { healedFrom: undefined, lastError: '' };
  const o = stepOutcomes(ctx, trace, st, key, index, text);

  // a page that drifted off the app (a timer, a late redirect) is never snapshotted or sent to the model
  const drifted = ctx.guard.foreignOrigin(ctx.page);
  if (drifted !== null) return o.leftApp(drifted);
  const stoppedAtStart = o.stopBefore();
  if (stoppedAtStart !== null) return stoppedAtStart;
  // for the cached and the model's actions too, not only for the rule's own
  ctx.stepText = text;
  delete ctx.sent;
  ctx.warnStep = (message) => ctx.env.warn(`${ctx.spec.id} flow ${ctx.flow.id} step ${index} ("${text}"): ${message}`);
  ctx.namedTexts = (parseStepRule(text) ?? []).flatMap((alt) => ('target' in alt && alt.target !== undefined ? [alt.target] : []));

  const viaCache = await tryCached(ctx, st, o, cached, index, text);
  if (viaCache !== null) return viaCache;
  const viaRules = await tryRules(ctx, st, o, text);
  if (viaRules !== null) return viaRules;
  return askModel(ctx, trace, st, o, text);
}
