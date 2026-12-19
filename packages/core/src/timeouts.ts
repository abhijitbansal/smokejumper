/**
 * How long a page pass, a flow pass, the sign-in check of a state and the preflight of `auth from-chrome` wait for the network to go idle (D308).
 * `timeouts.networkIdleMs` overrides it. An idle wait under the slow-fail limit would cut a measurement short.
 */
export const NETWORK_IDLE_MS = 10_000;
