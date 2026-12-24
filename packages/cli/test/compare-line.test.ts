import { describe, expect, it } from 'vitest';
import type { CompareExtras, ComparedRun } from '@smokejumper/report';
import { compareFacts, compareText } from '../src/compare/line';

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
    notChecked: { problems: 0, pages: 0, widths: 0, checks: 0, flows: 0, rules: 0, cut: 0 },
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
    expect(compareText(extras([compared()]))).toBe('2 new findings, 1 fixed, 4 still there since pr-42/20261216-100000-a1b1');
  });

  it('counts problems as the page does: a problem on many routes is one', () => {
    expect(compareText(extras([compared({ fresh: list(1), fixed: list(0), still: 0 })]))).toBe('1 new finding, 0 fixed, 0 still there since pr-42/20261216-100000-a1b1');
  });

  it('says how many problems that were there before now fail the run, between the counts and the run', () => {
    expect(compareText(extras([compared({ nowGating: list(2) })]))).toBe('2 new findings, 1 fixed, 4 still there, 2 now fail the run since pr-42/20261216-100000-a1b1');
  });

  it('says "fails" for one problem that now fails the run and says nothing when none does', () => {
    expect(compareText(extras([compared({ nowGating: list(1) })]))).toBe('2 new findings, 1 fixed, 4 still there, 1 now fails the run since pr-42/20261216-100000-a1b1');
    expect(compareText(extras([compared({ nowGating: list(0) })]))).not.toContain('now fail');
  });

  it('is the default pick, the newest of the runs, when no run was chosen', () => {
    const newer = compared({ ref: 'r-newer', fresh: list(9) });
    expect(compareText(extras([newer, compared()]))).toBe('9 new findings, 1 fixed, 4 still there since r-newer');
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

describe('what a next-step hint reads of the comparison (compareFacts)', () => {
  it('says an earlier run exists, and counts the new and the fixed problems of the run the page opens on', () => {
    expect(compareFacts(extras([compared()]))).toEqual({ earlierRun: true, changedSince: 3 });
  });

  it('counts a problem that now fails the run as a change since the last run, though it is neither new nor fixed', () => {
    expect(compareFacts(extras([compared({ fresh: list(0), fixed: list(0), nowGating: list(2) })]))).toEqual({ earlierRun: true, changedSince: 2 });
    expect(compareFacts(extras([compared({ nowGating: list(2) })]))).toEqual({ earlierRun: true, changedSince: 5 });
  });

  it('counts the selected run, not the first (control: the first one has other counts)', () => {
    const first = compared({ ref: 'r-first', fresh: list(9), fixed: list(9) });
    const chosen = compared({ ref: 'r-chosen', fresh: list(1), fixed: list(0) });

    expect(compareFacts(extras([first, chosen], 'r-chosen'))).toEqual({ earlierRun: true, changedSince: 1 });
    expect(compareFacts(extras([first, chosen], 'r-first'))).toEqual({ earlierRun: true, changedSince: 18 });
  });

  it('is an earlier run with nothing changed when the counts are 0', () => {
    expect(compareFacts(extras([compared({ fresh: list(0), fixed: list(0) })]))).toEqual({ earlierRun: true, changedSince: 0 });
  });

  it('says nothing changed when the tool version differs: no better or worse is claimed then', () => {
    expect(compareFacts(extras([compared({ notes: ['tool-version'], nowGating: list(2) })]))).toEqual({ earlierRun: true, changedSince: 0 });
  });

  it.each([['no run at all', undefined], ['no earlier run', extras([], null, 'no-earlier-run')]] as const)('has no earlier run with %s', (_label, compare) => {
    expect(compareFacts(compare)).toEqual({ earlierRun: false, changedSince: 0 });
  });
});
