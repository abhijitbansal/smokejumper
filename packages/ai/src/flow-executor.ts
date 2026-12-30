import type { Page } from 'playwright';
import { guardOrigin, loadDocument, scrubDeep, watchStoppedNavigation, type FlowExecutor, type FlowResult, type Logger, type OriginGuard, type StepResult } from '@smokejumper/core';
import { resolveSpecUrl, type Flow, type Spec } from '@smokejumper/spec';
import { ActionCache } from './cache';
import { msg, OffOriginError, SafetyStopError, settle, type Halted } from './flow-actions';
import { resolveExpect } from './flow-expect';
import { resolveStep } from './flow-step';
import { NewTabError, watchTabs, type FlowTabs } from './flow-tabs';
import type { FlowEnv, FlowRun, FlowRunCtx, Skip, StepTrace } from './flow-types';
import type { ModelClient } from './model-client';
import type { CacheEntry } from './schemas';

export interface FlowExecutorOptions {
  cacheDir: string;
  client: ModelClient | null;
  model: string;
  log: Logger;
  /** the known secrets out of a text: an action that holds one is not kept in the action cache, which is committed (D427) */
  scrub?: (text: string) => string;
  /**
   * milliseconds; the defaults are the design doc's: 5000 to resolve a locator and to act, 2000 for network idle, 300 to
   * settle, and 30000 for a page to load
   */
  timeouts?: { resolveMs?: number; actionMs?: number; idleMs?: number; settleMs?: number; loadMs?: number; tabClaimMs?: number };
}

export interface ConfiguredFlowExecutor extends FlowExecutor {
  warnings(): string[];
}

type RunInput = Parameters<FlowExecutor['run']>[1];

/** What one attempt of a flow needs besides the context its steps work in. */
interface FlowAttempt {
  page: Page;
  spec: Spec;
  flow: Flow;
  base: URL;
  guard: OriginGuard;
  setPhase: (p: string) => void;
  counters: { calls: number };
  stoppedPath: () => string | null;
  tabs: FlowTabs;
  startUrl: string;
  noteSkipped: ((route: string) => void) | undefined;
  actingQuery: string[] | undefined;
}

/** How the steps of a flow ended: a failed flow to return at once, or whether a step or the model skipped the rest. */
type StepsEnd = { failure: FlowRun } | { skipped: Skip | null };

/**
 * The steps of one attempt of a flow. What its steps would write to the cache is held until the attempt ends and written
 * only when no stop is on record then: a navigation that the guard stopped can land during the settle of the step that
 * started it, or during a later step or the expectation, and the step that started it is not told from the one that was
 * running when it landed, so a flow that ended with a stop remembers none of its steps (F7, B2, D354). A flow that ended for
 * any other reason writes them all, as before, so a retry finds them.
 */
async function runFlow(env: FlowEnv, a: FlowAttempt): Promise<FlowRun> {
  const cache = await env.cacheFor(a.spec);
  const held: CacheEntry[] = [];
  // a navigation the guard stopped after an action had returned (B6): a flow-wide fact, read before every model call and retry
  const lateStop: Halted = () => {
    const path = a.stoppedPath();
    return path === null ? null : new SafetyStopError(path);
  };
  const ctx: FlowRunCtx = { page: a.page, base: a.base, guard: a.guard, halted: lateStop, timeouts: env.timeouts, env, spec: a.spec, flow: a.flow, cache, counters: a.counters };
  ctx.startUrl = a.startUrl;
  ctx.noteSkipped = a.noteSkipped;
  if (a.actingQuery !== undefined) ctx.actingQuery = a.actingQuery;
  ctx.followTab = () => followTab(ctx, a.tabs);
  ctx.lateTab = async () => {
    if (a.tabs.late()) await followTab(ctx, a.tabs);
  };
  ctx.elsewhere = () => elsewhereNote(a);
  ctx.acting = () => a.tabs.acting();
  ctx.acted = (effect) => a.tabs.acted(effect);
  try {
    return await runSteps(ctx, a, held);
  } finally {
    ctx.arrival?.close();
    if (a.stoppedPath() === null) for (const entry of held) cache.set(entry);
  }
}

