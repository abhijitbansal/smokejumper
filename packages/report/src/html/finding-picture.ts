/**
 * The picture of a finding in its card (D410): its own picture with the marks, or else the screenshot of the page, each with
 * a caption that says only what is on it. A stored report is input: a path outside the run is neither shown nor linked, a
 * width that is no number is left out and every value is escaped.
 */
import type { Finding } from '@smokejumper/core';
import { escapeHtml as e, relativeHref } from '../escape';
import { COPY } from './copy';
import { isRunPath } from './parts';

/** At most this many pictures of one finding. */
const LISTED_PICTURES = 8;

interface Shown {
  path: string;
  width: number | undefined;
  box: boolean;
  edge: number | undefined;
}

const isWidth = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** The finding's own pictures, those with marks on them; none in a report written before 0.4.0. */
function markedOf(f: Finding): Shown[] {
  const listed = Array.isArray(f.evidence.pictures) ? f.evidence.pictures.slice(0, LISTED_PICTURES) : [];
  return listed.flatMap((p) =>
    isRunPath(p?.path) && isWidth(p.viewport) ? [{ path: p.path, width: p.viewport, box: p.box === true, edge: isWidth(p.edge) ? p.edge : undefined }] : [],
  );
}

function captionOf(shown: Shown): string {
  const words = COPY.picture;
  if (shown.edge !== undefined) return shown.box ? `${words.box} ${words.edge(shown.edge)}` : words.edge(shown.edge);
  return shown.box && shown.width !== undefined ? `${words.box} ${words.screen(shown.width)}` : words.plain(shown.width);
}

function altOf(route: string, shown: Shown): string {
  const at = shown.width === undefined ? route : `${route} at ${shown.width} px`;
  const marks = [shown.box ? COPY.picture.altBox : '', shown.edge === undefined ? '' : COPY.picture.altEdge].filter((mark) => mark !== '');
  return marks.length === 0 ? `Screenshot of ${at}` : `${at}: ${marks.join(' and ')}`;
}

/** The picture opens at its full size on a click. `sized` marks its width, which the script orders several pictures by. */
function figure(route: string, shown: Shown, sized: boolean): string {
  const href = relativeHref(shown.path);
  const mark = sized && shown.width !== undefined ? ` data-w="${e(String(shown.width))}"` : '';
  return `<figure${mark}><a href="${href}"><img loading="lazy" alt="${e(altOf(route, shown))}" src="${href}"></a><figcaption>${e(captionOf(shown))}</figcaption></figure>`;
}

const folded = (route: string, shown: Shown, label: string, sized: boolean): string =>
  `<details class="shot"><summary>${e(label)}</summary>${figure(route, shown, sized)}</details>`;

/** The one picture of a finding for a list: its own, with the marks. A screenshot of its page alone shows nothing about it, so it stays on Findings. */
export function leadPicture(f: Finding): string {
  const [first] = markedOf(f);
  return first === undefined ? '' : `<div class="pic">${figure(f.route, first, false)}</div>`;
}

/**
 * The pictures of one finding: the narrowest width first, the others one click away. `shots` are the screenshots of the page at
 * each size of the finding, narrowest first, shown when the finding has no picture of its own: the size filter puts the picture of
 * its size first, as it does for pictures with marks. A layout finding is understood by looking at it, so its first picture is
 * there without a click.
 */
export function picturesOf(f: Finding, shots: ReadonlyArray<{ path: string | undefined; width: number | undefined }>): string {
  const marked = markedOf(f);
  const plain: Shown[] = shots.flatMap((shot) => (isRunPath(shot.path) ? [{ path: shot.path, width: shot.width, box: false, edge: undefined }] : []));
  const [first, ...others] = marked.length > 0 ? marked : plain;
  if (first === undefined) return '';
  const sized = others.length > 0;
  const lead = f.source === 'overflow' ? `<div class="shot">${figure(f.route, first, sized)}</div>` : folded(f.route, first, COPY.picture.show, sized);
  return lead + others.map((shown) => folded(f.route, shown, COPY.picture.showAt(shown.width as number), sized)).join('');
}
