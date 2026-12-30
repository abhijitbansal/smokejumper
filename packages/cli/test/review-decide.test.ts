import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { mergeAnswers } from '../src/commands/review-merge';
import { gatingFinding, pg, project, report, review } from './review-shared';

// The agent that reviews reads every answer file, so it can say which findings are one and which are none. The tool only
// carries that out: it joins nothing more by itself.

const finding = (over: Record<string, unknown> = {}) => ({ route: '/a', viewport: 375, category: 'layout', severity: 'low', confidence: 'high', title: 'The price is cut', detail: 'The price ends early.', evidence: 'e', loss: 'l', ...over });
const part = (file: string, rest: Record<string, unknown>) => ({ file, rest: { reviewer: {}, findings: [], ...rest }, specUpdates: undefined });
const merge = (...parts: ReturnType<typeof part>[]) =>
  mergeAnswers(parts, { context: { routes: ['/a', '/b', '/c'], widths: [375, 1440], invariants: [] }, refreshable: [], judgeOnly: false, codeFindings: [], known: [] });
const findingsOf = (result: ReturnType<typeof merge>) => (result.ok ? result.answer.findings : result.errors);

const PRICE = finding();
const TOTAL = finding({ route: '/b', severity: 'high', title: 'Totals do not fit', detail: 'The total runs out of its box.' });
const OTHER = finding({ route: '/c', title: 'The menu is empty', detail: 'No entry is shown.' });

describe('`same` of an answer', () => {
  it('makes one finding of those it lists: the first leads, with the highest level, every page and every text', () => {
    const result = merge(part('answer.json', { same: [['one.json#0', 'two.json#0']] }), part('one.json', { findings: [PRICE] }), part('two.json', { findings: [TOTAL, OTHER] }));
    expect(findingsOf(result)).toEqual([
      expect.objectContaining({ route: '/a', title: 'The price is cut', severity: 'high', alsoOn: ['/b'], detail: 'The price ends early. On /b: The total runs out of its box.' }),
      expect.objectContaining({ route: '/c', title: 'The menu is empty', severity: 'low' }),
    ]);
  });

  it('leaves the findings apart without it (control)', () => {
    expect(findingsOf(merge(part('one.json', { findings: [PRICE] }), part('two.json', { findings: [TOTAL, OTHER] })))).toHaveLength(3);
  });

  it('joins findings of one file, also when it is the only one', () => {
    expect(findingsOf(merge(part('answer.json', { findings: [PRICE, OTHER, TOTAL], same: [['answer.json#2', 'answer.json#0']] })))).toEqual([
      expect.objectContaining({ title: 'The menu is empty' }),
      expect.objectContaining({ title: 'Totals do not fit', alsoOn: ['/a'] }),
    ]);
  });

  it('keeps the page and the title of the others when the texts do not fit in one', () => {
    const long = (route: string) => finding({ route, title: `Title of ${route}`, detail: `${route} ${'x'.repeat(600)}` });
    const result = merge(part('answer.json', { findings: [long('/a'), long('/b')], same: [['answer.json#0', 'answer.json#1']] }));
    expect(findingsOf(result)).toEqual([expect.objectContaining({ title: 'Title of /a', alsoOn: ['/b'], detail: `/a ${'x'.repeat(600)}. On /b: Title of /b` })]);
    expect(result.ok && result.decided?.joins.map((j) => [j.into.title, j.members.length, j.shortened.map((s) => [s.index, s.kept])])).toEqual([['Title of /a', 2, [[1, ['page', 'title', 'evidence']]]]]);
  });
});

describe('the widths of findings that `same` joins', () => {
  const at = (viewport: number | undefined, detail: string) => finding({ viewport, detail });
  const joined = (...members: ReturnType<typeof finding>[]) => {
    const result = merge(part('answer.json', { findings: members, same: [members.map((_, i) => `answer.json#${i}`)] }));
    return result.ok ? result.answer.findings[0] : result.errors;
  };

  it('are none when they are all of the run', () => {
    expect(joined(at(375, 'Cut.'), at(1440, 'Cut.'))).not.toHaveProperty('viewport');
  });

  it('are named in the detail when they are some of the run', () => {
    const result = mergeAnswers([part('answer.json', { findings: [at(375, 'Cut.'), at(768, 'Cut.')], same: [['answer.json#0', 'answer.json#1']] })], {
      context: { routes: ['/a'], widths: [375, 768, 1440], invariants: [] }, refreshable: [], judgeOnly: false, codeFindings: [], known: [],
    });
    expect(findingsOf(result)).toEqual([expect.objectContaining({ viewport: 375, detail: 'Cut. Seen at 375 and 768 px.' })]);
  });

  it('stay when all have the same one (control)', () => {
    expect(joined(at(375, 'Cut.'), at(375, 'Cut.'))).toMatchObject({ viewport: 375, detail: 'Cut.' });
  });
});

