/** A rectangle in the page's own coordinates (CSS px from the top left of the document). */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The element and the page it is on, as read from the page. The element's edges are in document coordinates. */
export interface PageMeasure {
  left: number;
  top: number;
  right: number;
  bottom: number;
  docWidth: number;
  docHeight: number;
  screenWidth: number;
}

export interface PictureLayout {
  clip: Rect;
  box?: Rect;
  line?: Rect;
}

/** Page shown above and below the element. */
const AROUND = 120;
const MIN_HEIGHT = 360;
const MAX_HEIGHT = 700;
/** A wider picture is scaled so far down in the report that nothing in it can be read. */
const MAX_WIDTH = 2400;
/** Page shown right of an element that reaches past the screen, and the least shown from the left edge of one far to the right. */
const SIDE = 16;
const FAR_SIDE = 200;
/** How far outside the element the box is drawn, so that it covers none of it. */
const BOX_PAD = 4;
export const LINE_WIDTH = 4;

/** Whether no part of the element is on the page, so that a box round it would show nothing. */
function isOffPage(m: PageMeasure): boolean {
  return m.right <= m.left || m.bottom <= m.top || m.right <= 0 || m.bottom <= 0 || m.left >= m.docWidth || m.top >= m.docHeight;
}

/** From the left edge of the page: the whole screen, and on to the right edge of the element when it reaches further. */
function clipRound(m: PageMeasure): Rect {
  const reach = Math.min(m.right + SIDE, Math.max(MAX_WIDTH, m.left + FAR_SIDE));
  const tall = m.bottom - m.top;
  const height = Math.min(m.docHeight, Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, tall + 2 * AROUND)));
  // a small element stands in the middle; a tall one starts `AROUND` px under the top of the picture
  const above = Math.max(AROUND, (height - tall) / 2);
  const y = Math.max(0, Math.min(m.top - above, m.docHeight - height));
  return { x: 0, y, width: Math.min(m.docWidth, Math.max(m.screenWidth, reach)), height };
}

/** Round the element, cut to the page: a box that reached past it would widen the page while it is drawn. */
function boxRound(m: PageMeasure): Rect {
  const x = Math.max(0, m.left - BOX_PAD);
  const y = Math.max(0, m.top - BOX_PAD);
  return { x, y, width: Math.min(m.docWidth, m.right + BOX_PAD) - x, height: Math.min(m.docHeight, m.bottom + BOX_PAD) - y };
}

/**
 * What a finding's picture shows (D410): the part of the page, the box round the element and the line at `edge`, the right
 * edge of the tested screen. Without `box` (no element can be named) it is the top of the page at its whole width.
 * Null when the element has no part on the page.
 */
export function layoutOf(measure: PageMeasure, marks: { box: boolean; edge?: number }): PictureLayout | null {
  if (marks.box && isOffPage(measure)) return null;
  const clip = marks.box
    ? clipRound(measure)
    : { x: 0, y: 0, width: Math.max(measure.screenWidth, Math.min(measure.docWidth, MAX_WIDTH)), height: Math.min(measure.docHeight, MAX_HEIGHT) };
  const layout: PictureLayout = { clip };
  if (marks.box) layout.box = boxRound(measure);
  if (marks.edge !== undefined) {
    const x = Math.max(0, Math.min(marks.edge - LINE_WIDTH / 2, measure.docWidth - LINE_WIDTH));
    layout.line = { x, y: clip.y, width: LINE_WIDTH, height: clip.height };
  }
  return layout;
}
