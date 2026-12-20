import { pathToFileURL } from 'node:url';
import { styleText } from 'node:util';
import { lineWidth, type UiMode } from './mode';

export type Tone = 'ok' | 'warn' | 'fail' | 'dim' | 'bold' | 'accent';

export interface Glyphs {
  ok: string;
  warn: string;
  fail: string;
  skip: string;
  run: string;
  mark: string;
  barFull: string;
  barEmpty: string;
  spinner: readonly string[];
  box: { tl: string; tr: string; bl: string; br: string; h: string; v: string };
}

export interface Style {
  mode: UiMode;
  glyph: Glyphs;
  /** the columns a line may fill now: read again at every call, so a resized window is followed */
  width(): number;
  tone(tone: Tone, text: string): string;
  link(text: string, absolutePath: string): string;
}

const UNICODE_GLYPHS: Glyphs = {
  ok: '✓',
  warn: '⚠',
  fail: '✗',
  skip: '–',
  run: '▸',
  mark: '▲',
  barFull: '█',
  barEmpty: '░',
  spinner: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
  box: { tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' },
};

const ASCII_GLYPHS: Glyphs = {
  ok: 'ok',
  warn: '!',
  fail: 'x',
  skip: '-',
  run: '>',
  mark: '*',
  barFull: '#',
  barEmpty: '-',
  spinner: ['|', '/', '-', '\\'],
  box: { tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|' },
};

const FORMATS = { ok: 'green', warn: 'yellow', fail: 'red', dim: 'dim', bold: 'bold', accent: 'cyan' } as const;

/** `columns` is asked at every `width()` call (the session passes `io.stderrColumns`); `width()` is `lineWidth(columns())`. */
export function styleFor(mode: UiMode, columns: () => number | undefined = () => undefined): Style {
  return {
    mode,
    glyph: mode.unicode ? UNICODE_GLYPHS : ASCII_GLYPHS,
    width: () => lineWidth(columns()),
    // the mode decides whether to colour; `styleText` would look at the stream and the environment itself (D340)
    tone: (tone, text) => (mode.color ? styleText(FORMATS[tone], text, { validateStream: false }) : text),
    link: (text, absolutePath) => (mode.links ? `\u001b]8;;${pathToFileURL(absolutePath).href}\u001b\\${text}\u001b]8;;\u001b\\` : text),
  };
}

/**
 * The East Asian Wide and Fullwidth code points, the only ones that count 2 columns. An approximation with no dependency:
 * every glyph the CLI draws is outside these ranges, and text is cut one column short of the terminal, so one wrong guess does not wrap a line.
 */
export const WIDE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f],
  [0x2e80, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1f300, 0x1f64f],
  [0x1f900, 0x1f9ff],
  [0x20000, 0x3fffd],
];

// a CSI sequence (`ESC [ ... final`) and an OSC sequence (`ESC ] ... BEL` or `ESC ] ... ESC \`)
const ESCAPE_SEQUENCE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;

function columnsOf(codePoint: number): number {
  return WIDE_RANGES.some(([from, to]) => codePoint >= from && codePoint <= to) ? 2 : 1;
}

/** The columns `text` takes on a terminal: a code point inside WIDE_RANGES counts 2, any other 1, an escape sequence 0. */
export function visibleWidth(text: string): number {
  let width = 0;
  for (const char of text.replace(ESCAPE_SEQUENCE, '')) width += columnsOf(char.codePointAt(0) as number);
  return width;
}

/** Unstyled `text` cut to `columns`, ending in `ellipsis` when it was cut. Never wider than `columns`. */
export function fit(text: string, columns: number, ellipsis = '…'): string {
  if (columns < 1) return '';
  if (visibleWidth(text) <= columns) return text;
  const room = columns - visibleWidth(ellipsis);
  if (room < 0) return Array.from(ellipsis).slice(0, columns).join('');
  let kept = '';
  let used = 0;
  for (const char of text) {
    const next = columnsOf(char.codePointAt(0) as number);
    if (used + next > room) break;
    kept += char;
    used += next;
  }
  return kept + ellipsis;
}