const wrong = (ref: string, checked = 'w') => ({ finding: ref, kind: 'wrong', checked });
const repeat = (ref: string, of: string) => ({ finding: ref, kind: 'repeat', of });
/** A finding of the code checks of the run, on a route no finding of these tests has. */
const CODE = { ...gatingFinding(), route: '/c' };
const withCode = (...parts: ReturnType<typeof part>[]) => withFindings([CODE], ...parts);
const withFindings = (codeFindings: Finding[], ...parts: ReturnType<typeof part>[]) =>
  mergeAnswers(parts, { context: { routes: ['/a', '/b', '/c'], widths: [375, 1440], invariants: [] }, refreshable: [], judgeOnly: false, codeFindings, known: [] });

describe('`leaveOut` of a finding that is wrong', () => {
  it('leaves the finding out and says which, and what was checked', () => {
    const result = merge(part('answer.json', { leaveOut: [wrong('one.json#1', 'the menu opens on hover')] }), part('one.json', { findings: [PRICE, OTHER] }));
    expect(findingsOf(result)).toEqual([expect.objectContaining({ title: 'The price is cut' })]);
    expect(result.ok && result.decided?.leftOut.map((l) => [l.file, l.index, l.finding.title, l])).toEqual([
      ['one.json', 1, 'The menu is empty', expect.objectContaining({ kind: 'wrong', checked: 'the menu opens on hover' })],
    ]);
  });
});

describe('`leaveOut` of a finding that repeats another', () => {
  const titles = (result: ReturnType<typeof merge>) => (result.ok ? result.answer.findings.map((f) => f.title) : result.errors);

  it('leaves it out, and the repeated one gets its page and its level, and none of its words', () => {
    const result = merge(part('answer.json', { leaveOut: [repeat('one.json#1', 'one.json#0')] }), part('one.json', { findings: [PRICE, TOTAL] }));
    expect(findingsOf(result)).toEqual([{ ...PRICE, severity: 'high', alsoOn: ['/b'], detail: 'The price ends early. Also on: /b.' }]);
  });

  it('changes nothing of the repeated one when it is on the same page at the same width', () => {
    const again = finding({ title: 'The price has no end', detail: 'Its last digit is missing.' });
    const result = merge(part('answer.json', { leaveOut: [repeat('one.json#1', 'one.json#0')] }), part('one.json', { findings: [PRICE, again] }));
    expect(findingsOf(result)).toEqual([PRICE]);
  });

  it('gives the repeated one no width when the two were seen at all of the run', () => {
    const wide = finding({ viewport: 1440, title: 'The price has no end' });
    const result = merge(part('answer.json', { leaveOut: [repeat('one.json#1', 'one.json#0')] }), part('one.json', { findings: [PRICE, wide] }));
    const { viewport: _viewport, ...everywhere } = PRICE;
    expect(findingsOf(result)).toEqual([everywhere]);
  });

  it('may repeat a finding of the code checks', () => {
    const result = withCode(part('answer.json', { leaveOut: [repeat('one.json#1', CODE.id)] }), part('one.json', { findings: [PRICE, OTHER] }));
    expect(titles(result)).toEqual(['The price is cut']);
  });

  it('may repeat a finding of the code checks of another page when that check found the same on its own page too', () => {
    const elsewhere = { ...CODE, id: 'e'.repeat(12), route: '/a' };
    const result = withFindings([elsewhere, CODE], part('answer.json', { leaveOut: [repeat('one.json#1', elsewhere.id)] }), part('one.json', { findings: [PRICE, OTHER] }));
    expect(titles(result)).toEqual(['The price is cut']);
  });

  // else the problem would be told nowhere: a code finding takes over no page from what repeats it
  it.each<[string, Finding, string]>([
    ['is of another page', { ...CODE, route: '/a' }, 'is a finding of /a, and the code checks found nothing like it on /c; keep the finding'],
    ['is suppressed', { ...CODE, status: 'suppressed' }, 'is a suppressed finding, so the problem would be told nowhere; keep the finding'],
  ])('may not repeat a finding of the code checks that %s', (_name, code, why) => {
    const entries = { leaveOut: [repeat('one.json#1', code.id)] };
    expect(titles(withFindings([code], part('answer.json', entries), part('one.json', { findings: [PRICE, OTHER] })))).toEqual([`answer.json: leaveOut[0].of: "${code.id}" ${why}`]);
  });

  it('may repeat one that is itself a repeat, when the last one stays', () => {
    const result = merge(part('answer.json', { leaveOut: [repeat('one.json#0', 'one.json#1'), repeat('one.json#1', 'one.json#2')] }), part('one.json', { findings: [PRICE, TOTAL, OTHER] }));
    expect(findingsOf(result)).toEqual([expect.objectContaining({ title: 'The menu is empty', severity: 'high', alsoOn: ['/a', '/b'] })]);
  });

  it('gives the page to the finding that stands for the repeated one after `same`', () => {
    const result = merge(part('answer.json', { same: [['one.json#0', 'one.json#1']], leaveOut: [repeat('one.json#2', 'one.json#1')] }), part('one.json', { findings: [PRICE, TOTAL, OTHER] }));
    expect(findingsOf(result)).toEqual([expect.objectContaining({ title: 'The price is cut', alsoOn: ['/b', '/c'] })]);
  });
});

