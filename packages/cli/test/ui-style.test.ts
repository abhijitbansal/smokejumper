import { fc, it as prop } from '@fast-check/vitest';
import { describe, expect, it } from 'vitest';
import { screensLine } from '../src/screens-note';
import { renderResultLine, styleLine } from '../src/ui/lines';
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

  it('styles the lines baseline writes: the prefix dim, the rest as it is', () => {
    expect(styleLine('baseline: wrote 3 findings to .smokejumper/baseline.json', style)).toBe('\u001b[2mbaseline:\u001b[22m wrote 3 findings to .smokejumper/baseline.json');
    expect(styleLine('baseline: kept 2 entries of routes this run did not visit', style)).toBe('\u001b[2mbaseline:\u001b[22m kept 2 entries of routes this run did not visit');
    expect(styleLine('baseline: pruned 1 entry of routes this run did not visit', style)).toBe('\u001b[2mbaseline:\u001b[22m pruned 1 entry of routes this run did not visit');
  });

  it('leaves every line byte for byte when colour is off', () => {
    for (const line of ['warning: slow', 'error: x', 'debug: y', 'smokejumper FAIL (exit 1)', 'impact: z', 'round 3: q']) {
      expect(styleLine(line, styleFor(NO_COLOR)), line).toBe(line);
    }
  });

  it.each([
    ['copy', false],
    ['copy', true],
    ['zip', false],
    ['zip', true],
  ] as const)('never changes the line that says what the %s shows (signed in: %s), so both layouts print the same bytes (U5)', (what, signedIn) => {
    const line = screensLine(what, signedIn);

    for (const mode of [RICH, NO_COLOR, ASCII, PLAIN]) expect(styleLine(line, styleFor(mode))).toBe(line);
  });

  it('still colours another warning line', () => {
    expect(styleLine('warning: this run was signed in, so something else', style)).toBe('\u001b[33mwarning:\u001b[39m this run was signed in, so something else');
  });

  it('never changes the report line, whatever the mode', () => {
    for (const mode of [RICH, NO_COLOR, ASCII, PLAIN]) {
      expect(styleLine('report: /app/.smokejumper/runs/20261203-153012-a1b2/report.html', styleFor(mode))).toBe('report: /app/.smokejumper/runs/20261203-153012-a1b2/report.html');
    }
  });
});

describe('renderResultLine', () => {
  it.each([
    [0, 0, '\u001b[32m✓ done in 0.0s\u001b[39m'],
    [0, 12_340, '\u001b[32m✓ done in 12.3s\u001b[39m'],
    [0, 59_960, '\u001b[32m✓ done in 60.0s\u001b[39m'],
    [1, 800, '\u001b[31m✗ exit 1 after 0.8s\u001b[39m'],
    [3, 1_500, '\u001b[31m✗ exit 3 after 1.5s\u001b[39m'],
    [2, -5, '\u001b[31m✗ exit 2 after 0.0s\u001b[39m'],
  ])('exit %i after %i ms', (code, ms, expected) => {
    expect(renderResultLine(code, ms, styleFor(RICH))).toBe(expected);
  });

  it('is plain text with no colour, and uses the ASCII glyphs without unicode', () => {
    expect(renderResultLine(0, 0, styleFor(NO_COLOR))).toBe('✓ done in 0.0s');
    expect(renderResultLine(1, 0, styleFor({ ...ASCII, color: false }))).toBe('x exit 1 after 0.0s');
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
  it('cuts by columns and counts a wide character as two', () => {
    expect(fit('日本語', 5)).toBe('日本…');
    expect(fit('abcdef', 4)).toBe('abc…');
  });

  it('leaves text that fits whole, at the exact width', () => {
    expect(fit('abcd', 4)).toBe('abcd');
    expect(fit('日本', 4)).toBe('日本');
  });

  // text made of the glyphs the CLI draws, ASCII, and Wide and Fullwidth characters (an emoji too)
  const TEXT = fc.array(fc.constantFrom('a', 'b', ' ', '日', '한', 'ｆ', '─', '✓', '█', '…', '😀')).map((chars) => chars.join(''));

  prop.prop([TEXT, fc.integer({ min: 1, max: 200 })])('fit never returns more columns than it was given', (text, columns) => {
    expect(visibleWidth(fit(text, columns))).toBeLessThanOrEqual(columns);
  });

  prop.prop([TEXT, fc.integer({ min: 1, max: 200 })])('fit changes text only when it is wider than the columns, and then ends in the ellipsis', (text, columns) => {
    const cut = fit(text, columns);
    if (visibleWidth(text) <= columns) expect(cut).toBe(text);
    else expect(cut.endsWith('…')).toBe(true);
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
