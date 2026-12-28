// The part of the `keyboard` check that uses no browser: what a scan of the page answered (D434), and when a walk with the
// Tab key is going round in a few elements (D602).
import { redactAndCut } from '@smokejumper/core';
import type { Named } from './keyboard-scan';
import { numberOf, recordOf, selectorOf, stringOf } from './scan-answer';

/** What a scan answered about one element. It throws on another shape: the page can change what a scan returns. */
export function namedOf(value: unknown): Named {
  const named = recordOf(value);
  return { selector: selectorOf(named['selector']), name: redactAndCut(stringOf(named['name']), 200), ignored: numberOf(named['ignored']) };
}

/** The most elements a trap is looked for in: a larger round is taken for the page itself. */
const MOST = 8;
/** The presses one element has to keep focus for: a date or a time field takes several on its own. */
const SAME = 10;

/**
 * The elements that the last presses go round in, or null. `presses` names the element that had focus after each press,
 * `0` for none of the page: a page that can be left shows one in every round. A group of two or more is told by where
 * focus moves to, so that a field with several parts, which holds it for several presses, is not taken for one.
 */
export function trapOf(presses: readonly number[]): number[] | null {
  const last = presses.slice(-SAME);
  if (last.length === SAME && last[0] !== 0 && last.every((id) => id === last[0])) return [last[0]!];
  const moves = presses.filter((id, i) => id !== presses[i - 1]);
  for (let size = 2; size <= MOST; size += 1) {
    // twice round and two more, so that it is no accident
    const tail = moves.slice(-(2 * size + 2));
    const held = new Set(tail);
    if (tail.length === 2 * size + 2 && held.size === size && !held.has(0)) return [...held].sort((a, b) => a - b);
  }
  return null;
}
