import { describe, expect, it } from 'vitest';
import type { RunEvent } from '@smokejumper/core';
import { renderBanner } from '../src/ui/banner';
import { EMPTY_LIVE, LIVE_BAR_WIDTH, LIVE_MAX_RUNNING, reduceLive, renderLive, renderPassLine, type LiveState } from '../src/ui/live';
import type { UiMode } from '../src/ui/mode';
import { styleFor, visibleWidth } from '../src/ui/style';

const RICH_COLORLESS: UiMode = { layout: 'rich', color: false, unicode: true, links: false };
const RICH_ASCII: UiMode = { layout: 'rich', color: false, unicode: false, links: false };
const RICH_COLOR: UiMode = { layout: 'rich', color: true, unicode: true, links: false };
const PLAIN_STYLE = styleFor(RICH_COLORLESS, () => 80);

const full = (n: number): string => '█'.repeat(n) + '░'.repeat(LIVE_BAR_WIDTH - n);

type PassEnd = Extract<RunEvent, { type: 'pass-end' }>;
const passStart = (label: string, scheduled: number): RunEvent => ({ type: 'pass-start', label, route: '/a', url: 'http://localhost/a', width: 375, kind: 'page', scheduled });
const passEnd = (over: Partial<PassEnd> = {}): PassEnd => ({
  type: 'pass-end', label: '/a@375', route: '/a', url: 'http://localhost/a', width: 375, kind: 'page',
  outcome: 'ok', findings: 0, durationMs: 1800, finished: 1, scheduled: 2, ...over,
});

