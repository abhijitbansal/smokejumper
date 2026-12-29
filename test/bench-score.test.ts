import { describe, expect, it } from 'vitest';
import { clarity, found, partOne, partFive, setup, totalOf, value, type Crawl, type Row } from '../bench/score';

const real = (defect: number, more: Partial<Row> = {}): Row => ({ site: 'alpha', label: 'real', defect, ...more });
const trivial = (defect: number): Row => ({ site: 'alpha', label: 'trivial', defect });

describe('partOne: findings are true (30)', () => {
  const crawl = (mustFix: Row[], advice: Row[]): Crawl => ({ mustFix, advice });

  it('weighs must fix with 0.7 and advice with 0.3', () => {
    // 1 of 2 and 1 of 4: 30 x (0.7 x 0.5 + 0.3 x 0.25)
    const result = partOne([crawl([real(1), trivial(2)], [real(3), trivial(4), trivial(5), { ...trivial(6), label: 'false' }])], false);
    expect(result.points).toBeCloseTo(12.75, 10);
    expect(result.crawls[0]!.advice).toEqual({ real: 1, trivial: 2, false: 1 });
  });
  it('is the mean of the crawls', () => {
    expect(partOne([crawl([real(1)], [real(2)]), crawl([trivial(1)], [real(2)])], false).points).toBeCloseTo((30 + 9) / 2, 10);
  });
  it('leaves an unverified row out of the count', () => {
    expect(partOne([crawl([real(1), { ...real(2), label: 'unverified' }], [real(3)])], false).points).toBe(30);
  });
  it('an empty list has nothing false in it', () => expect(partOne([crawl([], [])], false).points).toBe(30));
  it('counts a repeat of a defect as trivial when each counts once, per site and per list', () => {
    const rows = [real(1), real(1), real(1, { site: 'beta' })];
    const once = partOne([crawl(rows, [real(1)])], true).crawls[0]!;
    expect(once.mustFix).toEqual({ real: 2, trivial: 1, false: 0 });
    expect(once.advice).toEqual({ real: 1, trivial: 0, false: 0 });
    expect(partOne([crawl(rows, [real(1)])], false).crawls[0]!.mustFix).toEqual({ real: 3, trivial: 0, false: 0 });
  });
});

describe('found: real problems are found (20)', () => {
  const item = (list: 'A' | 'B', name: string, hit: boolean, severity: 'high' | 'low' = 'high') => ({ site: 'alpha', list, item: name, hit, severity });
  it('is 20 times the mean of the shares of both lists', () => {
    const result = found([item('A', '1', true), item('A', '2', false), item('B', '1', true)]);
    expect(result.points).toBe(15);
    expect(result.lists).toEqual({ A: [1, 2], B: [1, 1] });
  });
  it('gives the share of the items of medium or higher beside it', () => {
    expect(found([item('A', '1', true, 'low'), item('A', '2', false), item('B', '1', true)]).mediumUp).toEqual([1, 2]);
  });
  it('a site with an item in one list only is counted by that list', () => {
    expect(found([item('A', '1', true), item('A', '2', false)]).points).toBe(10);
    // a site whose listed problems are all fixed
    expect(found([]).points).toBe(0);
  });
});

describe('value: the AI review adds value (15)', () => {
  it('counts what is real and not said by a code check, and what an anomaly explains', () => {
    const ai = [real(1, { code: false }), real(2, { code: true }), trivial(3), { ...trivial(4), label: 'false' as const }];
    const anomalies = [real(5, { explained: true }), real(6, { explained: false })];
    expect(value(ai, anomalies, false)).toMatchObject({ points: 10 * (1 / 4) + 5 * (1 / 2), ai: [1, 4], anomalies: [1, 2], codeSaid: 1 });
  });
  it('leaves unverified rows out of the count', () => {
    expect(value([real(1), { ...real(2), label: 'unverified' }], [real(3, { explained: true })], false).points).toBe(15);
  });
  it('counting once, a first row that a code check had said uses the defect up', () => {
    const ai = [real(1, { code: true }), real(1, { code: false }), real(2, { code: false }), real(2, { code: false })];
    expect(value(ai, [], true).ai).toEqual([1, 4]);
    expect(value(ai, [], false).ai).toEqual([3, 4]);
  });
  // D650: a joined line is one finding, and never one that adds value
  it('counts several small findings of one line as one that adds nothing, and a false one of them by itself', () => {
    const small = (n: number, more: object = {}) => ({ ...real(n), line: 'crawl layout', ...more });
    expect(value([real(1), small(2), small(3), small(4, { label: 'trivial' })], [], false).ai).toEqual([1, 2]);
    expect(value([real(1), small(2), small(3, { label: 'false' })], [], false).ai).toEqual([1, 3]);
    expect(value([real(1), small(2, { label: 'false' })], [], false).ai).toEqual([1, 2]);
    expect(value([real(1), small(2), small(3, { line: 'crawl visual' }), small(4, { site: 'other' })], [], false).ai).toEqual([1, 4]);
  });
  it('nothing reported adds nothing', () => expect(value([], [], false).points).toBe(0));
});

describe('clarity: the next fix is clear (15)', () => {
  it('is the mean over the sites of the five answers', () => {
    expect(clarity([[3, 3, 3, 3, 3], [1, 1, 1, 1, 1]])).toEqual({ points: 10, questions: [2, 2, 2, 2, 2] });
  });
});

