import { plainLine } from '../text';
import { hintText, type Hint } from './types';

/** The `next:` lines of the plain layout, one per hint, with no newline. The text of a hint holds no value that was not made safe, and goes through `plainLine` all the same. */
export function nextLines(hints: readonly Hint[]): string[] {
  return hints.map((hint) => `next: ${plainLine(hintText(hint))}`);
}