describe('a `leaveOut` entry that is neither kind refuses the answer and shows both forms', () => {
  const FORM =
    'an entry is {"finding": "<file>#<n>", "kind": "wrong", "checked": "<what you looked at and what it shows, at most 300 characters>"} or {"finding": "<file>#<n>", "kind": "repeat", "of": "<file>#<n> or the id of a finding of the code checks"}; for a finding the pack lists as already reported by an earlier run, "of" is {"route": "<route>", "title": "<title>"}; nothing else leaves a finding out: a small one that is true stays, with "severity": "low"';
  const one = part('one.json', { findings: [PRICE, TOTAL] });

  it.each<[string, Record<string, unknown>]>([
    ['a reason alone', { finding: 'one.json#0', why: 'taste' }],
    ['another kind', { finding: 'one.json#0', kind: 'minor', checked: 'x' }],
    ['wrong with nothing checked', { finding: 'one.json#0', kind: 'wrong' }],
    ['wrong with only spaces', { finding: 'one.json#0', kind: 'wrong', checked: '   ' }],
    ['a repeat of nothing named', { finding: 'one.json#0', kind: 'repeat' }],
  ])('%s', (_name, entry) => {
    expect(findingsOf(merge(part('answer.json', { leaveOut: [entry] }), one))).toEqual([`answer.json: leaveOut[0]: ${FORM}`]);
  });

  it('one line per entry, however much is wrong with it', () => {
    const result = merge(part('answer.json', { leaveOut: [{ finding: 'one.json#0', why: 'taste' }, wrong('one.json#1'), { finding: 'one.json#1' }] }), one);
    expect(findingsOf(result)).toEqual([`answer.json: leaveOut[0]: ${FORM}`, `answer.json: leaveOut[2]: ${FORM}`]);
  });
});

describe('a `repeat` must point at a finding that stays', () => {
  const sizes = '(answer.json 0, one.json 3; the first finding of a file is #0)';
  const one = part('one.json', { findings: [PRICE, TOTAL, OTHER] });

  it.each<[string, unknown[], string]>([
    ['a place no file has', [repeat('one.json#0', 'one.json#9')], `"one.json#9" is no finding of these files ${sizes}`],
    ['an id the run has not', [repeat('one.json#0', '0123456789ab')], '"0123456789ab" is no finding of the code checks in this run; without this entry, `--check` prints their ids'],
    ['itself', [repeat('one.json#0', 'one.json#0')], '"one.json#0" is left out too; name a finding that stays'],
    ['one that repeats it', [repeat('one.json#0', 'one.json#1'), repeat('one.json#1', 'one.json#0')], '"one.json#1" is left out too; name a finding that stays'],
    ['one that is left out as wrong', [repeat('one.json#0', 'one.json#1'), wrong('one.json#1')], '"one.json#1" is left out too; name a finding that stays'],
  ])('not %s', (_name, leaveOut, error) => {
    expect((findingsOf(withCode(part('answer.json', { leaveOut }), one)) as string[])[0]).toBe(`answer.json: leaveOut[0].of: ${error}`);
  });
});

