/**
 * Where each visible text of a page stands (D545): `snapshots/<key>.places.json`, beside the page text. A reviewer names a text,
 * and the tool draws a box round it only when this list says where it is. The page is read twice, right after the picture of the
 * first screen and after the last picture: a text that is not at the same place in both has no box, because it may stand
 * elsewhere in a picture. A failed read gives no file and no warning: then no place is known.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { bounded, ReadTimeout, stall, type PagePassState } from './page-pass-state';
import { savedPageText } from './page-text';

/** What one page may list, in texts, characters, elements and time. A page with more is marked `capped`, and then no text is known to be the only one. */
const MAX_TEXTS = 8000;
const MAX_CHARS = 400_000;
const MAX_ELEMENTS = 60_000;
const MAX_MS = 2000;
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

/** `unread`: the page shows a frame or a drawing, whose words are not in the list. */
export const pagePlacesSchema = z.object({ capped: z.literal(true).optional(), unread: z.literal(true).optional(), pictures: z.array(placedPicture), texts: z.array(placedText) });
export type PagePlaces = z.infer<typeof pagePlacesSchema>;

/** `run`: the pieces of one line of text and the whole of it share a number, so that a secret split over pieces is found in the whole. */
const readText = placedText.extend({ text: z.string().min(1).max(MAX_CHARS), run: z.number().optional() });
/** The limits are asked again here: the page can replace the functions that its half counts with. */
const readSchema = z.object({ capped: z.boolean(), unread: z.boolean(), screen: box, texts: z.array(readText).max(2 * MAX_TEXTS) });
type RawRead = z.infer<typeof readSchema>;
export type PlacesRead = Omit<RawRead, 'texts'> & { texts: PlacedText[] };

/** The file of the places that belongs to the page text `snapshots/<key>.yml`. */
export const placesFileOf = (snapshot: string): string => snapshot.replace(/\.yml$/, '.places.json');