async function runSteps(ctx: FlowRunCtx, a: FlowAttempt, held: CacheEntry[]): Promise<FlowRun> {
  const steps: StepResult[] = [];
  // A tab that the start page opens by itself must be heard of before the first step, or it would read as that step's.
  // Only the short pause: waiting for an idle network here would let a late redirect of the page run before the step.
  await ctx.page.waitForTimeout(ctx.timeouts.settleMs);
  const stepsEnd = await runStepLoop(ctx, a, held, steps);
  if ('failure' in stepsEnd) return stepsEnd.failure;

  // a tab that the last click opened late is where the flow ends and where an expectation is read; on another origin it
  // is that step's failure. Nothing is waited for when no tab was heard of
  if (stepsEnd.skipped === null) {
    const elsewhere = await openedElsewhere(() => ctx.lateTab?.());
    if (elsewhere !== null) return failLastStep(steps, elsewhere.message);
  }

  // a redirect or timer that lands during the last settle is seen here when no expectation checks the origin (D151)
  if (ctx.flow.expect === undefined && stepsEnd.skipped === null) {
    const drifted = ctx.guard.foreignOrigin(ctx.page);
    if (drifted !== null) return { status: 'failed', retryable: false, steps, error: new OffOriginError(drifted).message };
  }

  const { expectResult, skipped } = await runExpectation(ctx, a, steps.length, stepsEnd.skipped);
  if (expectResult?.status === 'failed') {
    // what was expected may be on a tab that no step opened, or on one the flow could not go on in
    const unfollowed = a.tabs.hasUnfollowed() ? ' (a new tab was opened and not followed)' : '';
    const note = a.tabs.openedLater() ? ' (a tab opened later and was not followed)' : unfollowed;
    const away = elsewhereNote(a);
    const error = `${expectResult.error ?? ''}${note}${away === undefined ? '' : ` (${away})`}`;
    return { status: 'failed', steps, expect: { ...expectResult, error }, error: `expectation (${ctx.flow.expect}) not met: ${error}` };
  }
  const status: FlowResult['status'] = skipped ?? (steps.some((s) => s.status === 'healed') ? 'healed' : 'passed');
  return { status, steps, ...(expectResult ? { expect: expectResult } : {}) };
}

/** Each step in turn, a settle after each one that ran; stops at the first step that fails or that a stop ends. */
async function runStepLoop(ctx: FlowRunCtx, a: FlowAttempt, held: CacheEntry[], steps: StepResult[]): Promise<StepsEnd> {
  const trace: StepTrace = { offOrigin: false, safetyStopped: false, sent: false, pending: undefined };
  let skipped: Skip | null = null;
  for (const [index, text] of ctx.flow.steps.entries()) {
    if (skipped) {
      steps.push({ index, text, status: skipped });
      continue;
    }
    a.setPhase(`flow:${ctx.flow.id}:${index}`);
    trace.pending = undefined;
    a.tabs.mark();
    const step = await resolveStep(ctx, trace, index, text);
    steps.push(step);
    if (step.status === 'failed') {
      return { failure: { status: 'failed', retryable: !trace.offOrigin && !trace.safetyStopped && !trace.sent && a.stoppedPath() === null, steps, error: `step ${index} ("${text}") failed: ${step.error ?? ''}` } };
    }
    if (step.status === 'skipped-budget' || step.status === 'skipped-no-model') skipped = step.status;
    else {
      await settle(ctx);
      // the navigation that the step started after its action returned lands here, or in the next step
      // and a tab it opened is where the flow goes on, unless a stop is on record: then nothing is read from any tab
      const late = ctx.halted() ?? (await openedElsewhere(() => ctx.followTab?.()));
      if (late !== null) return { failure: failLastStep(steps, late.message) };
      // the step passed and nothing stopped it yet: held, and written when the flow ends with no stop on record (B2)
      if (trace.pending !== undefined) held.push(trace.pending);
    }
  }
  return { skipped };
}

/** What a failure after a closed tab says, so that a step or an expectation that needs the other site is understood. */
function elsewhereNote({ tabs, base }: FlowAttempt): string | undefined {
  const hosts = tabs.elsewhere();
  return hosts.length === 0 ? undefined : `an earlier step opened ${hosts.join(' and ')} in a new tab, which was closed: a journey acts only on ${base.host}`;
}

