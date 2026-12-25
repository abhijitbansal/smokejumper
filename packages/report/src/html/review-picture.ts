/**
 * The pictures of a finding of the AI review (0.6.0, R1): the ones it names in its evidence, else in its detail, or the first
 * screen of its page. A name is only ever looked up among the pictures that the page passes of this report list, so no words
 * of a model become an address. The review says which picture, not where on it, so nothing is marked and the caption says so.
 */
import type { PageResult, Report, ReviewFinding } from '@smokejumper/core';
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

/** The pictures of one finding as markup; empty when its page has none. */
export function reviewPictures(f: ReviewFinding, report: Report, byName: ReadonlyMap<string, PagePicture>): string {
  const named = namedPictures(f, byName);
  if (named.length > 0) return `<div class="shot shots">${named.map((picture) => figure(picture, COPY.reviewPicture.notMarked)).join('')}</div>`;
  const first = firstScreen(f, report.pages);
  if (first === undefined) return '';
  return `<details class="shot"><summary>${e(COPY.reviewPicture.showFirst)}</summary>${figure(first, COPY.reviewPicture.notNamed)}</details>`;
}
