/** The first error of a job, carried out of `pool` so `executeRun` can add what the run measured. */
export class PoolFailure {
  constructor(readonly reason: unknown) {}
}

/**
 * Runs `fn` over `items` with `size` workers. After the first error no worker takes a new item, the items
 * already running finish (their results are kept), and then the error is thrown as a `PoolFailure`.
 */
export async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failure: PoolFailure | undefined;
  const worker = async (): Promise<void> => {
    for (let i = next++; i < items.length && failure === undefined; i = next++) {
      try {
        await fn(items[i] as T);
      } catch (e) {
        failure ??= new PoolFailure(e);
        return;
      }
    }
  };
  await Promise.allSettled(Array.from({ length: Math.max(1, Math.min(size, items.length)) }, worker));
  if (failure) throw failure;
}
