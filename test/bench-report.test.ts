import { describe, expect, it } from 'vitest';
import { crawlOf, ideasOf, problemsIn, sampleOf, type Report } from '../bench/report';

const finding = (groupKey: string, more: object = {}) => ({ groupKey, source: 'a11y', message: `message of ${groupKey}`, status: 'new', gating: false, route: '/', ...more });
const report = (findings: object[], more: object = {}): Report => ({ findings, pages: [{}], summary: { exitCode: 0 }, ...more }) as unknown as Report;

describe('problemsIn', () => {
  it('groups the findings by their key in file order, without the suppressed ones', () => {
    const problems = problemsIn(report([finding('b'), finding('a'), finding('b', { route: '/2' }), finding('c', { status: 'suppressed' })]));
    expect([...problems].map(([key, findings]) => [key, findings.length])).toEqual([['b', 2], ['a', 1]]);
  });
});

describe('sampleOf: the drawn advice', () => {
  const keys = (findings: object[]) => sampleOf(problemsIn(report(findings)));
  it('takes the first of each check, then the first of each further rule, in file order, and never a must-fix problem', () => {
    const rule = (ruleId: string) => ({ details: { ruleId } });
    expect(
      keys([
        finding('must', { gating: true, source: 'links' }),
        finding('a1', rule('r1')),
        finding('a1-again', rule('r1')),
        finding('a2', rule('r2')),
        finding('p1', { source: 'perf', details: { kind: 'slow' } }),
        finding('a3', rule('r3')),
      ]),
    ).toEqual(['a1', 'p1', 'a2', 'a3']);
  });
  it('takes the start of the message as the rule when a check names none', () => {
    const long = 'x'.repeat(40);
    expect(keys([finding('1', { message: `${long}1` }), finding('2', { message: `${long}2` }), finding('3', { message: 'other' })])).toEqual(['1', '3']);
  });
  it('stops at 10', () => {
    expect(keys(Array.from({ length: 12 }, (_, i) => finding(`k${i}`, { source: `check${i}` })))).toHaveLength(10);
  });
  it('a problem of which one finding fails the run is must fix', () => {
    expect(keys([finding('a'), finding('a', { gating: true })])).toEqual([]);
  });
});

describe('ideasOf: the usability ideas of the AI review', () => {
  const idea = { title: 'Name the button', page: '/about', evidence: 'the button says Go', suggestion: 'say what it sends' };
  const reviewed = (ideas: unknown) => report([], { review: { findings: [], ideas } });
  it('takes title, page, evidence and suggestion of each, and nothing else', () => {
    expect(ideasOf(reviewed([{ ...idea, id: 'u1', run: 'x' }]))).toStrictEqual([idea]);
  });
  it('a report without ideas, or without a review, has none', () => {
    expect([ideasOf(report([], { review: { findings: [] } })), ideasOf(report([])), ideasOf(reviewed([]))]).toEqual([[], [], []]);
  });
  it.each<[string, unknown]>([['a list', { '/': [idea] }], ['ideas with a title', [{ name: 'x' }]], ['ideas with a title', [null]]])('stops when they are not %s, so that none is lost unseen', (_, ideas) => {
    expect(() => ideasOf(reviewed(ideas))).toThrow('the usability ideas of a report are a list, each with a title');
  });
});

describe('crawlOf', () => {
  it('gives what counts, the problems that fail the run and how the run ended', () => {
    const crawl = crawlOf(report([finding('m', { gating: true }), finding('a'), finding('a-again')], { pages: [{ incomplete: true }, {}, { status: 429 }, { status: 403, incomplete: true }, { status: 404 }], summary: { exitCode: 1 } }));
    // the two pieces of advice have other messages, so both are drawn
    expect([...crawl.counted]).toEqual([['m', true], ['a', false], ['a-again', false]]);
    expect(crawl.end).toEqual({ keys: ['m'], incomplete: 3, exitCode: 1 });
  });
  it('reads the exit code of an older report from its stats', () => {
    expect(crawlOf({ findings: [], pages: [], summary: {}, stats: { exitCode: 2 } } as unknown as Report).end.exitCode).toBe(2);
  });
  it('refuses a report without an exit code', () => {
    expect(() => crawlOf({ findings: [], pages: [] } as unknown as Report)).toThrow('the report names no exit code');
  });
});
