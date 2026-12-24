// What the page answers about a press, for the tests with no browser: the guard that is made in the page, as a handle to it.
import type { Arrival } from '../../src/flow-arrival';

export interface FakeGuard {
  holdsFrame: boolean;
  where: () => { x: number; y: number } | null;
  /** What the last look before the press finds; `anyway` arms the guard whatever it finds. */
  arm: (anyway: boolean) => unknown;
  off: () => void;
  /** What the press hit. */
  hit: () => unknown;
}

/** A handle to a guard that finds the pointer on the element, and hears the press on it. */
export function guardHandle(over: Partial<FakeGuard> = {}) {
  const guard: FakeGuard = { holdsFrame: false, where: () => ({ x: 1, y: 1 }), arm: () => 'armed', off: () => undefined, hit: () => 'element', ...over };
  return { evaluate: async (ask: (g: FakeGuard, arg?: unknown) => unknown, arg?: unknown) => ask(guard, arg) };
}

/** What a page with one frame and no navigation gives. */
export function pageOfOneFrame(mouse: { down: () => Promise<void>; up: () => Promise<void> }) {
  const main = {};
  return { mouse, frames: () => [main], mainFrame: () => main, isClosed: () => false, on: () => undefined, off: () => undefined };
}

export const NO_ARRIVAL: Arrival = { come: async () => false, close: () => undefined };
