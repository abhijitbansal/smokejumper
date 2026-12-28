import { describe, expect, it } from 'vitest';
import { problemsOf, problemsOfSetup, type SiteLabels, type SiteMaterial } from '../bench/labels';

const MATERIAL: SiteMaterial = { rows: ['alpha-r01'], pool: ['R001', 'N001'], code: ['C001'], blind: { A: ['A1', 'A2'], B: ['B1'] }, letters: ['X', 'Y'] };
const LABELS: SiteLabels = {
  rows: [{ id: 'alpha-r01', label: 'real', defect: 1001 }],
  pool: [
    { id: 'R001', label: 'trivial', defect: 1002, code: false },
    { id: 'N001', label: 'real', defect: 1003, code: false, explained: true },
  ],
  blind: [
    { list: 'A', item: 'A1', ids: ['R001', 'alpha-r01'], severity: 'high' },
    { list: 'A', item: 'A2', ids: [], severity: 'low' },
    { list: 'B', item: 'B1', ids: ['C001'], severity: 'medium' },
  ],
  clarity: { X: [3, 2, 1, 0, 3], Y: [3, 3, 3, 3, 3] },
};
const but = (change: (labels: SiteLabels) => void): SiteLabels => {
  const labels = structuredClone(LABELS);
  change(labels);
  return labels;
};

describe('problemsOf a reviewer’s file', () => {
  it('finds none in a complete file', () => expect(problemsOf(LABELS, MATERIAL)).toEqual([]));

  it.each<[string, (labels: SiteLabels) => void, string]>([
    ['a finding without a label', (l) => l.pool.pop(), 'pool: N001 has no label'],
    ['a finding labelled twice', (l) => l.pool.push(l.pool[0]!), 'pool: R001 stands twice'],
    ['a finding that was never shown', (l) => l.pool.push({ ...l.pool[0]!, id: 'R999' }), 'pool: R999 is not in the material'],
    ['a row without a label', (l) => l.rows.pop(), 'rows: alpha-r01 has no label'],
    ['a label that does not exist', (l) => (l.rows[0]!.label = 'maybe' as never), 'rows: alpha-r01 has the label "maybe"; accepted: real, trivial, false, unverified'],
    ['a finding without a defect number', (l) => (l.pool[0]!.defect = undefined as never), 'pool: R001 has no defect number'],
    ['an anomaly that does not say whether it explains', (l) => delete l.pool[1]!.explained, 'pool: N001 does not say `explained`'],
    ['a finding that does not say whether a code check had it', (l) => delete l.pool[0]!.code, 'pool: R001 does not say `code`'],
    ['the same as a word', (l) => (l.pool[0]!.code = 'true' as never), 'pool: R001 does not say `code`'],
    ['a file without a list', (l) => delete (l as Partial<SiteLabels>).blind, 'blind: a list is needed'],
    ['a listed problem that is left out', (l) => l.blind.pop(), 'blind B: B1 is not there'],
    ['a listed problem matched with an unknown id', (l) => (l.blind[0]!.ids = ['R777']), 'blind A: A1 names R777, which is not in the material'],
    ['a severity that does not exist', (l) => (l.blind[0]!.severity = 'big' as never), 'blind A: A1 has the severity "big"; accepted: critical, high, medium, low'],
    ['four answers instead of five', (l) => l.clarity!.X!.pop(), 'clarity X: five numbers from 0 to 3 are needed'],
    ['an answer above 3', (l) => (l.clarity!.Y![0] = 4), 'clarity Y: five numbers from 0 to 3 are needed'],
    ['no clarity for a letter', (l) => delete l.clarity!.Y, 'clarity Y: five numbers from 0 to 3 are needed'],
    ['a shown clarity that is not whole', (l) => (l.clarityShown = { X: [1] }), 'clarityShown X: five numbers from 0 to 3 are needed'],
  ])('names %s', (_, change, message) => expect(problemsOf(but(change), MATERIAL)).toEqual([message]));

  it('a row must take the number of a known defect or a new one from the first free number on', () => {
    const material = { ...MATERIAL, defects: [4], firstNew: 1001 };
    expect(problemsOf(but((l) => (l.rows[0]!.defect = 4)), material)).toEqual([]);
    expect(problemsOf(but((l) => (l.rows[0]!.defect = 5)), material)).toEqual(['rows: alpha-r01 has the defect 5, which is not in the list of known defects; new ones start at 1001']);
    expect(problemsOf(but((l) => (l.rows[0]!.defect = 1000)), material)).toHaveLength(1);
    // an earlier sitting used 1001 already, for a defect that no build reports now
    expect(problemsOf(LABELS, { ...material, firstNew: 1002 })).toEqual(['rows: alpha-r01 has the defect 1001, which is not in the list of known defects; new ones start at 1002']);
  });
});

