import type { RunOutcome } from './types';

export class InfraError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InfraError';
  }
}

/**
 * A job of the run threw (the browser disconnected, auth failed). `executeRun` stops scheduling, lets the jobs
 * already running finish, then throws this with everything measured so far, so the caller can still write a
 * report. `reason` is the first error, unchanged: rethrow it to keep the original message and type.
 */
export class RunInterruptedError extends Error {
  constructor(
    readonly reason: unknown,
    readonly partial: RunOutcome,
  ) {
    super(reason instanceof Error ? reason.message : String(reason));
    this.name = 'RunInterruptedError';
  }
}