describe('renderLive', () => {
  it('draws the bar, the count and the elapsed time', () => {
    const state = { ...EMPTY_LIVE(0, false), finished: 12, scheduled: 42, running: [{ label: '/checkout@375', startedAtMs: 38_800 }] };
    // 42 s for 12 passes, 30 to go: 105 s
    expect(renderLive(state, 42_000, 0, PLAIN_STYLE)).toEqual([
      '⠋ [█████░░░░░░░░░░░░░░░] 12/42  0:42 elapsed  ~1:45 left',
      '  ▸ /checkout@375  3.2s',
    ]);
  });

  it.each([
    [0, 0, 0, ''],
    [2, 10, 4, ''],
    [3, 10, 6, '  ~0:07 left'],
    [10, 10, 20, ''],
  ])('with %s of %s finished after 3 s the bar has %s full cells and the estimate is %j', (finished, scheduled, cells, estimate) => {
    const state: LiveState = { ...EMPTY_LIVE(0, false), finished, scheduled };
    expect(renderLive(state, 3000, 0, PLAIN_STYLE)).toEqual([`⠋ [${full(cells)}] ${finished}/${scheduled}  0:03 elapsed${estimate}`]);
  });

  it('a crawl says the estimate is for this round', () => {
    const state: LiveState = { ...EMPTY_LIVE(0, true), finished: 3, scheduled: 10 };
    expect(renderLive(state, 3000, 0, PLAIN_STYLE)).toEqual([`⠋ [${full(6)}] 3/10  0:03 elapsed  ~0:07 left in this round`]);
  });

  it('turns the spinner with the frame and wraps around', () => {
    const state: LiveState = { ...EMPTY_LIVE(0, false), scheduled: 2 };
    expect(renderLive(state, 0, 1, PLAIN_STYLE)[0]?.[0]).toBe('⠙');
    expect(renderLive(state, 0, 10, PLAIN_STYLE)[0]?.[0]).toBe('⠋');
  });

  it('lists four running passes, the longest-running first, and counts the rest', () => {
    const running = [
      { label: '/e@375', startedAtMs: 9_000 },
      { label: '/a@375', startedAtMs: 1_000 },
      { label: '/f@375', startedAtMs: 9_500 },
      { label: '/c@375', startedAtMs: 5_000 },
      { label: '/b@375', startedAtMs: 2_000 },
      { label: '/d@375', startedAtMs: 8_000 },
    ];
    const state: LiveState = { ...EMPTY_LIVE(0, false), scheduled: 8, running };
    expect(LIVE_MAX_RUNNING).toBe(4);
    expect(renderLive(state, 10_000, 0, PLAIN_STYLE).slice(1)).toEqual([
      '  ▸ /a@375  9.0s',
      '  ▸ /b@375  8.0s',
      '  ▸ /c@375  5.0s',
      '  ▸ /d@375  2.0s',
      '  … and 2 more',
    ]);
  });

  it('lists exactly four running passes with no "and more" line', () => {
    const running = [1, 2, 3, 4].map((n) => ({ label: `/p${n}@375`, startedAtMs: n * 1000 }));
    const state: LiveState = { ...EMPTY_LIVE(0, false), scheduled: 4, running };
    expect(renderLive(state, 10_000, 0, PLAIN_STYLE)).toHaveLength(5);
  });

  it('ASCII glyphs when unicode is off', () => {
    const state = { ...EMPTY_LIVE(0, false), finished: 12, scheduled: 42, running: Array.from({ length: 5 }, (_, n) => ({ label: `/p${n}@375`, startedAtMs: 40_000 })) };
    const lines = renderLive(state, 42_000, 0, styleFor(RICH_ASCII, () => 80));
    expect(lines[0]).toBe('| [#####---------------] 12/42  0:42 elapsed  ~1:45 left');
    expect(lines[1]).toBe('  > /p0@375  2.0s');
    expect(lines[5]).toBe('  ... and 1 more');
  });

  it('no line fills the terminal, at 40 columns with a 200-character label', () => {
    const state = { ...EMPTY_LIVE(0, true), finished: 3, scheduled: 90, running: [{ label: `/${'x'.repeat(200)}@375`, startedAtMs: 0 }] };
    const lines = renderLive(state, 100_000, 0, styleFor(RICH_COLORLESS, () => 40));
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(39);
    // control: the cut label is still there, cut with an ellipsis
    expect(lines[1]?.startsWith('  ▸ /xxxx')).toBe(true);
    expect(lines[1]?.endsWith('…')).toBe(true);
  });

  it('a frame made after the terminal got narrower fits the new width', () => {
    let columns = 100;
    const style = styleFor(RICH_COLORLESS, () => columns);
    const state = { ...EMPTY_LIVE(0, false), finished: 3, scheduled: 90, running: [{ label: `/${'y'.repeat(120)}@375`, startedAtMs: 0 }] };
    const before = renderLive(state, 1000, 0, style);
    expect(before.some((line) => visibleWidth(line) > 49)).toBe(true);
    columns = 50;
    for (const line of renderLive(state, 1000, 0, style)) expect(visibleWidth(line)).toBeLessThanOrEqual(49);
  });

  it('a label with a newline and an escape is one line of plain text', () => {
    const state: LiveState = { ...EMPTY_LIVE(0, false), scheduled: 1, running: [{ label: '/a\n::error::x\u001b[2J@375', startedAtMs: 0 }] };
    const lines = renderLive(state, 1000, 0, PLAIN_STYLE);
    expect(lines).toEqual(['⠋ [░░░░░░░░░░░░░░░░░░░░] 0/1  0:01 elapsed', '  ▸ /a ::error::x [2J@375  1.0s']);
  });

  it('with colour on, the width of a cut line is counted without the escape codes', () => {
    const state = { ...EMPTY_LIVE(0, false), scheduled: 1, running: [{ label: `/${'z'.repeat(100)}@375`, startedAtMs: 0 }] };
    const lines = renderLive(state, 1000, 0, styleFor(RICH_COLOR, () => 40));
    expect(lines[1]).toContain('\u001b[');
    expect(visibleWidth(lines[1] as string)).toBe(39);
  });
});

