import { describe, expect, it } from 'vitest';
import { DEFAULT_COLUMNS, lineWidth, MAX_COLUMNS, MIN_COLUMNS, MIN_ROWS, PLAIN_ENV, uiMode, type UiMode } from '../src/ui/mode';
import { styleFor } from '../src/ui/style';

type Env = Record<string, string | undefined>;
type Flags = { json?: boolean; quiet?: boolean; columns?: number; rows?: number };

const RICH: UiMode = { layout: 'rich', color: true, unicode: true, links: true };

/** [layout, color, unicode, links] of a mode, in the order of the rows below */
const shape = (m: UiMode): [string, boolean, boolean, boolean] => [m.layout, m.color, m.unicode, m.links];

describe('uiMode: one row per rule', () => {
  it.each<[Env, boolean, Flags, NodeJS.Platform, [string, boolean, boolean, boolean]]>([
    [{}, true, {}, 'darwin', ['rich', true, true, true]],
    [{ SMOKEJUMPER_PLAIN: '1' }, true, {}, 'linux', ['plain', false, false, false]],
    [{ SMOKEJUMPER_PLAIN: '1', FORCE_COLOR: '1' }, true, {}, 'linux', ['plain', false, false, false]],
    [{ SMOKEJUMPER_PLAIN: '0' }, true, {}, 'linux', ['rich', true, true, true]],
    [{ SMOKEJUMPER_PLAIN: '' }, true, {}, 'linux', ['rich', true, true, true]],
    [{}, true, { columns: 39 }, 'linux', ['plain', false, false, false]],
    [{}, true, { columns: 40 }, 'linux', ['rich', true, true, true]],
    [{}, true, { rows: 7 }, 'linux', ['plain', false, false, false]],
    [{}, true, { columns: 80, rows: 8 }, 'linux', ['rich', true, true, true]],
    [{ LANG: '', LC_ALL: '' }, true, {}, 'linux', ['rich', true, true, true]],
    [{}, false, {}, 'darwin', ['plain', false, false, false]],
    [{ CI: 'true' }, true, {}, 'linux', ['plain', false, false, false]],
    [{ CI: '0' }, true, {}, 'linux', ['rich', true, true, true]],
    [{}, true, { json: true }, 'linux', ['plain', false, false, false]],
    [{}, true, { quiet: true }, 'linux', ['plain', false, false, false]],
    [{ TERM: 'dumb' }, true, {}, 'linux', ['plain', false, false, false]],
    [{ FORCE_COLOR: '1' }, false, {}, 'linux', ['plain', false, false, false]],
    [{ FORCE_COLOR: '1', CI: 'true' }, true, {}, 'linux', ['plain', false, false, false]],
    [{ NO_COLOR: '1' }, true, {}, 'linux', ['rich', false, true, true]],
    [{ NO_COLOR: '' }, true, {}, 'linux', ['rich', true, true, true]],
    [{ NO_COLOR: '1', FORCE_COLOR: '1' }, true, {}, 'linux', ['rich', true, true, true]],
    [{ FORCE_COLOR: '0' }, true, {}, 'linux', ['rich', false, true, true]],
    [{ LANG: 'C' }, true, {}, 'linux', ['rich', true, false, true]],
    [{ LANG: 'C', LC_ALL: 'en_US.UTF-8' }, true, {}, 'linux', ['rich', true, true, true]],
    [{}, true, {}, 'win32', ['rich', true, false, true]],
    [{ WT_SESSION: 'x' }, true, {}, 'win32', ['rich', true, true, true]],
  ])('uiMode(%j, tty %s, %j, %s)', (env, stderrIsTTY, flags, platform, expected) => {
    expect(shape(uiMode({ env, stderrIsTTY, platform, ...flags }))).toEqual(expected);
  });

  it.each<[Env, NodeJS.Platform, boolean, string]>([
    [{ FORCE_COLOR: 'false' }, 'linux', false, 'FORCE_COLOR=false is off'],
    [{ FORCE_COLOR: 'true' }, 'linux', true, 'any other FORCE_COLOR is on'],
    [{ FORCE_COLOR: '1', NO_COLOR: '1' }, 'linux', true, 'FORCE_COLOR wins over NO_COLOR'],
    [{ FORCE_COLOR: '', NO_COLOR: '1' }, 'linux', false, 'an empty FORCE_COLOR is not read, so NO_COLOR decides'],
  ])('colour of %j on %s is %s (%s)', (env, platform, color) => {
    expect(uiMode({ env, stderrIsTTY: true, platform }).color).toBe(color);
  });

  it.each<[Env, NodeJS.Platform, boolean, string]>([
    [{ LC_ALL: 'C', LANG: 'en_US.UTF-8' }, 'linux', false, 'the first of LC_ALL, LC_CTYPE, LANG that is set decides'],
    [{ LC_CTYPE: 'en_US.utf8', LANG: 'C' }, 'linux', true, 'utf8 without a hyphen matches'],
    [{ LC_ALL: '', LC_CTYPE: 'POSIX' }, 'linux', false, 'an empty LC_ALL is skipped'],
    [{ TERM_PROGRAM: 'vscode' }, 'win32', true, 'TERM_PROGRAM is enough on win32'],
    [{ WT_SESSION: 'x', LANG: 'C' }, 'win32', false, 'a legacy locale is still off on win32'],
  ])('unicode of %j on %s is %s (%s)', (env, platform, unicode) => {
    expect(uiMode({ env, stderrIsTTY: true, platform }).unicode).toBe(unicode);
  });

  it('names its switch and limits', () => {
    expect([PLAIN_ENV, DEFAULT_COLUMNS, MIN_COLUMNS, MIN_ROWS, MAX_COLUMNS]).toEqual(['SMOKEJUMPER_PLAIN', 80, 40, 8, 120]);
  });
});

describe('lineWidth', () => {
  // the last row: a window made narrower during a run; the live area then draws no frame (Task 10)
  it.each([[undefined, 79], [40, 39], [100, 99], [400, 119], [20, 39]])('lineWidth(%s) is %s', (columns, width) => {
    expect(lineWidth(columns)).toBe(width);
  });

  it('a style asks for the columns at every width() call', () => {
    let columns = 100;
    const style = styleFor(RICH, () => columns);
    expect(style.width()).toBe(99);
    columns = 50;
    expect(style.width()).toBe(49);
  });
});
