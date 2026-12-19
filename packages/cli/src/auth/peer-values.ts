// What the read keeps of the other side's words. A program on the port that speaks enough CDP to be taken for Chrome chooses
// every id and every event, so whatever is kept or sent back is short and few, or the read is refused.

/** The longest id kept or sent back. Chrome's target, session, loader and request ids are a few dozen characters. */
export const MAX_ID_CHARS = 256;
/** The most load events held before the one of a navigation is found. The tab gets an empty page: one load a navigation. */
export const MAX_KEPT_LOADS = 64;

export const isId = (value: unknown): value is string => typeof value === 'string' && value.length <= MAX_ID_CHARS;

export interface Refusal {
  /** Ends the read: nothing more of this peer is wanted. */
  refuse(): void;
  /** Rejects with `error` once `refuse` was called; the read is raced against it. */
  refused: Promise<never>;
}

export function refusal(error: Error): Refusal {
  let refuse = (): void => {};
  const refused = new Promise<never>((_, reject) => (refuse = () => reject(error)));
  // no one may be waiting yet
  refused.catch(() => {});
  return { refuse, refused };
}