describe('a repeat found by the tool after a decision', () => {
  it('is named by its place in the file as written', () => {
    const result = merge(
      part('one.json', { findings: [OTHER, PRICE] }),
      part('two.json', { findings: [TOTAL, PRICE] }),
      part('answer.json', { leaveOut: [wrong('one.json#0'), wrong('two.json#0')] }),
    );
    expect(result.dropped?.map((d) => [d.file, d.index, d.of?.file, d.of?.index])).toEqual([['two.json', 1, 'one.json', 1]]);
  });
});

describe('a decision that names no finding, or one twice, is refused', () => {
  it.each([[{ same: [['answer.json#0', 'visual-answer-1.json#0']] }], [{ leaveOut: [wrong('answer.json#0')] }]])('one of a picture job, which may not decide: %j', (rest) => {
    const result = merge(part('answer.json', { findings: [PRICE] }), part('visual-answer-1.json', { findings: [TOTAL], ...rest }));
    expect(findingsOf(result)).toEqual([`visual-answer-1.json: ${Object.keys(rest)[0]}: only the file of the whole review may decide about findings; put it into answer.json`]);
  });

  const one = part('one.json', { findings: [PRICE, TOTAL] });
  it.each([
    ['a file that is not there', { same: [['one.json#0', 'three.json#0']] }, 'answer.json: same[0][1]: "three.json#0" is no finding of these files (answer.json 0, one.json 2; the first finding of a file is #0)'],
    ['a number too high', { leaveOut: [wrong('one.json#2')] },'answer.json: leaveOut[0].finding: "one.json#2" is no finding of these files (answer.json 0, one.json 2; the first finding of a file is #0)'],
    ['two groups', { same: [['one.json#0', 'one.json#1'], ['one.json#1', 'one.json#0']] }, 'answer.json: same[1][0]: "one.json#1" is named a second time; name a finding once'],
    ['a group and the list of those left out', { same: [['one.json#0', 'one.json#1']], leaveOut: [wrong('one.json#0')] }, 'answer.json: leaveOut[0].finding: "one.json#0" is named a second time; name a finding once'],
  ])('%s', (_name, rest, error) => {
    expect((findingsOf(merge(part('answer.json', rest), one)) as string[])[0]).toBe(error);
  });

  it('a file name that two of the files have', () => {
    expect(findingsOf(merge(part('x/one.json', { findings: [PRICE], same: [['one.json#0', 'two.json#0']] }), part('y/one.json', { findings: [OTHER] }), part('two.json', { findings: [TOTAL] })))).toEqual([
      'one.json: same[0][0]: "one.json#0" could be of 2 files with this name; rename one',
    ]);
  });
});