describe('reduceLive', () => {
  it('adds a pass on start, removes it on end and takes the counters of the event', () => {
    const start = EMPTY_LIVE(0, false);
    const one = reduceLive(start, passStart('/a@375', 4), 100);
    const two = reduceLive(one, passStart('/b@375', 4), 200);
    expect(two).toEqual({ startedAtMs: 0, finished: 0, scheduled: 4, crawl: false, running: [{ label: '/a@375', startedAtMs: 100 }, { label: '/b@375', startedAtMs: 200 }] });
    const ended = reduceLive(two, passEnd({ label: '/a@375', finished: 1, scheduled: 5 }), 300);
    expect(ended).toEqual({ startedAtMs: 0, finished: 1, scheduled: 5, crawl: false, running: [{ label: '/b@375', startedAtMs: 200 }] });
  });

  it('never changes the state it is given', () => {
    const before = reduceLive(EMPTY_LIVE(0, false), passStart('/a@375', 2), 100);
    const copy = structuredClone(before);
    const after = reduceLive(before, passEnd({ finished: 1 }), 200);
    expect(before).toEqual(copy);
    expect(after).not.toBe(before);
  });

  it('on an end with no start changes only the counters', () => {
    const state = reduceLive(EMPTY_LIVE(0, false), passStart('/a@375', 3), 100);
    const skipped = reduceLive(state, passEnd({ label: '/never-started@375', outcome: 'skipped', durationMs: 0, finished: 1, scheduled: 3 }), 200);
    expect(skipped).toEqual({ ...state, finished: 1, scheduled: 3 });
  });

  it('on a round changes nothing', () => {
    const state = reduceLive(EMPTY_LIVE(0, true), passStart('/a@375', 3), 100);
    expect(reduceLive(state, { type: 'round', round: 2, pages: 4 }, 200)).toEqual(state);
  });
});

describe('renderPassLine', () => {
  it.each([
    [{ outcome: 'ok', findings: 0, durationMs: 1800 }, '✓ /a@375  0 findings  1.8s'],
    [{ outcome: 'findings', findings: 1, durationMs: 2100 }, '⚠ /a@375  1 finding  2.1s'],
    [{ outcome: 'findings', findings: 2, durationMs: 2100 }, '⚠ /a@375  2 findings  2.1s'],
    [{ outcome: 'not-loaded', findings: 1, durationMs: 30000 }, '✗ /a@375  did not load  30.0s'],
    [{ outcome: 'skipped', findings: 0, durationMs: 0 }, '– /a@375  skipped (time budget)'],
  ] as const)('renderPassLine(%j)', (over, expected) => {
    expect(renderPassLine(passEnd(over), PLAIN_STYLE)).toBe(expected);
  });

  it('colours the line by its outcome and keeps its text', () => {
    const style = styleFor(RICH_COLOR, () => 80);
    expect(renderPassLine(passEnd(), style)).toBe('\u001b[32m✓ /a@375  0 findings  1.8s\u001b[39m');
    expect(renderPassLine(passEnd({ outcome: 'not-loaded', findings: 1 }), style)).toBe('\u001b[31m✗ /a@375  did not load  1.8s\u001b[39m');
  });

  it('cuts a long label to the width and strips its controls', () => {
    const line = renderPassLine(passEnd({ label: `/${'q'.repeat(200)}\n@375` }), styleFor(RICH_COLORLESS, () => 40));
    expect(visibleWidth(line)).toBe(39);
    expect(line).not.toContain('\n');
  });
});

