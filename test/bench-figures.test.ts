import { describe, expect, it } from 'vitest';
import { figuresOf, releaseCondition, verdictOf, type Figures, type Gain, type ScoringData } from '../bench/figures';
import type { SiteLabels } from '../bench/labels';
import { printed } from '../bench/print';
import { STEPS } from '../bench/steps';

/** Two invented sites; `after` finds one more listed problem on alpha and is clearer on both. */
const labels = (site: 'alpha' | 'beta'): SiteLabels => ({
  rows: site === 'alpha' ? [{ id: 'alpha-r1', label: 'real', defect: 1001 }] : [],
  pool: [
    { id: 'R1', label: 'real', defect: 1, code: false },
    { id: 'R2', label: 'trivial', defect: 2, code: false },
    { id: 'N1', label: 'real', defect: 3, code: false, explained: true },
    { id: 'N2', label: 'real', defect: 3, code: false, explained: true },
  ],
  blind: [
    { list: 'A', item: 'A1', ids: ['R1'], severity: 'high' },
    { list: 'A', item: 'A2', ids: site === 'alpha' ? ['R2'] : [], severity: 'low' },
    { list: 'B', item: 'B1', ids: ['C1'], severity: 'low' },
  ],
  clarity: { X: [2, 2, 2, 2, 2], Y: [3, 3, 3, 3, 3] },
});
const crawl = (counted: Array<[string, boolean]>) => ({ counted: new Map(counted), end: { keys: counted.filter(([, must]) => must).map(([key]) => key), incomplete: 0, exitCode: 0 } });
const reviewer = () => ({ sites: { alpha: labels('alpha'), beta: labels('beta') }, setup: { notes: [{ id: 'S1', kind: 'tool' as const, obstacle: [1] }], obstacles: [{ n: 1, name: 'one', weight: 3 }] } });
const variantsOf = { R1: ['before', 'after'], R2: ['after'], N1: ['before'], N2: ['after'], C1: ['before', 'after'] } as const;
const data = (): ScoringData => ({
  sites: ['alpha', 'beta'],
  repeats: [],
  reviewers: { A: reviewer(), B: reviewer() },
  key: {
    letters: { alpha: { X: 'before', Y: 'after' }, beta: { X: 'before', Y: 'after' } },
    findings: { alpha: { ...variantsOf, 'alpha-r1': ['after'] }, beta: variantsOf } as unknown as ScoringData['key']['findings'],
    rows: { alpha: { 'alpha-r1': 'new-key' }, beta: {} },
    notes: { S1: { site: 'alpha', variant: 'before' } },
  },
  ledger: { A: [{ site: 'alpha', groupKey: 'known', label: 'trivial', defect: 1 }], B: [{ site: 'alpha', groupKey: 'known', label: 'real', defect: 1 }] },
  gone: [],
  crawls: {
    before: { alpha: [crawl([['known', true]]), crawl([['known', true]])], beta: [crawl([]), crawl([])] },
    after: { alpha: [crawl([['new-key', true]]), crawl([['new-key', true]])], beta: [crawl([]), crawl([])] },
  },
});