describe('partFive: runs finish and repeat (10)', () => {
  const run = (keys: string[], more = {}) => ({ keys, incomplete: 0, exitCode: 1, ...more });
  it('gives 10 when every crawl ends well and shows the same problems', () => {
    expect(partFive([{ site: 'alpha', crawls: [run(['a']), run(['a'])] }]).points).toBe(10);
  });
  it('two crawls without a problem are the same', () => {
    expect(partFive([{ site: 'alpha', crawls: [run([], { exitCode: 0 }), run([], { exitCode: 0 })] }]).points).toBe(10);
  });
  it('takes the shared part of the problems of both crawls', () => {
    expect(partFive([{ site: 'alpha', crawls: [run(['a', 'b', 'c']), run(['b', 'c', 'd'])] }]).points).toBe(7.5);
  });
  it.each([['an incomplete page', { incomplete: 1 }], ['exit code 2', { exitCode: 2 }]])('%s costs the site its share of the first five', (_, more) => {
    const sites = [{ site: 'alpha', crawls: [run([]), run([], more)] }, { site: 'beta', crawls: [run([]), run([])] }];
    expect(partFive(sites).points).toBe(7.5);
  });
  it('needs two crawls of each site', () => {
    expect(() => partFive([{ site: 'alpha', crawls: [run([])] }])).toThrow('alpha: 1 crawl, two are needed');
  });
});

describe('setup: setup is easy (10)', () => {
  const obstacles = [{ n: 1, name: 'one', weight: 3 }, { n: 2, name: 'two', weight: 1 }, { n: 3, name: 'three', weight: 2 }];
  const note = (id: string, obstacle: number[], kind: 'tool' | 'site' = 'tool') => ({ id, kind, obstacle });
  const sources = new Map([['S1', { site: 'alpha', variant: 'before' as const }], ['S2', { site: 'beta', variant: 'before' as const }], ['S3', { site: 'alpha', variant: 'after' as const }], ['S4', { site: 'alpha', variant: 'after2' as const }]]);

  it('takes 5/9 of the weight of each obstacle once, however many met it', () => {
    const result = setup({ notes: [note('S1', [1, 2]), note('S2', [1]), note('S3', [2]), note('S4', [])], obstacles }, sources);
    expect(result.before).toMatchObject({ weight: 4, points: 10 - (4 * 5) / 9 });
    expect(result.before!.met).toEqual([{ n: 1, name: 'one', weight: 3, sites: 2 }, { n: 2, name: 'two', weight: 1, sites: 1 }]);
    expect(result.after).toMatchObject({ weight: 1 });
  });
  it('never goes under 0, and gives the sum without that limit beside it', () => {
    const heavy = Array.from({ length: 9 }, (_, i) => ({ n: i, name: `o${i}`, weight: 3 }));
    const result = setup({ notes: [note('S1', heavy.map((o) => o.n))], obstacles: heavy }, sources);
    expect(result.before).toMatchObject({ points: 0, uncapped: -5 });
  });
  it('leaves out notes about the site or the agent’s own program', () => {
    expect(setup({ notes: [note('S1', [1], 'site')], obstacles }, sources).before).toMatchObject({ weight: 0, points: 10 });
  });
  it('an obstacle of the build before counts as not met again only when no run of the build after met it, its repeat included', () => {
    const result = setup({ notes: [note('S1', [1, 2, 3]), note('S3', [2]), note('S4', [3])], obstacles }, sources);
    expect(result.notMetAgain).toEqual({ of: 3, names: ['one'] });
    expect(result.metNewly).toEqual([]);
  });
  it('counts beside it only the obstacles that blocked somebody, at the same weights', () => {
    const judged = [{ ...obstacles[0]!, blocked: true }, { ...obstacles[1]!, blocked: false }, { ...obstacles[2]!, blocked: true }];
    const result = setup({ notes: [note('S1', [1, 2]), note('S3', [2])], obstacles: judged }, sources);
    expect(result.before).toMatchObject({ weight: 4, blocking: { points: 10 - (3 * 5) / 9, names: ['one'] } });
    expect(result.after).toMatchObject({ weight: 1, blocking: { points: 10, names: [] } });
  });
  it('never gives blocking obstacles a figure under 0', () => {
    const heavy = Array.from({ length: 9 }, (_, i) => ({ n: i, name: `o${i}`, weight: 3, blocked: true }));
    expect(setup({ notes: [note('S1', heavy.map((o) => o.n))], obstacles: heavy }, sources).before!.blocking!.points).toBe(0);
  });
  it('has no such figure for labels that do not say who was blocked', () => {
    expect(setup({ notes: [note('S1', [1])], obstacles }, sources).before).not.toHaveProperty('blocking');
  });
  it('names what only the build after met', () => {
    expect(setup({ notes: [note('S1', [1]), note('S3', [3])], obstacles }, sources).metNewly).toEqual(['three']);
  });
});

describe('totalOf', () => {
  it('adds the parts as they are printed, so that a reader can add them up', () => {
    // 1.04 six times is 6.24, but six times the printed 1.0 is 6.0
    expect(totalOf([1.04, 1.04, 1.04, 1.04, 1.04, 1.04])).toBe('6.0');
  });
});
