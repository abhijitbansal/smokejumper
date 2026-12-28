/**
 * Where a finding of the AI review is (D545). The answer names a text of the page and never a position; the run measured where
 * each visible text stands (`snapshots/<key>.places.json`). A box is given only when one text of the page fits, it stood still
 * while the page was pictured, and a picture shows it whole. In every other case there is no box, and `whyNot` says why.
 */
import { measuredPasses, pagePlacesSchema, placesFileOf, type PagePlaces, type PlaceBox, type PlacedPicture, type PlacedText, type Report, type ReviewFinding, type StoredReviewPlace } from '@smokejumper/core';
import { namedPictures, pagePicturesByName } from '@smokejumper/report';
import { plainLine } from '../text';
import { readRunFile } from './run-files';

export type Placed = { place: StoredReviewPlace } | { whyNot: string };

/** A shorter text is only found when it is the whole text of something: `x` stands inside most words. */
const MIN_PART = 3;
/** How far, in px, a box may reach over the edge of a picture that shows it whole. */
const EDGE_PX = 1;

const plain = (text: string): string => text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();

const holds = (outer: PlaceBox, inner: PlaceBox): boolean =>
  inner.x >= outer.x - EDGE_PX && inner.y >= outer.y - EDGE_PX && inner.x + inner.width <= outer.x + outer.width + EDGE_PX && inner.y + inner.height <= outer.y + outer.height + EDGE_PX;

/** The smallest of boxes that all lie inside each other: a button and the words in it are one thing. Undefined when two stand apart. */
function innermost(found: readonly PlacedText[]): PlaceBox | undefined {
  const boxes = found.flatMap((t) => t.box ?? []).sort((a, b) => a.width * a.height - b.width * b.height);
  if (boxes.length !== found.length) return undefined;
  return boxes.every((box, i) => i === 0 || holds(box, boxes[i - 1] as PlaceBox)) ? boxes[0] : undefined;
}

/** Whether `text` holds `wanted` as words of its own: `Pro` is not in `Products`, and `$12` not in `$12.99`. */
function holdsWords(text: string, wanted: string): boolean {
  const isLetter = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c);
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    const end = at + wanted.length;
    const isNumberCut = (/\d$/.test(wanted) && /^[.,]\d/.test(text.slice(end, end + 2))) || (/^\d/.test(wanted) && /\d[.,]$/.test(text.slice(0, at)));
    if (!isNumberCut && !(isLetter(text[at - 1]) && isLetter(wanted[0])) && !(isLetter(text[end]) && isLetter(wanted.at(-1)))) return true;
  }
  return false;
}

/** The one place of `at` on a page: the text itself first, then the piece of text it is part of, then the sentence. */
export function boxOf(at: string, places: PagePlaces): PlaceBox | string {
  if (places.capped === true) return 'the page holds too much text to look through';
  const wanted = plain(at);
  const texts = places.texts.map((t) => ({ ...t, text: plain(t.text) }));
  const part = wanted.length < MIN_PART ? [] : texts.filter((t) => t.text !== wanted && holdsWords(t.text, wanted));
  const isWhole = texts.some((t) => t.text === wanted);
  if (!isWhole && places.unread === true) return 'no text of the page is this one alone, and the page shows a frame or a drawing whose words are not read';
  for (const found of [texts.filter((t) => t.text === wanted), part.filter((t) => t.whole !== true), part]) {
    if (found.length === 0) continue;
    const box = innermost(found);
    if (box !== undefined) return box;
    if (found.length > 1) return `the page has it in ${found.length} places`;
    return 'it moved while the page was pictured, or a box cuts it off';
  }
  return 'the page has no such text';
}

/** The picture that shows the box whole: one the finding names, else the first screen, a slice, the whole page, as the run lists them. */
function pictureOf(box: PlaceBox, pictures: readonly PlacedPicture[], named: ReadonlySet<string>): PlacedPicture | undefined {
  const showing = pictures.filter((picture) => holds(picture, box));
  return showing.find((picture) => named.has(picture.path)) ?? showing[0];
}

const round = (n: number): number => Math.round(n * 10) / 10;

function placeIn(picture: PlacedPicture, box: PlaceBox): StoredReviewPlace {
  return {
    picture: picture.path,
    box: { x: round(box.x - picture.x), y: round(box.y - picture.y), width: round(box.width), height: round(box.height) },
    size: { width: round(picture.width), height: round(picture.height) },
  };
}

/** The page passes a finding is about: those of a picture it names, else those of its route, address and width, the narrowest first. */
function passesOf(f: ReviewFinding, report: Report, named: ReadonlySet<string>): Report['pages'] {
  const own = measuredPasses(report.pages).filter((p) => p.kind === 'page' && p.route === f.route && (f.url === undefined || p.url === f.url) && (f.viewport === undefined || p.viewport === f.viewport));
  const pictured = own.filter((p) => [p.screenshot, p.screenshotFull, ...(p.screenshotParts ?? [])].some((path) => path !== undefined && named.has(path)));
  return [...(pictured.length > 0 ? pictured : own)].sort((a, b) => a.viewport - b.viewport);
}