/** Goes on in the tab the last actions opened, once it has settled. Throws `NewTabError` for one that failed elsewhere. */
async function followTab(ctx: FlowRunCtx, tabs: FlowTabs): Promise<void> {
  const next = await tabs.follow(ctx.page);
  for (const host of tabs.elsewhere()) ctx.env.warn(`${ctx.spec.id} flow ${ctx.flow.id}: a new tab on ${host} was opened and closed; the journey did not check that page`);
  if (next === ctx.page) return;
  ctx.page = next;
  await settle(ctx);
}

/** The flow's failure for what was seen after its last step had passed: that step fails, and nothing is retried. */
function failLastStep(steps: StepResult[], message: string): FlowRun {
  const step = steps.at(-1) as StepResult;
  steps[steps.length - 1] = { ...step, status: 'failed', error: message };
  return { status: 'failed', retryable: false, steps, error: `step ${step.index} ("${step.text}") failed: ${message}` };
}

/** `followTab` or `lateTab` for the step loop: the tab on another origin is a step's failure, returned rather than thrown. */
async function openedElsewhere(follow: () => Promise<void> | undefined): Promise<NewTabError | null> {
  try {
    await follow();
    return null;
  } catch (e) {
    if (e instanceof NewTabError) return e;
    throw e;
  }
}

/** The expectation of the flow, when it has one: skipped when a step was, else resolved. */
async function runExpectation(
  ctx: FlowRunCtx,
  a: FlowAttempt,
  index: number,
  skippedBefore: Skip | null,
): Promise<{ expectResult: FlowResult['expect']; skipped: Skip | null }> {
  let skipped = skippedBefore;
  const expectText = ctx.flow.expect;
  let expectResult: FlowResult['expect'];
  if (expectText !== undefined) {
    if (skipped) {
      expectResult = { text: expectText, status: skipped };
    } else {
      a.setPhase(`flow:${ctx.flow.id}:${index}`);
      expectResult = await resolveExpect(ctx, index, expectText);
      if (expectResult.status === 'skipped-budget' || expectResult.status === 'skipped-no-model') skipped = expectResult.status;
    }
  }
  return { expectResult, skipped };
}

/** Before the first goto of an attempt, so not even the first page of a flow can be redirected off the app. */
async function gotoStart(page: Page, startUrl: string, guard: OriginGuard): Promise<void> {
  guard.takeBlocked();
  try {
    // a flow starts on a fresh document, on a hash route too: the page may still hold what the last attempt left
    await loadDocument(page, startUrl, { waitUntil: 'load', timeout: 30_000 });
  } catch (e) {
    const blocked = guard.takeBlocked();
    throw blocked !== null ? new OffOriginError(blocked) : e;
  }
}

/** At most two attempts: only a failed step is retried; an unmet expectation is a result, not flakiness. */
async function runAttempts(env: FlowEnv, page: Page, input: RunInput, base: URL, startUrl: string, guard: OriginGuard, counters: { calls: number }): Promise<{ attempts: number; outcome: FlowRun }> {
  const { spec, flow, setPhase, noteSkipped } = input;
  let attempts = 0;
  let outcome: FlowRun = { status: 'error', steps: [] };
  // For the whole run, any page of the context: a navigation that starts after an action returned (a timer, an `await`
  // in the page's handler, a `target=_blank` tab) is stopped by the guard later than the per-action watch of runAction (B6).
  const flowWatch = watchStoppedNavigation(page, { anyPage: true });
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      // a second attempt starts as the first did, with nothing the first left (a closed notice); none where that cannot be
      if (attempt > 1 && (await input.restart?.()) === false) break;
      attempts = attempt;
      // before the first goto, so that a tab the page opens while it loads is heard of
      const tabs = watchTabs(page, guard, env.timeouts.actionMs, undefined, env.timeouts.tabClaimMs);
      try {
        setPhase(`flow:${flow.id}:0`);
        await gotoStart(page, startUrl, guard);
        outcome = await runFlow(env, { page, spec, flow, base, guard, setPhase, counters, tabs, startUrl, noteSkipped, actingQuery: input.excludeQuery, stoppedPath: () => flowWatch?.path ?? null });
      } catch (e) {
        if ((e as Error).name === 'CacheError') throw e;
        outcome = { status: 'error', steps: [], error: msg(e) };
        break;
      } finally {
        // a retry and the next flow start on the first page, with no tab of this attempt left
        await tabs.close();
      }
      // only a failed step is retried; an unmet expectation is a result, not flakiness
      if (outcome.status !== 'failed' || !outcome.retryable) break;
      env.log.debug(`flow ${flow.id} failed on attempt ${attempt}: ${outcome.error ?? ''}`);
    }
  } finally {
    flowWatch?.close();
  }
  return { attempts, outcome };
}

