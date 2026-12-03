/**
 * The run's model budget (D37): money and wall time. Once either is exhausted it stays exhausted,
 * so every later step reports `skipped-budget` instead of trying again.
 */
export class Budget {
  readonly maxUsd: number;
  readonly deadline: number;
  readonly #now: () => number;
  #spentUsd = 0;
  #exhausted: false | 'usd' | 'time' = false;

  constructor(opts: { maxUsd: number; deadline: number; now?: () => number }) {
    this.maxUsd = opts.maxUsd;
    this.deadline = opts.deadline;
    this.#now = opts.now ?? Date.now;
  }

  get spentUsd(): number {
    return this.#spentUsd;
  }

  get exhausted(): false | 'usd' | 'time' {
    return this.#exhausted;
  }

  /** False once usd or time is exhausted; flips to exhausted when the deadline has passed or the estimate does not fit. */
  canSpend(estimateUsd: number): boolean {
    if (this.#exhausted) return false;
    if (this.#now() >= this.deadline) {
      this.#exhausted = 'time';
      return false;
    }
    if (this.#spentUsd + estimateUsd > this.maxUsd) {
      this.#exhausted = 'usd';
      return false;
    }
    return true;
  }

  charge(usd: number): void {
    if (!Number.isFinite(usd) || usd < 0) {
      throw new RangeError(`Budget.charge needs a finite, non-negative amount (got ${usd})`);
    }
    this.#spentUsd += usd;
  }
}