/** Reads the places of the page passes of a run, each file once. */
export function placer(runDir: string, report: Report): (f: ReviewFinding) => Promise<Placed | undefined> {
  const byName = pagePicturesByName(report);
  const read = new Map<string, Promise<PagePlaces | 'none' | 'broken'>>();
  const placesOf = (snapshot: string): Promise<PagePlaces | 'none' | 'broken'> => {
    const file = placesFileOf(snapshot);
    const text = read.get(file) ?? readRunFile(runDir, file).then((json) => pagePlacesSchema.parse(JSON.parse(json))).catch((e: unknown) => ((e as NodeJS.ErrnoException).code === 'ENOENT' ? ('none' as const) : ('broken' as const)));
    read.set(file, text);
    return text;
  };
  return async (f) => {
    if (f.at === undefined) return undefined;
    const named = new Set(namedPictures(f, byName).map((picture) => picture.path));
    const passes = passesOf(f, report, named);
    // one route with several addresses, and no word on which: the text may be right on one and the fault on another
    if (new Set(passes.map((p) => p.url)).size > 1) return { whyNot: 'the route has several addresses, and the finding names none' };
    let whyNot = 'this run folder does not hold where the texts of the page stand';
    for (const pass of passes) {
      const places = pass.snapshot === undefined ? 'none' : await placesOf(pass.snapshot);
      if (places === 'none') continue;
      if (places === 'broken') {
        whyNot = `${placesFileOf(pass.snapshot as string)} cannot be read`;
        continue;
      }
      const box = boxOf(f.at, places);
      const picture = typeof box === 'string' ? undefined : pictureOf(box, places.pictures, named);
      if (typeof box !== 'string' && picture !== undefined) return { place: placeIn(picture, box) };
      whyNot = typeof box === 'string' ? box : 'no picture shows it whole';
    }
    return { whyNot };
  };
}

/** The findings with the place of each that has one. */
export async function withPlaces<F extends ReviewFinding>(findings: readonly F[], placeOf: (f: ReviewFinding) => Promise<Placed | undefined>): Promise<Array<F & { place?: StoredReviewPlace }>> {
  return Promise.all(findings.map(async (f) => {
    // a line of several small findings is at no one place: each of them has its own
    if ('small' in f && Array.isArray(f.small)) return { ...f, small: await withPlaces(f.small as ReviewFinding[], placeOf) };
    const placed = await placeOf(f);
    return placed !== undefined && 'place' in placed ? { ...f, place: placed.place } : f;
  }));
}

/** What the writer can do about a reason for no box. Empty where no answer changes it. */
function cureOf(whyNot: string): string {
  if (/ in \d+ places$/.test(whyNot)) return 'write `at` as a longer text that stands once';
  if (whyNot === 'the page has no such text' || whyNot.startsWith('no text of the page is this one alone')) return 'copy `at` from the page text file';
  if (whyNot.startsWith('it moved')) return 'write `at` as a text beside it that stands still';
  if (whyNot.startsWith('the route has several addresses')) return 'add the `url` of the page';
  return '';
}

/**
 * What `--check` says of the findings whose `at` gives no box: one line with their number and names, for nobody has to act on
 * it, and with `verbose` a line for each with the reason and what would give a box. A finding that is left out is not named.
 */
export async function unplacedLines(
  files: ReadonlyArray<{ file: string; findings: readonly ReviewFinding[] }>,
  placeOf: (f: ReviewFinding) => Promise<Placed | undefined>,
  gone: ReadonlyArray<{ file: string; index: number }> = [],
  verbose = false,
): Promise<string[]> {
  const out = new Set(gone.map(({ file, index }) => `${file}#${index}`));
  const all = files.flatMap(({ file, findings }) => findings.map((finding, index) => ({ ref: `${file}#${index}`, finding }))).filter(({ ref }) => !out.has(ref));
  const none = (await Promise.all(all.map(async ({ ref, finding }) => {
    const placed = await placeOf(finding);
    if (placed === undefined || !('whyNot' in placed)) return [];
    const cure = cureOf(placed.whyNot);
    return [{ ref, line: `no box for ${ref} at ${JSON.stringify(finding.at)}: ${placed.whyNot}${cure === '' ? '' : `. For a box, ${cure}`}` }];
  }))).flat();
  if (none.length === 0) return [];
  const [count, they] = none.length === 1 ? ['1 finding', 'it is'] : [`${none.length} findings`, 'they are'];
  const said = `no box for ${count}: ${none.map(({ ref }) => ref).join(', ')} (a box is optional: ${they} attached all the same${verbose ? '' : '; --verbose says why'})`;
  return [said, ...(verbose ? none.map(({ line }) => line) : [])].map(plainLine);
}