/** The one warning for every action that was not kept; it does not say the value. */
const SECRET_ACTION = 'an action of a flow holds a known secret, so it is not in the action cache: the next run resolves it again';

/** The action cache of each spec, loaded once; what loading warns about goes to `warn`. */
function createCacheFor(opts: FlowExecutorOptions, warn: (w: string) => void): (spec: Spec) => Promise<ActionCache> {
  const caches = new Map<string, Promise<ActionCache>>();
  const { scrub } = opts;
  const holdsSecret = (entry: CacheEntry): boolean => {
    const held = scrub !== undefined && JSON.stringify(scrubDeep(entry, scrub)) !== JSON.stringify(entry);
    if (held) warn(SECRET_ACTION);
    return held;
  };
  return (spec) => {
    let p = caches.get(spec.id);
    if (!p) {
      p = ActionCache.load(opts.cacheDir, spec.id, spec.frontmatter.route, holdsSecret).then((c) => {
        for (const w of c.warnings) warn(w);
        return c;
      });
      caches.set(spec.id, p);
    }
    return p;
  };
}

function flowResultOf(spec: Spec, flow: Flow, viewport: number, outcome: FlowRun, attempts: number, modelCalls: number, durationMs: number): FlowResult {
  return {
    specId: spec.id,
    route: spec.frontmatter.route,
    flowId: flow.id,
    viewport,
    status: outcome.status,
    attempts,
    // passed only on a retry: still a pass, but a flow that is not stable
    ...(attempts > 1 && (outcome.status === 'passed' || outcome.status === 'healed') ? { flaky: true } : {}),
    steps: outcome.steps,
    ...(outcome.expect ? { expect: outcome.expect } : {}),
    modelCalls,
    durationMs,
    ...(outcome.error !== undefined ? { error: outcome.error } : {}),
  };
}

export function createFlowExecutor(opts: FlowExecutorOptions): ConfiguredFlowExecutor {
  const { client, model, log } = opts;
  const timeouts = {
    resolveMs: opts.timeouts?.resolveMs ?? 5000,
    actionMs: opts.timeouts?.actionMs ?? 5000,
    idleMs: opts.timeouts?.idleMs ?? 2000,
    settleMs: opts.timeouts?.settleMs ?? 300,
    ...(opts.timeouts?.loadMs === undefined ? {} : { loadMs: opts.timeouts.loadMs }),
    ...(opts.timeouts?.tabClaimMs === undefined ? {} : { tabClaimMs: opts.timeouts.tabClaimMs }),
  };
  const warnings: string[] = [];
  const warn = (w: string): void => {
    if (!warnings.includes(w)) warnings.push(w);
  };
  const cacheFor = createCacheFor(opts, warn);
  const env: FlowEnv = { client, model, timeouts, warn, cacheFor, log };

  return {
    warnings: () => [...warnings, ...(client?.warnings ?? [])],
    async run(page, input: RunInput): Promise<FlowResult> {
      const { spec, flow, baseURL } = input;
      const started = Date.now();
      const base = new URL(baseURL);
      const startUrl = resolveSpecUrl(baseURL, spec.frontmatter.url ?? spec.frontmatter.route);
      const counters = { calls: 0 };
      // before the first goto, so not even the first page of a flow can be redirected off the app
      const guard = await guardOrigin(page.context(), base.origin);
      const { attempts, outcome } = await runAttempts(env, page, input, base, startUrl, guard, counters);
      await (await cacheFor(spec)).save();
      const viewport = page.viewportSize()?.width ?? 0;
      return flowResultOf(spec, flow, viewport, outcome, attempts, counters.calls, Date.now() - started);
    },
  };
}