describe('renderBanner', () => {
  it('names the tool, the target, the commit and the app version', () => {
    expect(renderBanner({
      version: '0.3.0', command: 'crawl', target: 'http://localhost:3000', detail: 'up to 50 pages at 3 screen sizes',
      git: { commit: 'a1b2c3d4'.padEnd(40, '0'), branch: 'main', dirty: true, changedFiles: 3 }, app: { version: '1.4.2', source: 'package.json' },
    }, PLAIN_STYLE)).toEqual([
      '▲ smokejumper 0.3.0  crawl',
      '  http://localhost:3000  up to 50 pages at 3 screen sizes',
      '  commit a1b2c3d on main, dirty: 3 files not committed',
      '  app 1.4.2 (package.json)',
    ]);
  });

  it('a banner with no git and no app has two lines, and a target with an escape is plain text', () => {
    expect(renderBanner({ version: '0.3.0', command: 'run', target: 'http://h/\u001b[31mred', detail: '3 specs', git: null, app: null }, PLAIN_STYLE)).toEqual([
      '▲ smokejumper 0.3.0  run',
      '  http://h/ [31mred  3 specs',
    ]);
  });

  it('a banner with no target has its first line alone', () => {
    expect(renderBanner({ version: '0.3.0', command: 'run' }, PLAIN_STYLE)).toEqual(['▲ smokejumper 0.3.0  run']);
  });

  it('a target with no detail is a line of its own', () => {
    expect(renderBanner({ version: '0.3.0', command: 'run', target: 'http://localhost:3000' }, PLAIN_STYLE)[1]).toBe('  http://localhost:3000');
  });

  it.each([
    [{ branch: 'main', dirty: true, changedFiles: 1 }, '  commit a1b2c3d on main, dirty: 1 file not committed'],
    [{ branch: 'main', dirty: false, changedFiles: 0 }, '  commit a1b2c3d on main'],
    [{ branch: null, dirty: false, changedFiles: 0 }, '  commit a1b2c3d (detached)'],
    [{ branch: null, dirty: true, changedFiles: 2 }, '  commit a1b2c3d (detached), dirty: 2 files not committed'],
    [{ branch: 'main', dirty: null, changedFiles: null }, '  commit a1b2c3d on main, uncommitted changes not checked'],
    // dirty, but the count could not be read
    [{ branch: 'main', dirty: true, changedFiles: null }, '  commit a1b2c3d on main, dirty'],
    [{ branch: 'fix/\u001b[2Jx', dirty: false, changedFiles: 0 }, '  commit a1b2c3d on fix/ [2Jx'],
  ])('the commit line of %j', (git, expected) => {
    const lines = renderBanner({ version: '0.3.0', command: 'run', git: { commit: 'a1b2c3d4'.padEnd(40, '0'), ...git } }, PLAIN_STYLE);
    expect(lines).toEqual(['▲ smokejumper 0.3.0  run', expected]);
  });

  // L5: a branch name is typed by a person and may hold a token; the terminal and a CI log must not show it (the plain control row is the 'main' one above)
  it('a branch name that holds a token is masked, and the rest of the branch name is kept', () => {
    const token = `ghp_${'A1b2C3d4E5'.repeat(4)}`;
    const lines = renderBanner({ version: '0.3.0', command: 'run', git: { commit: 'a1b2c3d4'.padEnd(40, '0'), branch: `fix/${token}`, dirty: false, changedFiles: 0 } }, PLAIN_STYLE);
    expect(lines[1]?.includes(token)).toBe(false);
    expect(lines[1]).toMatch(/^ {2}commit a1b2c3d on fix\/\S*REDACTED\S*$/);
  });

  it('says where the app version came from, in words', () => {
    const lines = renderBanner({ version: '0.3.0', command: 'run', app: { version: '9.9.9', source: 'header' } }, PLAIN_STYLE);
    expect(lines[1]).toBe('  app 9.9.9 (the x-app-version header)');
  });

  it('cuts every line to the width of the terminal', () => {
    const lines = renderBanner({
      version: '0.3.0', command: 'crawl', target: `http://localhost:3000/${'p'.repeat(200)}`, detail: 'up to 50 pages at 3 screen sizes',
      git: { commit: 'a1b2c3d4'.padEnd(40, '0'), branch: 'b'.repeat(200), dirty: false, changedFiles: 0 }, app: { version: '1.4.2', source: 'ai' },
    }, styleFor(RICH_COLORLESS, () => 40));
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(39);
  });

  it('draws the mark of the unicode or ASCII glyph set', () => {
    expect(renderBanner({ version: '0.3.0', command: 'run' }, styleFor(RICH_ASCII, () => 80))).toEqual(['* smokejumper 0.3.0  run']);
  });
});
