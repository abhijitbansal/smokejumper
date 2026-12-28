/**
 * The pictures of a finding of the AI review (0.6.0, R1): the ones it names in its evidence, else in its detail, or the first
 * screen of its page. A name is only ever looked up among the pictures that the page passes of this report list, so no words
 * of a model become an address. A box is drawn only at a place the tool measured (`place`, D545); without one nothing is marked,
 * and the caption says so.
 */
import type { PageResult, Report, ReviewFinding, StoredReviewFinding, StoredReviewPlace } from '@smokejumper/core';
import { escapeHtml as e, relativeHref } from '../escape';
import { COPY } from './copy';
import { isRunPath } from './parts';

/** At most this many pictures of one finding. */
const LISTED = 3;
/** The most characters of a text that is searched for names: an answer holds 1,000 at most, an edited report any number. */
const SEARCHED = 2000;
const PICTURE_NAME = /[\w@.%-]+\.(?:png|jpe?g|webp)/g;

interface PagePicture {
  path: string;
  route: string;
  viewport: number;
  /** what of the page it shows */
  shows: string;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

function picturesOfPass(p: PageResult): PagePicture[] {
  const listed: Array<[string | undefined, string]> = [
    [p.screenshot, COPY.reviewPicture.screen],
    [p.screenshotFull, COPY.reviewPicture.whole],
    ...(p.screenshotParts ?? []).map((path, i): [string, string] => [path, COPY.reviewPicture.part(i + 1)]),
  ];
  return listed.flatMap(([path, shows]) => (isRunPath(path) ? [{ path, route: p.route, viewport: p.viewport, shows }] : []));
}

/** The pictures of the page passes by file name; the first of two with one name stands. */
export function pagePicturesByName(report: Report): ReadonlyMap<string, PagePicture> {
  const byName = new Map<string, PagePicture>();
  for (const picture of report.pages.flatMap(picturesOfPass)) if (!byName.has(nameOf(picture.path))) byName.set(nameOf(picture.path), picture);
  return byName;
}

function namedIn(text: string, byName: ReadonlyMap<string, PagePicture>): PagePicture[] {
  const names = text.slice(0, SEARCHED).match(PICTURE_NAME) ?? [];
  return [...new Set(names.flatMap((name) => byName.get(name) ?? []))].slice(0, LISTED);
}

/** The pictures the finding names, in the order it names them. */
export function namedPictures(f: ReviewFinding, byName: ReadonlyMap<string, PagePicture>): PagePicture[] {
  const inEvidence = namedIn(f.evidence, byName);
  return inEvidence.length > 0 ? inEvidence : namedIn(f.detail, byName);
}

/** The first screen of the page the finding is about: at its width, else at the narrowest. */
function firstScreen(f: ReviewFinding, pages: readonly PageResult[]): PagePicture | undefined {
  const [pass] = pages
    .filter((p) => p.kind === 'page' && p.route === f.route && isRunPath(p.screenshot))
    .filter((p) => (f.url === undefined || p.url === f.url) && (f.viewport === undefined || p.viewport === f.viewport))
    .sort((a, b) => a.viewport - b.viewport);
  return pass === undefined ? undefined : picturesOfPass(pass)[0];
}

function figure(picture: PagePicture, note: string): string {
  const href = relativeHref(picture.path);
  const at = `${picture.route} at ${picture.viewport} px`;
  return `<figure><a href="${href}"><img loading="lazy" alt="${e(`Screenshot of ${at}`)}" src="${href}"></a><figcaption>${e(`${at}, ${picture.shows}. ${note}`)}</figcaption></figure>`;
}

/** The room round a box, in px of the picture, and the least width of what is shown. */
const ROOM = 100;
const LEAST_WIDTH = 480;
/** The shape of what is shown, as its height for a width of 1. */
const FLATTEST = 0.6;
const TALLEST = 2;

const clamp = (n: number, least: number, most: number): number => Math.min(Math.max(n, least), Math.max(least, most));
const percent = (part: number, of: number): string => `${Math.round((part / of) * 10_000) / 100}%`;

/** A place as a report may hold it, edited by hand too: inside its picture and of a size that can be drawn. */
function isDrawable({ box, size }: StoredReviewPlace): boolean {
  return size.width > 0 && size.height > 0 && box.width > 0 && box.height > 0 && box.x > -2 && box.y > -2 && box.x + box.width < size.width + 2 && box.y + box.height < size.height + 2;
}

/**
 * The part of the picture round the box, with the box on it. The picture is the file of the run, moved and scaled by the style
 * alone, so the copy to send needs no file more; the link opens it whole. The height is given too: the copy loads a picture once it is
 * on screen, and one of no height yet would stand outside the part that is shown.
 */
function markedFigure(picture: PagePicture, { box, size }: StoredReviewPlace, at: string, caption?: string): string {
  const width = Math.min(size.width, Math.max(box.width + 2 * ROOM, LEAST_WIDTH));
  const height = Math.min(size.height, clamp(box.height + 2 * ROOM, width * FLATTEST, width * TALLEST));
  const left = clamp(box.x + box.width / 2 - width / 2, 0, size.width - width);
  const top = clamp(box.y + box.height / 2 - height / 2, 0, size.height - height);
  const href = relativeHref(picture.path);
  const where = `${picture.route} at ${picture.viewport} px`;
  const image = `<img loading="lazy" alt="${e(`Screenshot of ${where}, with a box round: ${at}`)}" src="${href}" style="width:${percent(size.width, width)};height:${percent(size.height, height)};left:${percent(-left, width)};top:${percent(-top, height)}">`;
  const mark = `<i style="left:${percent(box.x - left, width)};top:${percent(box.y - top, height)};width:${percent(box.width, width)};height:${percent(box.height, height)}"></i>`;
  return `<figure><a class="marked" href="${href}" style="aspect-ratio:${Math.round(width)}/${Math.round(height)}">${image}${mark}</a><figcaption>${e(caption ?? `${where}, ${picture.shows}. ${COPY.reviewPicture.marked(at)}`)}</figcaption></figure>`;
}

/** The picture a place is in, when the page passes list it and the place can be drawn. */
function markedPicture(f: StoredReviewFinding, byName: ReadonlyMap<string, PagePicture>): PagePicture | undefined {
  if (f.place === undefined || f.at === undefined || !isDrawable(f.place)) return undefined;
  const picture = byName.get(nameOf(f.place.picture));
  return picture?.path === f.place.picture ? picture : undefined;
}

/** The pictures that are shown for a finding without a click: the one with its place first, then those it names. */
export function shownPictures(f: StoredReviewFinding, byName: ReadonlyMap<string, PagePicture>): PagePicture[] {
  const marked = markedPicture(f, byName);
  return [...(marked === undefined ? [] : [marked]), ...namedPictures(f, byName).filter((picture) => picture !== marked)].slice(0, LISTED);
}

/** The one picture of a finding for a list: the part round its box, when the place was measured. A whole page with no mark is too small to read there, so it stays on Review. */
export function leadReviewPicture(f: StoredReviewFinding, byName: ReadonlyMap<string, PagePicture>): string {
  const marked = markedPicture(f, byName);
  if (marked === undefined || f.place === undefined || f.at === undefined) return '';
  return `<div class="pic">${markedFigure(marked, f.place, f.at, COPY.picture.screen(marked.viewport))}</div>`;
}

/** The pictures of one finding as markup; empty when its page has none. */
export function reviewPictures(f: StoredReviewFinding, report: Report, byName: ReadonlyMap<string, PagePicture>): string {
  const marked = markedPicture(f, byName);
  const shown = shownPictures(f, byName);
  if (shown.length > 0) {
    const draw = (picture: PagePicture): string =>
      picture === marked && f.place !== undefined && f.at !== undefined ? markedFigure(picture, f.place, f.at) : figure(picture, marked === undefined ? COPY.reviewPicture.notMarked : COPY.reviewPicture.alsoNamed);
    return `<div class="shot shots">${shown.map(draw).join('')}</div>`;
  }
  const first = firstScreen(f, report.pages);
  if (first === undefined) return '';
  return `<details class="shot"><summary>${e(COPY.reviewPicture.showFirst)}</summary>${figure(first, COPY.reviewPicture.notNamed)}</details>`;
}
