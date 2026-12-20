import { describe, expect, it } from 'vitest';
import { styleLine } from '../src/ui/lines';
import type { UiMode } from '../src/ui/mode';
import { fit, styleFor, visibleWidth, WIDE_RANGES } from '../src/ui/style';

const RICH: UiMode = { layout: 'rich', color: true, unicode: true, links: true };
const NO_COLOR: UiMode = { layout: 'rich', color: false, unicode: true, links: true };
const ASCII: UiMode = { layout: 'rich', color: true, unicode: false, links: true };
const PLAIN: UiMode = { layout: 'plain', color: false, unicode: false, links: false };

describe('Style', () => {
  it('tone wraps text in the escape codes of its colour when colour is on, and not otherwise', () => {
    expect(styleFor(RICH).tone('fail', 'x')).toBe('\u001b[31mx\u001b[39m');
    expect(styleFor(NO_COLOR).tone('fail', 'x')).toBe('x');
  });

  it.each([
    ['ok', '\u001b[32mx\u001b[39m'],
    ['warn', '\u001b[33mx\u001b[39m'],
    ['fail', '\u001b[31mx\u001b[39m'],
    ['dim', '\u001b[2mx\u001b[22m'],
    ['bold', '\u001b[1mx\u001b[22m'],
    ['accent', '\u001b[36mx\u001b[39m'],
  ] as const)('tone %s', (tone, expected) => {
    expect(styleFor(RICH).tone(tone, 'x')).toBe(expected);
  });

  it('tone writes its escape codes whatever stream the process has (the mode decides, not styleText)', () => {
    // vitest's stderr is a pipe: styleText would drop the codes if it validated the stream
    expect(styleFor(RICH).tone('ok', 'y')).toContain('\u001b[');
  });

  it('link wraps the path in an OSC 8 file URL and shows the path itself', () => {
    expect(styleFor(RICH).link('/r/a b/report.html', '/r/a b/report.html')).toBe('\u001b]8;;file:///r/a%20b/report.html\u001b\\/r/a b/report.html\u001b]8;;\u001b\\');
  });

  it('link returns the text alone when links are off', () => {
    expect(styleFor(PLAIN).link('/r/report.html', '/r/report.html')).toBe('/r/report.html');
  });

  it('draws the unicode glyphs, or their ASCII fallback', () => {
    const u = styleFor(RICH).glyph;
    expect([u.ok, u.warn, u.fail, u.skip, u.run, u.mark, u.barFull, u.barEmpty]).toEqual(['✓', '⚠', '✗', '–', '▸', '▲', '█', '░']);
    expect(u.spinner).toEqual(['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']);
    expect(u.box).toEqual({ tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' });
    const a = styleFor(ASCII).glyph;
    expect([a.ok, a.warn, a.fail, a.skip, a.run, a.mark, a.barFull, a.barEmpty]).toEqual(['ok', '!', 'x', '-', '>', '*', '#', '-']);
    expect(a.spinner).toEqual(['|', '/', '-', '\\']);
    expect(a.box).toEqual({ tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|' });
  });

  it('width() is the line width of the columns it is asked for, and DEFAULT_COLUMNS less one when it is not known', () => {
    expect(styleFor(RICH).width()).toBe(79);
    expect(styleFor(RICH, () => 30).width()).toBe(39);
  });
});

describe('styleLine', () => {
  const style = styleFor(RICH);
  it.each([
    ['warning: slow', '\u001b[33mwarning:\u001b[39m slow'],
    ['error: no config', '\u001b[31merror:\u001b[39m no config'],
    ['debug: /a@375: x', '\u001b[2mdebug: /a@375: x\u001b[22m'],
    ['smokejumper PASS (exit 0): 3 routes', 'smokejumper \u001b[1m\u001b[32mPASS\u001b[39m\u001b[22m (exit 0): 3 routes'],
    ['smokejumper FAIL (exit 1): 3 routes', 'smokejumper \u001b[1m\u001b[31mFAIL\u001b[39m\u001b[22m (exit 1): 3 routes'],
    ['smokejumper INCOMPLETE (exit 3): 3 routes', 'smokejumper \u001b[1m\u001b[33mINCOMPLETE\u001b[39m\u001b[22m (exit 3): 3 routes'],
    ['impact: 2 specs affected', '\u001b[2mimpact:\u001b[22m 2 specs affected'],
    ['baseline: recorded 4', '\u001b[2mbaseline:\u001b[22m recorded 4'],
    ['plan --pack: packed 2 routes', '\u001b[2mplan --pack:\u001b[22m packed 2 routes'],
    ['crawl: 14 pages', '\u001b[2mcrawl:\u001b[22m 14 pages'],
    ['round 2: 14 new pages', '\u001b[2mround 2:\u001b[22m 14 new pages'],
    ['[1/3] /a@375 0 findings 1.2s', '[1/3] /a@375 0 findings 1.2s'],
    ['report: /r/report.html', 'report: /r/report.html'],
    ['shareable copy: /r/x.html', 'shareable copy: /r/x.html'],
    ['  [high] overflow /products@375: Text is clipped', '  [high] overflow /products@375: Text is clipped'],
    ['a warning: in the middle', 'a warning: in the middle'],
    ['smokejumper PASSED later', 'smokejumper PASSED later'],
    ['', ''],
  ])('styleLine(%j)', (line, expected) => {
    expect(styleLine(line, style)).toBe(expected);
  });

  it('leaves every line byte for byte when colour is off', () => {
    for (const line of ['warning: slow', 'error: x', 'debug: y', 'smokejumper FAIL (exit 1)', 'impact: z', 'round 3: q']) {
      expect(styleLine(line, styleFor(NO_COLOR)), line).toBe(line);
    }
  });

  it('never changes the report line, whatever the mode', () => {
    for (const mode of [RICH, NO_COLOR, ASCII, PLAIN]) {
      expect(styleLine('report: /app/.smokejumper/runs/20261203-153012-a1b2/report.html', styleFor(mode))).toBe('report: /app/.smokejumper/runs/20261203-153012-a1b2/report.html');
    }
  });
});

describe('visibleWidth', () => {
  it.each([
    ['─✓█⠋', 4], ['╭──╮', 4], ['⚠ ✗ – ▸ ▲ ░ …', 13], // the glyphs this plan draws are one column each
    ['日本', 4], ['a日b', 4], ['한', 2], ['ｆ', 2], // East Asian Wide and Fullwidth are two
    ['abc', 3], ['\u001b[31mx\u001b[39m', 1], // an escape sequence is none
    ['\u001b]8;;file:///r/a.html\u001b\\a.html\u001b]8;;\u001b\\', 6], // an OSC 8 link counts its text only
    ['', 0],
  ])('visibleWidth(%j) is %i', (text, width) => {
    expect(visibleWidth(text)).toBe(width);
  });

  it('counts both ends of every wide range as two columns and the code point beside each as one', () => {
    for (const [from, to] of WIDE_RANGES) {
      expect(visibleWidth(String.fromCodePoint(from)), `U+${from.toString(16)}`).toBe(2);
      expect(visibleWidth(String.fromCodePoint(to)), `U+${to.toString(16)}`).toBe(2);
    }
    expect(visibleWidth(String.fromCodePoint(0x10ff)), 'just below U+1100').toBe(1);
    expect(visibleWidth(String.fromCodePoint(0x1160)), 'just above U+115F').toBe(1);
  });
});

describe('fit', () => {
  it('cuts by columns, counts a wide character as two and never returns more than the width', () => {
    expect(fit('日本語', 5)).toBe('日本…');
    expect(fit('abcdef', 4)).toBe('abc…');
    expect(fit('abcd', 4)).toBe('abcd');
    expect(fit('日本', 4)).toBe('日本');
    const samples = ['abcdefghij', '日本語のテキスト', 'a日b本c語', '╭──────╮', '', 'x'];
    for (const s of samples) for (let n = 1; n <= 12; n += 1) expect(visibleWidth(fit(s, n)), `${JSON.stringify(s)} at ${n}`).toBeLessThanOrEqual(n);
  });

  it('fit leaves a 60-column box line of this plan whole', () => {
    const top = '╭' + '─'.repeat(58) + '╮';
    expect(visibleWidth(top)).toBe(60);
    expect(fit(top, 60)).toBe(top);
  });

  it('cuts to the ASCII ellipsis when asked, and to its own start when the width is smaller than the ellipsis', () => {
    expect(fit('abcdefgh', 6, '...')).toBe('abc...');
    expect(fit('abcdefgh', 2, '...')).toBe('..');
    expect(fit('abc', 0)).toBe('');
  });
});