describe('figuresOf', () => {
  it('scores both builds from the labels of each reviewer', () => {
    const { A, B } = figuresOf(data()).reviewers;
    // before: must fix 0 of 1 real for A, 1 of 1 for B, advice empty; listed 2 of 4 and 2 of 2; AI 2 of 2, anomalies 2 of 2
    expect(A.before.every.parts).toEqual([9, 15, 15, 10, 10, 10 - 15 / 9]);
    expect(A.before.every.total).toBe('67.3');
    expect(B.before.every.parts[0]).toBe(30);
    // after: the new row is real; listed 3 of 4 and 2 of 2; AI 2 of 4
    expect(A.after.every.parts).toEqual([30, 17.5, 10, 15, 10, 10]);
    expect(A.after.every.total).toBe('92.5');
  });

  it('keeps the first label of a problem that is shown again, and says how often the reviewer agrees with it', () => {
    const d = data();
    d.key.rows.alpha!['alpha-r2'] = 'known';
    d.reviewers.A.sites.alpha!.rows.push({ id: 'alpha-r2', label: 'real', defect: 1 });
    const { A } = figuresOf(d).reviewers;
    expect(A.before.every.parts[0]).toBe(9);
    expect(A.controls).toEqual([0, 1]);
  });

  it('refuses to score while a counted problem has no label', () => {
    const d = data();
    d.crawls.after.beta![1] = crawl([['nobody-saw-this', false]]);
    expect(() => figuresOf(d)).toThrow('reviewer A: 1 counted problem has no label: beta nobody-saw-this');
  });

  it('leaves a listed problem that the site has fixed out of the count of both builds, and gives the total with it beside', () => {
    const d = data();
    d.gone = [{ site: 'alpha', list: 'A', item: 'A2', why: 'the section is no longer on the page' }];
    const { before, after } = figuresOf(d).reviewers.A;
    expect(before.every.parts[1]).toBeCloseTo(20 * ((2 / 3 + 1) / 2), 10);
    expect(after.every.parts[1]).toBeCloseTo(20 * ((2 / 3 + 1) / 2), 10);
    expect(after.every.withGone).toEqual({ partTwo: 17.5, total: '92.5' });
    expect(before.every.withGone).toEqual({ partTwo: 15, total: '67.3' });
  });

  it('counts a joined line once, and gives part 3 and the total with each of its findings counted beside', () => {
    const d = data();
    expect(figuresOf(d).reviewers.A.after.apart).toBeUndefined();
    d.key.findings.alpha!.R3 = ['after'];
    d.key.lines = { alpha: { R2: 'crawl layout', R3: 'crawl layout' } };
    for (const who of ['A', 'B'] as const) d.reviewers[who].sites.alpha!.pool.push({ id: 'R3', label: 'real', defect: 7, code: false });
    const { before, after } = figuresOf(d).reviewers.A;
    // joined: 2 of 4; each by itself: 3 of 5
    expect(after.every.parts[2]).toBe(10);
    expect(after.apart).toEqual({ partThree: 11, every: '93.5', ai: [3, 5] });
    expect(before.apart).toBeUndefined();
  });

  it('refuses a fixed problem that no list holds', () => {
    const d = data();
    d.gone = [{ site: 'alpha', list: 'B', item: 'B9', why: 'x' }];
    expect(() => figuresOf(d)).toThrow('gone: alpha B B9 is in no blind list');
  });

  it('compares the builds per site, for each reviewer and for the mean of both', () => {
    const gains = figuresOf(data()).gains;
    expect(gains.map((gain) => gain.name)).toEqual(['parts 1 to 5', 'part 2', 'part 3', 'part 4']);
    const partFour = gains[3]!;
    expect(partFour.both).toEqual({ differences: [5, 5], mean: 5, p: 0.5 });
    // part 2: alpha 1 of 2 to 2 of 2 in list A is +5, beta none
    expect(gains[1]!.A.differences).toEqual([5, 0]);
    // parts 1 to 5 of alpha: A +21 +5 -5 +5 = 26, B 0 +5 -5 +5 = 5
    expect([gains[0]!.A.differences[0], gains[0]!.B.differences[0], gains[0]!.both.differences[0]]).toEqual([26, 5, 15.5]);
  });

  it('gives part 4 with the summary shown beside the hidden one, and never in the total', () => {
    const d = data();
    for (const who of ['A', 'B'] as const) for (const site of ['alpha', 'beta']) d.reviewers[who].sites[site]!.clarityShown = { Y: [3, 3, 3, 3, 1] };
    const { A } = figuresOf(d).reviewers;
    expect(A.after.shown).toEqual({ partFour: 13, total: '90.5' });
    expect(A.after.every.total).toBe('92.5');
    expect(A.before.shown).toBeUndefined();
  });

  it('gives parts 2 and 3 of the repeats, to show how far chance moves them', () => {
    const d = data();
    d.repeats = ['beta'];
    d.key.findings.beta = { R1: ['before', 'before2'], R2: ['after2'], N1: ['before'], N2: ['after'], C1: ['before'] };
    const spread = figuresOf(d).reviewers.A.spread;
    expect(spread.map((s) => [s.site, s.variant])).toEqual([['beta', 'before'], ['beta', 'before2'], ['beta', 'after'], ['beta', 'after2']]);
    expect(spread[1]).toMatchObject({ partTwo: 10 * 0.5, partThree: 10 });
  });
});

