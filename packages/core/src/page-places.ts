/**
 * Where each visible text of a page stands (D545): `snapshots/<key>.places.json`, beside the page text. A reviewer names a text,
 * and the tool draws a box round it only when this list says where it is. The page is read twice, right after the picture of the
 * first screen and after the last picture: a text that is not at the same place in both has no box, because it may stand
 * elsewhere in a picture. A failed read gives no file and no warning: then no place is known.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { bounded, type PagePassState } from './page-pass-state';
import { savedPageText } from './page-text';

/** What one page may list, in texts and in characters. A page with more is marked `capped`, and then no text is known to be the only one. */
const MAX_TEXTS = 8000;
const MAX_CHARS = 400_000;
/** How far, in px, a text may move between the two reads and still be at the same place. */
const SAME_PLACE_PX = 1;

const box = z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() });
export type PlaceBox = z.infer<typeof box>;

/** `whole`: the text of an element that holds several, such as a sentence with a bold word. No `box`: it is on the page, and where is not known. */
const placedText = z.object({ text: z.string().min(1), box: box.optional(), whole: z.literal(true).optional() });
export type PlacedText = z.infer<typeof placedText>;

/** A picture of the page by the part of the page it shows, in CSS px from the top left corner of the page, as every box here. */
const placedPicture = box.extend({ path: z.string().min(1) });
export type PlacedPicture = z.infer<typeof placedPicture>;

export const pagePlacesSchema = z.object({ capped: z.literal(true).optional(), pictures: z.array(placedPicture), texts: z.array(placedText) });
export type PagePlaces = z.infer<typeof pagePlacesSchema>;

const readSchema = z.object({ capped: z.boolean(), screen: box, texts: z.array(placedText) });
export type PlacesRead = z.infer<typeof readSchema>;

/** The file of the places that belongs to the page text `snapshots/<key>.yml`. */
export const placesFileOf = (snapshot: string): string => snapshot.replace(/\.yml$/, '.places.json');

