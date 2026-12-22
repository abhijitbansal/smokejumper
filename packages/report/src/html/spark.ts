/**
 * A small inline line chart of a few values, as one `<svg>` with a text equivalent (`role="img"`, an `aria-label` and a `<title>`
 * with the same words). A value that is null (a run that has no value) is a gap in the line, never a zero; a point that has no
 * neighbour is drawn as a mark of its own, so it does not vanish. The last point can be marked as the current one with a diamond.
 * The colours are the page's own (`var(--ink)`, `var(--ground)`) from the style, which holds no other colour.
 */
import { escapeHtml as e } from '../escape';

const PAD = 5;
const MARK_R = 2;
const CURRENT_R = 4;
const COORD_DECIMALS = 1;
/** at most this many points are drawn: a hand-edited report cannot make the figure large */
const POINTS_MAX = 60;

export interface SparkOptions {
  width: number;
  height: number;
  /** the text equivalent: what a reader who cannot see the line is told */
  label: string;
  /** the index of the point that is this run, drawn as a diamond; none for no such point */
  current?: number;
}

const isValue = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const num = (n: number): string => String(Number(n.toFixed(COORD_DECIMALS)));

/** The figure, or `''` when no value is a number (there is nothing to draw). */
export function sparkline(values: ReadonlyArray<number | null>, opts: SparkOptions): string {
  const shown = values.slice(-POINTS_MAX);
  const offset = values.length - shown.length;
  const known = shown.filter(isValue);
  if (known.length === 0) return '';
  const low = Math.min(...known);
  const span = Math.max(...known) - low;
  const x = (i: number): number => (shown.length === 1 ? opts.width / 2 : PAD + (i * (opts.width - 2 * PAD)) / (shown.length - 1));
  const y = (v: number): number => (span === 0 ? opts.height / 2 : opts.height - PAD - ((v - low) / span) * (opts.height - 2 * PAD));
  let path = '';
  let pen = false;
  let marks = '';
  shown.forEach((v, i) => {
    if (!isValue(v)) {
      pen = false;
      return;
    }
    path += `${pen ? 'L' : 'M'}${num(x(i))} ${num(y(v))}`;
    pen = true;
    const cx = num(x(i));
    const cy = num(y(v));
    if (i + offset === opts.current) {
      marks += `<path class="cur" d="M${cx} ${num(y(v) - CURRENT_R)}L${num(x(i) + CURRENT_R)} ${cy}L${cx} ${num(y(v) + CURRENT_R)}L${num(x(i) - CURRENT_R)} ${cy}Z"/>`;
    } else {
      marks += `<circle cx="${cx}" cy="${cy}" r="${MARK_R}"/>`;
    }
  });
  const label = e(opts.label);
  return `<svg class="spark" role="img" aria-label="${label}" viewBox="0 0 ${opts.width} ${opts.height}" width="${opts.width}" height="${opts.height}"><title>${label}</title><path class="ln" d="${path}"/>${marks}</svg>`;
}