/** Runs in the page, sent as source: it refers to nothing but the page's globals. */
function readInPage({ maxTexts, maxChars, maxElements, maxMs, hide }: { maxTexts: number; maxChars: number; maxElements: number; maxMs: number; hide: readonly string[] }): unknown {
  type Rect = { left: number; top: number; right: number; bottom: number };
  type Text = { text: string; box?: { x: number; y: number; width: number; height: number }; whole?: true; run?: number };
  type Line = { raw: string; rects: Rect[]; pieces: number; isPlaced: boolean };
  const texts: Text[] = [];
  const until = performance.now() + maxMs;
  let chars = 0;
  let elements = 0;
  let capped = false;
  let unread = false;
  let runs = 0;
  const fresh = (): Line => ({ raw: '', rects: [], pieces: 0, isPlaced: true });
  let line = fresh();
  const all: Rect = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
  const oneLine = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();
  // the prototype's own: a page may give one element a measure that never returns
  const rectOf = (el: Element): Rect => Element.prototype.getBoundingClientRect.call(el);
  const isSeen = (r: Rect): boolean => r.right + scrollX > 0 && r.bottom + scrollY > 0 && r.right - r.left > 1 && r.bottom - r.top > 1;
  const put = (text: Text): void => {
    if (texts.length >= maxTexts || chars + text.text.length > maxChars) return void (capped = true);
    chars += text.text.length;
    texts.push(text);
  };
  const boxOf = (r: Rect) => ({ x: r.left + scrollX, y: r.top + scrollY, width: r.right - r.left, height: r.bottom - r.top });
  const paints = (el: Element): boolean => {
    const { backgroundColor, backgroundImage } = getComputedStyle(el);
    // `rgb(0, 0, 0)` is black: only the fourth number, or the one after a slash, says how much shows through
    const isClear = /^(?:transparent|rgba\([^)]*,\s*0\)|.*\/\s*0\))$/.test(backgroundColor);
    return /^(IMG|VIDEO|CANVAS|IFRAME|OBJECT|EMBED)$/i.test(el.tagName) || backgroundImage !== 'none' || !isClear;
  };
  // something that is not part of the element, and is not see-through, lies over the middle of it; known for what the window shows
  const isCovered = (el: Element, r: Rect, isText: boolean): boolean => {
    const [x, y] = [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
    const root = el.getRootNode() as Document | ShadowRoot;
    // from the top down to the element itself; what is inside it covers its text, and is a part of it for its name
    for (const over of root.elementsFromPoint(x, y)) {
      if (over.contains(el)) return false;
      if ((isText || !el.contains(over)) && paints(over)) return true;
    }
    return false;
  };
  const isPlaced = (el: Element, r: Rect, clip: Rect, isHidden: boolean, isText = false): boolean =>
    !isHidden && r.left >= clip.left - 1 && r.top >= clip.top - 1 && r.right <= clip.right + 1 && r.bottom <= clip.bottom + 1 && !isCovered(el, r, isText);
  /** Ends a line of text. One of several pieces is listed as a whole too. */
  const endLine = (): void => {
    const { raw, rects, pieces, isPlaced: hasPlace } = line;
    line = fresh();
    const said = oneLine(raw);
    if (pieces > 1 && said !== '') {
      const r = { left: Math.min(...rects.map((q) => q.left)), top: Math.min(...rects.map((q) => q.top)), right: Math.max(...rects.map((q) => q.right)), bottom: Math.max(...rects.map((q) => q.bottom)) };
      put({ text: said, whole: true, run: runs, ...(hasPlace ? { box: boxOf(r) } : {}) });
    }
    runs += 1;
  };
  const labelsOf = (el: Element): string[] => {
    const named = [el.getAttribute('aria-label') || el.getAttribute('alt') || ''];
    if (el instanceof HTMLSelectElement) return [...named, el.multiple || el.size > 1 ? '' : (el.selectedOptions[0]?.label ?? '')];
    if (el instanceof HTMLTextAreaElement) return [...named, el.value || el.placeholder];
    if (!(el instanceof HTMLInputElement) || ['hidden', 'checkbox', 'radio', 'range', 'color', 'file', 'image'].includes(el.type)) return named;
    return [...named, el.type === 'password' && el.value !== '' ? '' : el.value || el.placeholder];
  };
  const visit = (el: Element, clip: Rect, isHiddenAbove: boolean): void => {
    elements += 1;
    if (elements > maxElements || performance.now() > until) capped = true;
    if (capped || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(el.tagName)) return;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.opacity === '0') return;
    const isInline = /^inline|^contents$/.test(style.display);
    if (!isInline) endLine();
    if (el.tagName === 'BR') line.raw += ' ';
    const r = rectOf(el);
    const isShown = style.visibility === 'visible';
    // text for a screen reader alone stands in a box of one px
    if (style.position === 'absolute' && r.right - r.left <= 1 && r.bottom - r.top <= 1 && style.overflow !== 'visible') return;
    if (/^(IFRAME|CANVAS|OBJECT|EMBED)$/i.test(el.tagName)) {
      if (isShown && isSeen(r)) unread = true;
      return;
    }
    const isHidden = isHiddenAbove || hide.some((selector) => { try { return el.matches(selector); } catch { return false; } });
    if (isShown && isSeen(r)) {
      for (const label of new Set(labelsOf(el).map(oneLine))) if (label !== '') put({ text: label, ...(isPlaced(el, r, clip, isHidden) ? { box: boxOf(r) } : {}) });
    }
    if (el instanceof HTMLTextAreaElement) return;
    const cuts = (style.overflowX !== 'visible' || style.overflowY !== 'visible') && el !== document.documentElement && el !== document.body;
    const inside = cuts ? { left: Math.max(clip.left, r.left), top: Math.max(clip.top, r.top), right: Math.min(clip.right, r.right), bottom: Math.min(clip.bottom, r.bottom) } : clip;
    const slotted = el instanceof HTMLSlotElement ? el.assignedNodes() : [];
    const childNodes: ArrayLike<Node> = slotted.length > 0 ? slotted : (el.shadowRoot ?? el).childNodes;
    for (let i = 0; i < childNodes.length && !capped; i += 1) {
      const node = childNodes[i] as Node;
      if (node.nodeType === Node.ELEMENT_NODE) visit(node as Element, inside, isHidden);
      else if (isShown && node.nodeType === Node.TEXT_NODE) piece(node.parentElement ?? el, node as globalThis.Text, inside, isHidden);
    }
    if (!isInline) endLine();
  };
  const piece = (el: Element, node: globalThis.Text, clip: Rect, isHidden: boolean): void => {
    const said = oneLine(node.data);
    const range = document.createRange();
    range.selectNodeContents(node);
    const r = range.getBoundingClientRect();
    if (said === '') return void (line.raw += node.data);
    if (!isSeen(r)) return;
    const hasPlace = isPlaced(el, r, clip, isHidden, true);
    line = { raw: line.raw + node.data, rects: [...line.rects, r], pieces: line.pieces + 1, isPlaced: line.isPlaced && hasPlace };
    put({ text: said, run: runs, ...(hasPlace ? { box: boxOf(r) } : {}) });
  };
  if (document.body) visit(document.body, all, false);
  endLine();
  const seen = window.visualViewport;
  const screen = seen ? { x: seen.pageLeft, y: seen.pageTop, width: seen.width, height: seen.height } : { x: scrollX, y: scrollY, width: innerWidth, height: innerHeight };
  return { capped, unread, screen, texts };
}

