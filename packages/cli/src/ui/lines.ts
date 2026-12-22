import { screensLine } from '../screens-note';
import { fit, type Style } from './style';

/** An unstyled line cut to the terminal's width now, with `...` in place of `…` when the glyphs are ASCII. Style it after, never before. */
export function fitLine(text: string, style: Style): string {
  return fit(text, style.width(), style.mode.unicode ? '…' : '...');
}

/**
 * The last line of a command that has no closing box (D340): `✓ done in 12.3s` for exit 0, `✗ exit 3 after 12.3s` otherwise.
 * The time is in tenths of a second and never below 0.
 */
export function renderResultLine(exitCode: number, durationMs: number, style: Style): string {
  const seconds = (Math.max(0, durationMs) / 1000).toFixed(1);
  if (exitCode === 0) return style.tone('ok', fitLine(`${style.glyph.ok} done in ${seconds}s`, style));
  return style.tone('fail', fitLine(`${style.glyph.fail} exit ${exitCode} after ${seconds}s`, style));
}

const VERDICT =/^smokejumper (PASS|FAIL|INCOMPLETE)(?= |$)/;
const VERDICT_TONE = { PASS: 'ok', FAIL: 'fail', INCOMPLETE: 'warn' } as const;
/** the progress lines whose prefix, up to the colon, is dimmed */
const DIM_PREFIX = /^(?:impact|baseline|plan --pack|crawl|round \d+):(?= )/;
/** the two lines a person copies or a program reads: never changed */
const UNCHANGED = /^(?:report|shareable copy): /;
/** the line that says what a copy or a zip shows to whoever gets it: the same bytes in every layout (a `warning:` for a signed-in run is not coloured) */
const SCREENS_LINES: ReadonlySet<string> = new Set(
  (['copy', 'zip'] as const).flatMap((what) => ([false, true, 'unknown'] as const).map((signedIn) => screensLine(what, signedIn))),
);

/** One line of stderr, without its line end, styled for a terminal (D340). The text is never changed: only escape codes are added around parts of it. */
export function styleLine(line: string, style: Style): string {
  if (UNCHANGED.test(line) || SCREENS_LINES.has(line)) return line;
  if (line.startsWith('warning: ')) return style.tone('warn', 'warning:') + line.slice('warning:'.length);
  if (line.startsWith('error: ')) return style.tone('fail', 'error:') + line.slice('error:'.length);
  if (line.startsWith('debug: ')) return style.tone('dim', line);
  const verdict = VERDICT.exec(line);
  if (verdict) {
    const word = verdict[1] as keyof typeof VERDICT_TONE;
    return `smokejumper ${style.tone('bold', style.tone(VERDICT_TONE[word], word))}${line.slice(verdict[0].length)}`;
  }
  const prefix = DIM_PREFIX.exec(line);
  if (prefix) return style.tone('dim', prefix[0]) + line.slice(prefix[0].length);
  return line;
}