/** Runs in the page, sent as source: it refers to nothing but the page's globals. */
function readInPage([maxTexts, maxChars]: readonly [number, number]): unknown {
  type Rect = { left: number; top: number; right: number; bottom: number };
  type Text = { text: string; box?: { x: number; y: number; width: number; height: number }; whole?: true };
  const texts: Text[] = [];
  let chars = 0;
  let capped = false;
  const all: Rect = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
  const oneLine = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();
  const add = (said: string, rect: Rect, clip: Rect, whole = false): void => {
    if (said === '') return;
    // left of the page or above it: no picture shows it
    if (rect.right + scrollX <= 0 || rect.bottom + scrollY <= 0 || rect.right - rect.left <= 1 || rect.bottom - rect.top <= 1) return;
    if (texts.length >= maxTexts || chars + said.length > maxChars) return void (capped = true);
    chars += said.length;
    const isCut = rect.left < clip.left - 1 || rect.top < clip.top - 1 || rect.right > clip.right + 1 || rect.bottom > clip.bottom + 1;
    const at = isCut ? {} : { box: { x: rect.left + scrollX, y: rect.top + scrollY, width: rect.right - rect.left, height: rect.bottom - rect.top } };
    texts.push({ text: said, ...at, ...(whole ? { whole: true as const } : {}) });
  };
  const labelOf = (el: Element): string => {
    if (el instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(el.type)) return el.value;
    return el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('placeholder') || '';
  };
  const isInline = (el: Element): boolean => /^inline|^contents$/.test(getComputedStyle(el).display);
  const visit = (el: Element, clip: Rect, isInSentence: boolean): void => {
    if (capped || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME'].includes(el.tagName)) return;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.opacity === '0') return;
    const rect = el.getBoundingClientRect();
    const isShown = style.visibility === 'visible';
    // text for a screen reader alone stands in a box of one px
    if (style.position === 'absolute' && rect.width <= 1 && rect.height <= 1 && style.overflow !== 'visible') return;
    const label = oneLine(labelOf(el));
    if (isShown) add(label, rect, clip);
    const cuts = style.overflowX !== 'visible' || style.overflowY !== 'visible';
    const inside = cuts && el !== document.documentElement && el !== document.body
      ? { left: Math.max(clip.left, rect.left), top: Math.max(clip.top, rect.top), right: Math.min(clip.right, rect.right), bottom: Math.min(clip.bottom, rect.bottom) }
      : clip;
    const nodes = [...(el.shadowRoot ?? el).childNodes];
    const isSentence = !isInSentence && isShown && nodes.length > 1 && nodes.some((n) => n instanceof Text && oneLine(n.data) !== '') && [...el.querySelectorAll('*')].every(isInline);
    if (isSentence && el.childElementCount > 0) add(oneLine((el as HTMLElement).innerText), rect, clip, true);
    for (const node of nodes) {
      if (node instanceof Element) visit(node, inside, isInSentence || isSentence);
      else if (isShown && node instanceof Text && oneLine(node.data) !== '') {
        const range = document.createRange();
        range.selectNodeContents(node);
        add(oneLine(node.data), range.getBoundingClientRect(), inside);
      }
    }
  };
  if (document.body) visit(document.body, all, false);
  const seen = window.visualViewport;
  const screen = seen ? { x: seen.pageLeft, y: seen.pageTop, width: seen.width, height: seen.height } : { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight };
  return { capped, screen, texts };
}

/** The visible texts of the page and the part of it that the window shows; undefined for a page that did not load, stalled or gave no such list. */
export async function readPlaces(st: PagePassState): Promise<PlacesRead | undefined> {
  if (!(st.navigated && st.landing === null && !st.stalled)) return undefined;
  try {
    const read = readSchema.safeParse(await bounded(st.page.evaluate(readInPage, [MAX_TEXTS, MAX_CHARS] as const), st.readMs));
    return read.success ? read.data : undefined;
  } catch {
    // a page that is stuck is found by the next read that the pass needs
    return undefined;
  }
}

const isSamePlace = (a: PlaceBox, b: PlaceBox): boolean => (['x', 'y', 'width', 'height'] as const).every((side) => Math.abs(a[side] - b[side]) <= SAME_PLACE_PX);

/** The texts of the second read, with a box only where the first read has it too, and those that only the first had, with none. */
export function steadyTexts(first: PlacesRead, last: PlacesRead): PlacedText[] {
  const before = new Map<string, PlacedText[]>();
  for (const t of first.texts) before.set(t.text, [...(before.get(t.text) ?? []), t]);
  const after = new Set(last.texts.map((t) => t.text));
  const steady = last.texts.map((t) => {
    const at = t.box;
    if (at !== undefined && before.get(t.text)?.some((b) => b.box !== undefined && isSamePlace(b.box, at)) === true) return t;
    const { box: _moved, ...unplaced } = t;
    return unplaced;
  });
  const gone = first.texts.filter((t) => !after.has(t.text)).map(({ box: _gone, ...unplaced }) => unplaced);
  return [...steady, ...gone];
}

/** Writes the places of a pass beside its page text. `screenshot` is the picture of the first screen, `pictures` those taken later. */
export async function savePlaces(
  st: PagePassState,
  reads: { first: PlacesRead | undefined; last: PlacesRead | undefined },
  files: { snapshot: string | undefined; screenshot: string | undefined; pictures: readonly PlacedPicture[] },
): Promise<void> {
  const { first, last } = reads;
  if (first === undefined || last === undefined || files.snapshot === undefined) return;
  // masked as the page text is, so that a text the reviewer read there is found here
  const texts = steadyTexts(first, last).map((t) => ({ ...t, text: savedPageText(t.text, Number.POSITIVE_INFINITY, st.input.scrub) }));
  const places: PagePlaces = {
    ...(first.capped || last.capped ? { capped: true as const } : {}),
    pictures: [...(files.screenshot === undefined ? [] : [{ path: files.screenshot, ...first.screen }]), ...files.pictures],
    texts,
  };
  try {
    await mkdir(join(st.input.runDir, 'snapshots'), { recursive: true });
    await writeFile(join(st.input.runDir, placesFileOf(files.snapshot)), JSON.stringify(places));
  } catch {
    // the page text of the same folder says when a file cannot be written
  }
}