describe('review --ingest --check', () => {
  async function run(codeFindings = [] as ReturnType<typeof gatingFinding>[]) {
    const p = await project(report([pg('/pricing', 375), pg('/pricing', 1440), pg('/about', 375), pg('/about', 1440)], codeFindings));
    expect((await review(p.cwd, [p.dir])).code).toBe(0);
    await mkdir(join(p.dir, 'review'), { recursive: true });
    const write = async (name: string, rest: Record<string, unknown>): Promise<string> => {
      const file = join(p.dir, 'review', name);
      await writeFile(file, JSON.stringify({ reviewer: {}, findings: [], ...rest }));
      return file;
    };
    return { ...p, write, stored: () => readFile(join(p.dir, 'report.json'), 'utf8') };
  }
  const on = (route: string, title: string, detail: string) => finding({ route, title, detail });

  it('names each finding, the likely repeats and the count, and writes nothing', async () => {
    const r = await run();
    const first = await r.write('answer.json', { findings: [on('/pricing', 'The footer links touch each other', 'No room.'), on('/about', 'The page has no heading', 'It starts with text.')] });
    const second = await r.write('visual-answer-1.json', { findings: [on('/about', 'Footer links touch each other on phones', 'Hard to tap.')] });
    const before = await r.stored();
    const { code, stdout, stderr } = await review(r.cwd, [r.dir, '--ingest', first, '--ingest', second, '--check']);
    expect([code, stderr]).toEqual([0, '']);
    expect(stdout.split('\n')).toEqual([
      'answer.json#0  low  /pricing  The footer links touch each other',
      'answer.json#1  low  /about  The page has no heading',
      'visual-answer-1.json#0  low  /about  Footer links touch each other on phones',
      '',
      'may be one problem: answer.json#0, visual-answer-1.json#0',
      '',
      'answer.json: 2 findings (2 low); names no model',
      'visual-answer-1.json: 1 finding (1 low); names no model',
      '3 findings of severity low are not sorted: name those that only look less tidy in "small" of answer.json, as pack.md says, or write "small": []',
      'no summary yet: when the findings are settled, add "summary" to answer.json, 3 to 5 bullets that name findings of these lists',
      'the files are valid: 3 findings would be attached; nothing was written',
      '',
    ]);
    expect(await r.stored()).toBe(before);
  });

  it.each([
    ['one quoted text and a word about the fault', ['The Case Studies link goes nowhere', 'Dead link in the list of resources'], 'Case Studies', true],
    ['one quoted text and nothing else in common', ['The Home link points elsewhere', 'Home is marked as current'], 'Home', false],
    ['one quoted text, two faults', ['Lines are indented', 'A chat button lies over the text'], 'Feedback', false],
    ['titles alike but of two parts of the page', ['The header links are too small', 'The footer links are too small'], 'Shop', false],
  ])('suggests one problem only with more than a text in common: %s', async (_name, [one, two], quoted, isPair) => {
    const r = await run();
    const file = await r.write('answer.json', { findings: [on('/pricing', one as string, `The words "${quoted}".`), on('/about', two as string, `See "${quoted}".`)] });
    const { stdout } = await review(r.cwd, [r.dir, '--ingest', file, '--check']);
    expect(stdout.includes('may be one problem: answer.json#0, answer.json#1')).toBe(isPair);
  });

  it('says which findings of a join were shortened when the words of all do not fit', async () => {
    const r = await run();
    const file = await r.write('answer.json', {
      findings: [on('/pricing', 'One', 'a'.repeat(700)), on('/about', 'Two', 'b'.repeat(700))],
      same: [['answer.json#0', 'answer.json#1']],
    });
    const { stderr } = await review(r.cwd, [r.dir, '--ingest', file, '--check']);
    expect(stderr).toContain('; shortened to fit: answer.json#1 (its page, title and evidence are kept); the answer files hold the rest\n');
  });

  it('says for each repeat what it repeats', async () => {
    const r = await run([gatingFinding()]);
    const file = await r.write('answer.json', {
      findings: [on('/pricing', 'One', 'd1'), on('/about', 'Two', 'd2'), on('/pricing', 'Three', 'd3')],
      leaveOut: [repeat('answer.json#1', 'answer.json#0'), repeat('answer.json#2', gatingFinding().id)],
    });
    const { code, stderr } = await review(r.cwd, [r.dir, '--ingest', file]);
    expect(code).toBe(0);
    expect(stderr).toBe(
      `left out answer.json findings[1] "Two" (/about): repeats answer.json#0\nleft out answer.json findings[2] "Three" (/pricing): repeats the code finding ${gatingFinding().id}\n`,
    );
  });

  it('exits 2 with the errors of an ingest, and writes nothing', async () => {
    const r = await run();
    const file = await r.write('answer.json', { findings: [on('/gone', 't', 'd')] });
    const before = await r.stored();
    const { code, stderr } = await review(r.cwd, [r.dir, '--ingest', file, '--check']);
    expect(code).toBe(2);
    expect(stderr).toContain('findings[0].route: "/gone" is not a route of this run');
    expect(await r.stored()).toBe(before);
  });

  it('exits 2 without --ingest', async () => {
    const r = await run();
    const { code, stderr } = await review(r.cwd, [r.dir, '--check']);
    expect([code, stderr]).toEqual([2, 'error: --check needs --ingest <file>: it checks answer files\n']);
  });

  it('is what the ingest then does, and the ingest says what was decided', async () => {
    const r = await run();
    const file = await r.write('answer.json', {
      findings: [on('/pricing', 'One', 'd1'), on('/about', 'Two', 'd2'), on('/about', 'Three', 'd3')],
      same: [['answer.json#0', 'answer.json#1']],
      leaveOut: [wrong('answer.json#2', 'it is meant so')],
    });
    const check = await review(r.cwd, [r.dir, '--ingest', file, '--check']);
    expect(check.stdout).toContain('the files are valid: 1 finding would be attached; nothing was written');
    const { code, stderr } = await review(r.cwd, [r.dir, '--ingest', file]);
    expect(code).toBe(0);
    expect(stderr).toBe(`joined 2 findings into "One" (/pricing), as ${basename(file)} says: also on /about; of ${basename(file)}#0 "One", ${basename(file)}#1 "Two"\nleft out ${basename(file)} findings[2] "Three" (/about): wrong; checked: it is meant so\n`);
    const stored = JSON.parse(await r.stored()).review;
    expect(stored.findings.map((f: { title: string }) => f.title)).toEqual(['One']);
    expect(Object.keys(stored)).not.toEqual(expect.arrayContaining(['same']));
  });
});
