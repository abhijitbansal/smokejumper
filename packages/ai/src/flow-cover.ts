import { redactAndCut } from '@smokejumper/core';
import type { Page } from 'playwright';

/** The most characters of a box that covers the page that an error repeats. */
const MAX_COVER_CHARS = 80;

/**
 * Runs in the page: the box that lies over the window, as its tag, id and first words, or null. The window is asked at nine
 * points; at seven of them one fixed box, or a dialog, must be on top. The shell of an app is fixed too, so a box that shows
 * more than half of the words of the page is the page and not a cover.
 */
function boxOverWindow(): string | null {
  const DIALOG = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
  const isOver = (el: Element): boolean => el.matches(DIALOG) || getComputedStyle(el).position === 'fixed';
  const words = (el: Element): string => ((el as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim();
  const outermost = (x: number, y: number): Element | null => {
    let found: Element | null = null;
    for (let el = document.elementFromPoint(x, y); el !== null && el !== document.body; el = el.parentElement) if (isOver(el)) found = el;
    return found;
  };
  const at = [0.1, 0.5, 0.9];
  const hits = at.flatMap((x) => at.map((y) => outermost(innerWidth * x, innerHeight * y))).filter((el) => el !== null);
  const boxes = [...new Set(hits)];
  const all = words(document.body).length;
  if (hits.length < 7 || boxes.some((el) => words(el).length * 2 > all && all > 0 && !el.matches(DIALOG))) return null;
  // a backdrop and its dialog are two boxes: the dialog is the one with words
  const shown = boxes.find((el) => el.matches(DIALOG)) ?? boxes.find((el) => words(el) !== '') ?? (boxes[0] as Element);
  const id = shown.id === '' ? '' : ` id="${shown.id}"`;
  const said = (shown.getAttribute('aria-label') ?? words(shown)).replace(/\s+/g, ' ').trim();
  // cut far above what is shown: the text is masked first, and a token cut in two is not seen as one
  return `<${shown.localName}${id}>${said === '' ? '' : ` "${said.slice(0, 5000)}"`}`;
}

/** What an error adds when a box covers the page, such as a full-page advert; empty when none does, or the page cannot say. */
export async function coverNote(page: Page): Promise<string> {
  const box = await page.evaluate(boxOverWindow).catch(() => null);
  return box === null ? '' : `; the page is covered by ${redactAndCut(box, MAX_COVER_CHARS)}`;
}