/**
 * The texts masked as the page text is. A secret that the page splits over pieces has no shape in one of them, so a piece of a
 * line that the mask changes is kept only when the masked line still holds it.
 */
export function maskedTexts(texts: RawRead['texts'], scrub?: (text: string) => string): PlacedText[] {
  const mask = (text: string): string => savedPageText(text, Number.POSITIVE_INFINITY, scrub);
  const lines = new Map(texts.filter((t) => t.whole === true).map((t) => [t.run, { said: t.text, masked: mask(t.text) }]));
  return texts.map(({ run, ...t }) => {
    const line = t.whole === true || run === undefined ? undefined : lines.get(run);
    const masked = mask(t.text);
    return { ...t, text: line !== undefined && line.masked !== line.said && !line.masked.includes(masked) ? 'REDACTED' : masked };
  });
}

/** The visible texts of the page and the part of it that the window shows; undefined for a page that did not load, stalled or gave no such list. */
export async function readPlaces(st: PagePassState): Promise<PlacesRead | undefined> {
  if (!(st.navigated && st.landing === null && !st.stalled)) return undefined;
  try {
    const limits = { maxTexts: MAX_TEXTS, maxChars: MAX_CHARS, maxElements: MAX_ELEMENTS, maxMs: MAX_MS, hide: st.input.hide ?? [] };
    const read = readSchema.safeParse(await bounded(st.page.evaluate(readInPage, limits), st.readMs));
    return read.success ? { ...read.data, texts: maskedTexts(read.data.texts, st.input.scrub) } : undefined;
  } catch (e) {
    // the page would leave every later read without an answer too
    if (e instanceof ReadTimeout) await stall(st, 'the places of its texts');
    return undefined;
  }
}

const isSamePlace = (a: PlaceBox, b: PlaceBox): boolean => (['x', 'y', 'width', 'height'] as const).every((side) => Math.abs(a[side] - b[side]) <= SAME_PLACE_PX);

/**
 * The texts of the second read, with a box only where the first read has it too. A text that the first read has more often is
 * listed that often, with no box: it may be in a picture that was taken before it went.
 */
export function steadyTexts(first: PlacesRead, last: PlacesRead): PlacedText[] {
  const before = new Map<string, PlacedText[]>();
  for (const t of first.texts) {
    const same = before.get(t.text);
    if (same === undefined) before.set(t.text, [t]);
    else same.push(t);
  }
  const left = new Map([...before].map(([text, all]) => [text, all.length]));
  const steady = last.texts.map((t) => {
    left.set(t.text, (left.get(t.text) ?? 0) - 1);
    const at = t.box;
    if (at !== undefined && before.get(t.text)?.some((b) => b.box !== undefined && isSamePlace(b.box, at)) === true) return t;
    const { box: _moved, ...unplaced } = t;
    return unplaced;
  });
  const gone = [...left].flatMap(([text, n]) => Array.from({ length: Math.max(0, n) }, () => ({ text })));
  return [...steady, ...gone];
}

/** The first read, without the boxes that a read between it and the last one does not have at the same place. */
export function steadyRead(first: PlacesRead | undefined, between: PlacesRead | undefined): PlacesRead | undefined {
  if (first === undefined || between === undefined) return first;
  return { ...first, capped: first.capped || between.capped, unread: first.unread || between.unread, texts: steadyTexts(first, between) };
}

/** Writes the places of a pass beside its page text. `screenshot` is the picture of the first screen, `pictures` those taken later. */
export async function savePlaces(
  st: PagePassState,
  reads: { first: PlacesRead | undefined; last: PlacesRead | undefined },
  files: { snapshot: string | undefined; screenshot: string | undefined; pictures: readonly PlacedPicture[] },
): Promise<void> {
  const { first, last } = reads;
  if (first === undefined || last === undefined || files.snapshot === undefined) return;
  const places: PagePlaces = {
    ...(first.capped || last.capped ? { capped: true as const } : {}),
    ...(first.unread || last.unread ? { unread: true as const } : {}),
    pictures: [...(files.screenshot === undefined ? [] : [{ path: files.screenshot, ...first.screen }]), ...files.pictures],
    // a part of the list would be of no use: no text of it is known to be the only one
    texts: first.capped || last.capped ? [] : steadyTexts(first, last),
  };
  try {
    await mkdir(join(st.input.runDir, 'snapshots'), { recursive: true });
    await writeFile(join(st.input.runDir, placesFileOf(files.snapshot)), JSON.stringify(places));
  } catch (e) {
    st.warnings.push(`the places of the texts were not saved, so no box is drawn on this page: ${(e as Error).message.split('\n')[0]}`);
  }
}