describe('problemsOf the usability ideas', () => {
  const material: SiteMaterial = { ...MATERIAL, ideas: ['I001', 'I002'] };
  const labelled = (...ideas: NonNullable<SiteLabels['ideas']>): SiteLabels => ({ ...LABELS, ideas });
  const two = [{ id: 'I001', label: 'real' as const }, { id: 'I002', label: 'false' as const }];

  it('finds none when each idea is real, trivial or false', () => expect(problemsOf(labelled(two[0]!, { id: 'I002', label: 'trivial' }), material)).toEqual([]));

  it.each<[string, SiteLabels, string[]]>([
    ['a file without them', LABELS, ['ideas: I001 has no label', 'ideas: I002 has no label']],
    ['an idea that was never shown', labelled(...two, { id: 'I009', label: 'real' }), ['ideas: I009 is not in the material']],
    ['unverified, which an idea cannot be', labelled(two[0]!, { id: 'I002', label: 'unverified' as never }), ['ideas: I002 has the label "unverified"; accepted: real, trivial, false']],
  ])('names %s', (_, labels, messages) => expect(problemsOf(labels, material)).toEqual(messages));

  it('refuses a listed problem matched with an idea, which finds nothing for part 2', () => {
    const labels = labelled(...two);
    const blind = [{ ...labels.blind[0]!, ids: ['I001'] }, ...labels.blind.slice(1)];
    expect(problemsOf({ ...labels, blind }, material)).toEqual(['blind A: A1 names I001, which is not in the material']);
  });
});

describe('problemsOfSetup with the steps of rubric 2', () => {
  const setup = (step?: string) => ({ notes: [{ id: 'S001', kind: 'tool' as const, obstacle: [1] }], obstacles: [{ n: 1, name: 'one', weight: 3, ...(step === undefined ? {} : { step }) }] });
  const STEP_IDS = ['crawl', 'drafts'];

  it.each(['crawl', 'drafts', 'none'])('takes the step %s', (step) => expect(problemsOfSetup(setup(step), ['S001'], STEP_IDS)).toEqual([]));
  it.each<[string, string | undefined, string]>([
    ['an obstacle without one', undefined, 'setup: the obstacle 1 has no step; accepted: crawl, drafts, none'],
    ['a step that does not exist', 'login', 'setup: the obstacle 1 has the step "login"; accepted: crawl, drafts, none'],
  ])('names %s', (_, step, message) => expect(problemsOfSetup(setup(step), ['S001'], STEP_IDS)).toEqual([message]));
  it('asks for no step in a sitting that was laid out without them', () => expect(problemsOfSetup(setup(), ['S001'])).toEqual([]));
});

describe('problemsOfSetup when a sitting asks who was blocked', () => {
  const setup = (blocked?: unknown) => ({ notes: [{ id: 'S001', kind: 'tool' as const, obstacle: [1] }], obstacles: [{ n: 1, name: 'one', weight: 3, ...(blocked === undefined ? {} : { blocked: blocked as boolean }) }] });

  it.each([true, false])('takes %s', (blocked) => expect(problemsOfSetup(setup(blocked), ['S001'], undefined, true)).toEqual([]));
  it.each<[string, unknown]>([['nothing', undefined], ['a word', 'yes']])('refuses %s', (_, blocked) =>
    expect(problemsOfSetup(setup(blocked), ['S001'], undefined, true)).toEqual(['setup: the obstacle 1 does not say `blocked`; accepted: true, false']));
  it('asks nothing of a sitting that was laid out without it', () => expect(problemsOfSetup(setup(), ['S001'])).toEqual([]));
});

describe('problemsOfSetup', () => {
  const setup = { notes: [{ id: 'S001', kind: 'tool' as const, obstacle: [1] }, { id: 'S002', kind: 'none' as const, obstacle: [] }], obstacles: [{ n: 1, name: 'one', weight: 2 }] };
  it('finds none in a complete file', () => expect(problemsOfSetup(setup, ['S001', 'S002'])).toEqual([]));
  it('names a note without an answer, an obstacle that is not defined, a wrong weight and a tool note without an obstacle', () => {
    const bad = { notes: [{ id: 'S001', kind: 'tool' as const, obstacle: [2] }, { id: 'S003', kind: 'tool' as const, obstacle: [] }], obstacles: [{ n: 1, name: 'one', weight: 4 }] };
    expect(problemsOfSetup(bad, ['S001', 'S002', 'S003'])).toEqual([
      'setup: S002 has no label',
      'setup: S001 names the obstacle 2, which is not defined',
      'setup: S003 is about the tool and names no obstacle',
      'setup: the obstacle 1 has the weight 4; accepted: 1, 2, 3',
    ]);
  });
});
