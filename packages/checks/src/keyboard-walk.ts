// The walk of the `keyboard` check: Tab, and Shift+Tab to be sure of a trap, and no other key (D602).
import type { JSHandle, Page } from 'playwright';
import { namedOf, trapOf } from './keyboard-rules';
import { looksSame, setFocus, stepOf, trapFacts, type CssPath, type Named, type TrapFacts, type Walk } from './keyboard-scan';
import { samePicture } from './same-picture';
import { listOf, numberOf, recordOf } from './scan-answer';

/** The most times Tab is pressed on one page. */
const MOST_PRESSES = 60;
/** The most pairs of pictures that one page takes to be sure that focus cannot be seen. */
const MOST_PICTURES = 10;

export interface Walked {
  /** the controls that looked the same with and without focus */
  unseen: Named[];
  trap: TrapFacts | null;
  /** the walk stopped before it had been round the page */
  cut: boolean;
  /** a control looked the same and no picture was left to be sure of it */
  unjudged: boolean;
}

export interface Walking {
  page: Page;
  walk: JSHandle<Walk>;
  cssPath: JSHandle<CssPath>;
  patterns: string[];
  /** when the walk must end, in ms since the epoch */
  until: number;
}

/** Two pictures of the screen, with focus and without. */
async function samePictures({ page, walk }: Walking): Promise<boolean> {
  const shoot = () => page.screenshot({ animations: 'disabled', caret: 'hide' });
  const focused = await shoot();
  await page.evaluate(setFocus, [walk, false] as const as [JSHandle<Walk>, boolean]);
  try {
    return samePicture(focused, await shoot());
  } finally {
    await page.evaluate(setFocus, [walk, true] as const as [JSHandle<Walk>, boolean]);
  }
}

async function namedFocus({ page, walk, cssPath, patterns }: Walking): Promise<Named> {
  const answer: unknown = await page.evaluate(
    ([state, path, rules]) => {
      const el = state.active()!;
      const name = (el.getAttribute('aria-label') ?? el.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
      return { selector: path(el), name, ignored: rules.findIndex((pattern) => el.closest(pattern) !== null) };
    },
    [walk, cssPath, patterns] as [JSHandle<Walk>, JSHandle<CssPath>, string[]],
  );
  return namedOf(answer);
}

/** Whether Shift+Tab stays among the same elements too: a way back is a way out. */
async function staysBackwards({ page, walk }: Walking, ids: readonly number[]): Promise<boolean> {
  for (let press = 0; press < ids.length + 2; press += 1) {
    await page.keyboard.press('Shift+Tab');
    if (!ids.includes((await page.evaluate(stepOf, walk)).id)) return false;
  }
  return true;
}

async function trapAt(walking: Walking, ids: number[]): Promise<TrapFacts | null> {
  const answer: unknown = await walking.page.evaluate(trapFacts, [walking.walk, ids, walking.cssPath, walking.patterns] as [JSHandle<Walk>, number[], JSHandle<CssPath>, string[]]);
  if (answer === null || !(await staysBackwards(walking, ids))) return null;
  const facts = recordOf(answer);
  return { members: listOf(facts['members'], ids.length).map(namedOf), missed: numberOf(facts['missed']) };
}

/** Looks at one new stop: a control whose focus changes nothing that can be seen. */
async function judgeStop(walking: Walking, unseen: Named[], pictures: { left: number; short: boolean }): Promise<void> {
  if ((await walking.page.evaluate(looksSame, walking.walk)) !== true) return;
  if (pictures.left === 0) {
    pictures.short = true;
    return;
  }
  pictures.left -= 1;
  if (await samePictures(walking)) unseen.push(await namedFocus(walking));
}

/**
 * Presses Tab until the page has been round once, a few elements keep focus, or the limit of presses or of time is met.
 * A round is complete when focus comes back to the first element after it has been outside the page.
 */
export async function walkPage(walking: Walking): Promise<Walked> {
  const { page, walk } = walking;
  const presses: number[] = [];
  const unseen: Named[] = [];
  const opaque = new Set<number>();
  const pictures = { left: MOST_PICTURES, short: false };
  const url = page.url();
  const ended = (cut: boolean, trap: TrapFacts | null = null): Walked => ({ unseen, trap, cut, unjudged: pictures.short });
  let first = 0;
  while (presses.length < MOST_PRESSES && Date.now() < walking.until) {
    await page.keyboard.press('Tab');
    // a focus handler may send the page elsewhere: what is there is not the page of the pass
    if (page.url() !== url) return ended(true);
    const step = await page.evaluate(stepOf, walk);
    presses.push(step.id);
    if (step.opaque) opaque.add(step.id);
    if (step.fresh) await judgeStop(walking, unseen, pictures);
    if (step.id !== 0 && !step.fresh && step.id === first && presses.includes(0)) return ended(false);
    first ||= step.id;
    // a page with nothing to focus
    if (first === 0 && presses.length >= 3) return ended(false);
    const held = trapOf(presses);
    if (held !== null && !held.some((id) => opaque.has(id))) return ended(false, await trapAt(walking, held));
  }
  return ended(true);
}
