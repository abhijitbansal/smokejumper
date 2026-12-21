/**
 * How long a page pass, a flow pass, the sign-in check of a state and the preflight of `auth from-chrome` wait for the network to go idle (D308).
 * `timeouts.networkIdleMs` overrides it. An idle wait under the slow-fail limit would cut a measurement short.
 */
export const NETWORK_IDLE_MS = 10_000;

/** The warning of a pass whose network did not go idle within `networkIdleMs` (D312): seconds with at most one decimal. */
export function idleWarning(url: string, networkIdleMs: number): string {
  const seconds = Number((networkIdleMs / 1000).toFixed(1));
  return `${url} was still loading after ${seconds} s; it was measured while busy`;
}