describe('figuresOf the usability ideas', () => {
  const withIdeas = (): ScoringData => {
    const d = data();
    d.key.findings.alpha!.I001 = ['after'];
    d.key.findings.alpha!.I002 = ['after'];
    d.key.findings.beta!.I001 = ['after'];
    d.key.findings.beta!.I002 = ['after2'];
    for (const who of ['A', 'B'] as const) {
      d.reviewers[who].sites.alpha!.ideas = [{ id: 'I001', label: 'real' }, { id: 'I002', label: who === 'A' ? 'false' : 'real' }];
      d.reviewers[who].sites.beta!.ideas = [{ id: 'I001', label: 'trivial' }, { id: 'I002', label: 'real' }];
    }
    return d;
  };

  it('gives the share that is real for each build that has ideas, per reviewer, over all sites', () => {
    const { A, B } = figuresOf(withIdeas()).reviewers;
    // I002 of beta is of a repeat, which counts here no more than in parts 2 and 3
    expect([A.after.ideas, B.after.ideas]).toEqual([[1, 3], [2, 3]]);
    expect(A.before).not.toHaveProperty('ideas');
  });

  it('leaves every part of the score as it was', () => {
    const [plain, ideas] = [figuresOf(data()), figuresOf(withIdeas())];
    for (const role of ['before', 'after'] as const) expect(ideas.reviewers.A[role].every).toEqual(plain.reviewers.A[role].every);
  });
});

describe('figuresOf rubric 2', () => {
  const STEPS_DONE = Object.fromEntries(STEPS.map((step) => [step.id, true]));
  const agents = (steps: Record<string, boolean | undefined>) => (['before', 'after'] as const).flatMap((variant) => ['alpha', 'beta'].map((site) => ({ site, variant, steps: variant === 'after' && site === 'beta' ? steps : STEPS_DONE })));

  it('puts its part 6 in the place of the one of rubric 1, and leaves rubric 1 as it is', () => {
    const plain = figuresOf(data());
    const figures = figuresOf({ ...data(), agents: agents({ ...STEPS_DONE, drafts: false }) });
    expect(figures.steps!.after.points).toBe(9.5);
    const { before, after } = figures.reviewers.A;
    // parts 1 to 5 of the build after are 82.5, of the build before 9 + 15 + 15 + 10 + 10
    expect(after.rubric2).toEqual({ points: 9.5, every: '92.0', once: expect.any(String) });
    expect(before.rubric2).toMatchObject({ points: 10, every: '69.0' });
    expect(after.every).toEqual(plain.reviewers.A.after.every);
  });

  it('gives no figure of a build whose log lacks a step, and still every other one', () => {
    const { drafts: _, ...rest } = STEPS_DONE;
    const figures = figuresOf({ ...data(), agents: agents(rest) });
    expect(figures.steps!.after.missing).toEqual(['beta after: drafts taken in']);
    expect(figures.reviewers.A.after).not.toHaveProperty('rubric2');
    expect(figures.reviewers.A.before.rubric2!.points).toBe(10);
  });

  it('is not there for a sitting that asked for no steps', () => {
    const figures = figuresOf(data());
    expect(figures).not.toHaveProperty('steps');
    expect(figures.reviewers.A.after).not.toHaveProperty('rubric2');
  });
});

