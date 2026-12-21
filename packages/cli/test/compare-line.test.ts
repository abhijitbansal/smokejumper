import { describe, expect, it } from 'vitest';
import type { CompareExtras, ComparedRun } from '@smokejumper/report';
import { compareText } from '../src/compare/line';

const list = (total: number) => ({ rows: [], total });

function compared(over: Partial<ComparedRun> = {}): ComparedRun {
  return {
    ref: 'pr-42/20261216-100000-a1b1',
    startedAt: '2026-12-16T10:00:00.000Z',
    command: 'run',
    baseURL: 'http://localhost:3000',
    toolVersion: '0.4.0',
    verdict: 'PASS',
    how: 'group',
    fresh: list(2),
    fixed: list(1),
    nowGating: list(0),
    still: 4,
    nowIgnored: 0,
    unseen: 0,
    notCompared: 0,
    notChecked: { problems: 0, pages: 0, widths: 0, checks: 0, flows: 0 },
    slower: list(0),
    faster: list(0),
    transferCompared: false,
    config: null,
    notes: [],
    ...over,
  };
}

const extras = (runs: ComparedRun[], selected: string | null = runs[0]?.ref ?? null, none?: CompareExtras['none']): CompareExtras => ({
  runs,
  selected,
  ...(none === undefined ? {} : { none }),
  history: [],
  historyCut: false,
  trends: [],
  trendsTotal: 0,
});

describe('the compare line of a run', () => {
  it('says the problems that are new, fixed and still there, and since which run', () => {
    expect(compareText(extras([compared()]))).toBe('2 new, 1 fixed, 4 still there since pr-42/20261216-100000-a1b1');
  });

  it('counts problems as the page does: a problem on many routes is one', () => {
    expect(compareText(extras([compared({ fresh: list(1), fixed: list(0), still: 0 })]))).toBe('1 new, 0 fixed, 0 still there since pr-42/20261216-100000-a1b1');
  });

  it('is the default pick, the newest of the runs, when no run was chosen', () => {
    const newer = compared({ ref: 'r-newer', fresh: list(9) });
    expect(compareText(extras([newer, compared()]))).toBe('9 new, 1 fixed, 4 still there since r-newer');
  });

  it('is the selected run when one was chosen', () => {
    expect(compareText(extras([compared({ ref: 'r-newer' }), compared({ ref: 'r-chosen', still: 7 })], 'r-chosen'))).toContain('7 still there since r-chosen');
  });

  it('is none when there is no earlier run, with the reason the page gives', () => {
    expect(compareText(extras([], null, 'no-earlier-run'))).toBeUndefined();
    expect(compareText(undefined)).toBeUndefined();
  });

  it.each([['tool-version', true], ['base-url', false], ['viewports', false], ['no-record', false]] as const)('a note of %s: no line is %s', (note, silent) => {
    const text = compareText(extras([compared({ notes: [note] })]));
    expect(text === undefined).toBe(silent);
  });

  it('a ref with a control character is printed as one plain line', () => {
    const text = compareText(extras([compared({ ref: 'r\u001b[31m\nINJECTED' })]));
    expect(text).not.toContain('\u001b');
    expect(text).not.toContain('\n');
    expect(text).toContain('INJECTED');
  });
});
