import type { FlowResult, Logger } from '@smokejumper/core';
import type { Flow, Spec } from '@smokejumper/spec';
import type { ActionCache } from './cache';
import type { ActionScope, Timeouts } from './flow-actions';
import type { ModelClient } from './model-client';
import type { CacheEntry } from './schemas';

export type Skip = 'skipped-budget' | 'skipped-no-model';
/** Haiku 5.5 thinks by default and thinking counts toward max_tokens, so the cap leaves room for both (D231). */
export const RESOLVER_MAX_TOKENS = 4000;

/** What every flow of one executor shares. */
export interface FlowEnv {
  client: ModelClient | null;
  model: string;
  timeouts: Timeouts;
  warn: (w: string) => void;
  log: Logger;
  /** the spec's action cache, loaded once per spec */
  cacheFor: (spec: Spec) => Promise<ActionCache>;
}

/** What the steps and the expectation of one attempt of a flow work with. */
export interface FlowRunCtx extends ActionScope {
  env: FlowEnv;
  spec: Spec;
  flow: Flow;
  cache: ActionCache;
  counters: { calls: number };
}

/** What the steps of an attempt record as they go, read by the loop that runs them. */
export interface StepTrace {
  offOrigin: boolean;
  safetyStopped: boolean;
  /** The step failed after it had sent what must not be sent twice: the flow is not attempted again. */
  sent: boolean;
  /** What the step that is being resolved would write to the cache: held once the step has passed its settle check (F7). */
  pending: CacheEntry | undefined;
}

export type FlowRun = Pick<FlowResult, 'status' | 'steps' | 'expect' | 'error'> & { retryable?: boolean };