describe('figuresOf rubric 3 (D657)', () => {
  const judged = (): ScoringData => {
    const d = data();
    for (const who of ['A', 'B'] as const) d.reviewers[who].setup.obstacles = [{ n: 1, name: 'one', weight: 3, blocked: true }];
    return d;
  };

  it('is there for both builds beside an unchanged rubric 1', () => {
    const { before, after } = figuresOf(judged()).reviewers.A;
    // list A holds a high and a low problem per site: 3 + 3 of 8 before, one low more after; list B is found whole.
    // The trivial finding R2 names a listed problem on alpha only, so it costs on beta alone: 2 of 3 after.
    expect(before.rubric3!.every.parts).toEqual([9, 10 * (6 / 8 + 1), 15, 10, 10, 8.5]);
    expect(after.rubric3!.every.parts.map((p) => Number(p.toFixed(3)))).toEqual([30, 18.75, 11.667, 15, 10, 10]);
    expect(before.rubric3!.every.total).toBe('70.0');
    expect(after.rubric3!.every.total).toBe('95.5');
    expect(after.every).toEqual(figuresOf(data()).reviewers.A.after.every);
  });

  it('counts a repeat as trivial in its second total', () => {
    const d = judged();
    d.reviewers.A.sites.alpha!.pool[1] = { id: 'R2', label: 'real', defect: 1, code: false };
    const { every, once } = figuresOf(d).reviewers.A.after.rubric3!;
    // alpha gives R1 and its repeat R2, beta R1 and the trivial R2
    expect([every.parts[2], once.parts[2]]).toEqual([10 * (3 / 4) + 5, 10 * (2 / 4) + 5]);
  });

  it('compares the builds over all six parts of each site, before the lines of rubric 1', () => {
    const [first, second] = figuresOf(judged()).gains;
    expect([first!.name, second!.name]).toEqual(['rubric 3, all six parts', 'parts 1 to 5']);
    // beta: the same in parts 1, 2 and 6; part 3 falls from 15 to 10, part 4 rises from 10 to 15
    expect(first!.A.differences[1]).toBe(0);
    // alpha: part 1 +21, part 2 from 17.5 to 20, part 3 the same, part 4 +5, part 6 from 7 to 10
    expect(first!.A.differences[0]).toBeCloseTo(21 + 2.5 + 0 + 5 + 3, 9);
  });

  it('says under "Better or not" that the word is not the release condition', () => {
    const sheet = printed(figuresOf(judged()), 0);
    expect(sheet.slice(sheet.indexOf('## Better or not'))).toContain('"Better" in these lines is not the release condition, which asks p below 0.0167 for rubric 3 (D657).');
  });

  it('is not there for a sitting that does not say who was blocked', () => {
    const figures = figuresOf(data());
    expect(figures.reviewers.A.after).not.toHaveProperty('rubric3');
    expect(figures.gains[0]!.name).toBe('parts 1 to 5');
    expect(releaseCondition(figures)).toBeUndefined();
  });
});

describe('releaseCondition (D657)', () => {
  const figures = (totals: [string, string], mean: number, p: number): Figures => {
    const one = { differences: [], mean, p };
    const reviewer = (total: string) => ({ after: { rubric3: { every: { total } } } });
    return { reviewers: { A: reviewer(totals[0]), B: reviewer(totals[1]) }, gains: [{ name: 'rubric 3, all six parts', A: one, B: one, both: one }] } as unknown as Figures;
  };
  it.each([
    [['80.1', '84.0'], 2, 0.016, []],
    [['80.0', '84.0'], 2, 0.016, ['reviewer A gives 80.0, more than 80.0 is needed']],
    [['81.0', '79.9'], 2, 0.0167, ['reviewer B gives 79.9, more than 80.0 is needed', 'no clear gain over the build before (+2.0 a site, p = 0.017; p below 0.0167 is needed)']],
    [['81.0', '81.0'], -2, 0.004, ['no clear gain over the build before (-2.0 a site, p = 0.004; p below 0.0167 is needed)']],
  ] as Array<[[string, string], number, number, string[]]>)('totals %j, a mean of %d and p %d miss: %j', (totals, mean, p, misses) => expect(releaseCondition(figures(totals, mean, p))).toEqual({ met: misses.length === 0, misses }));
});

describe('verdictOf', () => {
  const gain = (mean: number, p: number): Gain => {
    const one = { differences: [], mean, p };
    return { name: 'part 4', A: one, B: one, both: one };
  };
  it.each([
    [2.89, 2 / 512, 'better (+2.9 a site, p = 0.004)'],
    [-3, 0.04, 'worse (-3.0 a site, p = 0.040)'],
    [4, 0.05, 'no difference shown (+4.0 a site, p = 0.050)'],
    [-1.76, 0.0625, 'no difference shown (-1.8 a site, p = 0.062)'],
  ])('a mean of %d with p %d reads "%s"', (mean, p, want) => expect(verdictOf(gain(mean, p))).toBe(want));
});
