export interface Reservation {
  /** Replace the held estimate with the actual cost. Throws if the reservation is already closed. */
  settle(actualUsd: number): void;
  /** Free the held estimate and spend nothing. A no-op once the reservation is closed. */
  release(): void;
}

/**
 * The run's model budget (D37): money and wall time. Once either is exhausted it stays exhausted,
 * so every later step reports `skipped-budget` instead of trying again.
 */
export class Budget {
  readonly maxUsd: number;
  readonly deadline: number;
  readonly #now: () => number;
  #spentUsd = 0;
  #reservedUsd = 0;
  #exhausted: false | 'usd' | 'time' = false;

  constructor(opts: { maxUsd: number; deadline: number; now?: () => number }) {
    this.maxUsd = opts.maxUsd;
    this.deadline = opts.deadline;
    this.#now = opts.now ?? Date.now;
  }

  get spentUsd(): number {
    return this.#spentUsd;
  }

  /** estimates held by calls that are still in flight */
  get reservedUsd(): number {
    return this.#reservedUsd;
  }

  get exhausted(): false | 'usd' | 'time' {
    return this.#exhausted;
  }

  /**
   * False once usd or time is exhausted, or when the estimate does not fit beside what is already spent
   * and reserved. Time and a budget that cannot fit the estimate even when empty are sticky; a refusal
   * caused only by in-flight reservations is not, because they may be released.
   */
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
    return this.#spentUsd + this.#reservedUsd + estimateUsd <= this.maxUsd;
  }

  /** Hold `estimateUsd` while a call is in flight (D93e), or return null when it does not fit. */
  reserve(estimateUsd: number): Reservation | null {
    if (!Number.isFinite(estimateUsd) || estimateUsd < 0) {
      throw new RangeError(`Budget.reserve needs a finite, non-negative estimate (got ${estimateUsd})`);
    }
    if (!this.canSpend(estimateUsd)) return null;
    this.#reservedUsd += estimateUsd;
    let closed = false;
    const close = (): void => {
      closed = true;
      this.#reservedUsd = Math.max(0, this.#reservedUsd - estimateUsd);
    };
    return {
      settle: (actualUsd: number): void => {
        if (!Number.isFinite(actualUsd) || actualUsd < 0) {
          throw new RangeError(`Reservation.settle needs a finite, non-negative amount (got ${actualUsd})`);
        }
        if (closed) throw new Error('reservation already settled or released');
        close();
        this.#spentUsd += actualUsd;
        // an actual cost above the estimate (text that tokenises worse than chars/4) must not let more calls start
        if (this.#spentUsd >= this.maxUsd && this.#spentUsd > 0) this.#exhausted = 'usd';
      },
      release: (): void => {
        if (!closed) close();
      },
    };
  }

  charge(usd: number): void {
    if (!Number.isFinite(usd) || usd < 0) {
      throw new RangeError(`Budget.charge needs a finite, non-negative amount (got ${usd})`);
    }
    this.#spentUsd += usd;
  }
}
