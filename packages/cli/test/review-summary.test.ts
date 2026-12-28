import { describe, expect, it } from 'vitest';
import type { Finding } from '@smokejumper/core';
import { numberProblems } from '../src/commands/review-summary-numbers';
import { mergeAnswers } from '../src/commands/review-merge';
import { gatingFinding } from './review-shared';

// The summary of an answer (D541): each bullet names findings that exist and counts them right, whatever was joined or left out.

const ID = { cart: 'aaaaaaaaaaa1', price: 'aaaaaaaaaaa2', link: 'aaaaaaaaaaa3', ignored: 'aaaaaaaaaaa4' };
const code = (id: string, over: Partial<Finding> = {}): Finding => ({ ...gatingFinding(), id, fingerprint: id.padEnd(64, '0'), groupKey: id, source: 'console', route: '/a', url: 'http://localhost:3100/a', message: `message of ${id}`, gating: false, severity: 'medium', status: 'new', viewports: [375, 1440], details: {}, ...over });
const MUST = code(ID.cart, { gating: true, severity: 'high', route: '/cart', message: 'The cart answered 503 after 1200 ms' });
const CODE = [MUST, code(ID.price), code(ID.link, { route: '/b' }), code(ID.ignored, { status: 'suppressed' })];

const ai = (title: string, over: Record<string, unknown> = {}) => ({ route: '/a', category: 'layout', severity: 'low', confidence: 'high', title, detail: `Detail of ${title}.`, evidence: 'e', ...over });
const MENU = ai('The menu is empty');
const TOTAL = ai('Totals do not fit', { route: '/b' });
const part = (file: string, rest: Record<string, unknown>) => ({ file, rest: { reviewer: {}, findings: [] as unknown[], ...rest }, specUpdates: undefined });
const bullet = (text: string, ...findings: string[]) => ({ text, findings });
const FIRST = bullet('Fix the cart first.', ID.cart);
const REST = [bullet('A price is wrong.', ID.price), bullet('A link is dead.', ID.link)];

const merge = (parts: ReturnType<typeof part>[], codeFindings: Finding[] = CODE, judgeOnly = false) =>
  mergeAnswers(parts, { context: { routes: ['/a', '/b', '/c', '/cart'], widths: [375, 1440], invariants: [] }, refreshable: [], judgeOnly, codeFindings, known: [] });
const errorsOf = (summary: unknown, rest: Record<string, unknown> = {}, codeFindings: Finding[] = CODE): string[] => {
  const result = merge([part('answer.json', { findings: [MENU, TOTAL], summary, ...rest })], codeFindings);
  return result.ok ? [] : result.errors;
};
/** The errors when the second of three bullets has this text and these names. */
const second = (text: string, ...findings: string[]): string[] => errorsOf([FIRST, bullet(text, ...findings), REST[1]!]);

describe('a summary that is taken', () => {
  it('holds the ids of the code findings and the places of the AI findings', () => {
    const result = merge([part('answer.json', { findings: [MENU, TOTAL], summary: [FIRST, bullet('Two problems on two pages.', 'answer.json#1', ID.price), REST[1]!] })]);
    expect(result.ok && result.summary).toEqual([
      { text: 'Fix the cart first.', findings: [ID.cart], review: [] },
      { text: 'Two problems on two pages.', findings: [ID.price], review: [1] },
      { text: 'A link is dead.', findings: [ID.link], review: [] },
    ]);
  });

  it('is none when the answer has none, or an empty list', () => {
    for (const rest of [{}, { summary: [] }]) {
      const result = merge([part('answer.json', { findings: [MENU], ...rest })]);
      expect(result.ok && 'summary' in result).toBe(false);
    }
  });

  it('is not part of the answer that is stored', () => {
    const result = merge([part('answer.json', { findings: [MENU], summary: [FIRST, ...REST] })]);
    expect(result.ok && 'summary' in result.answer).toBe(false);
  });
});

describe('a name in a summary follows its finding', () => {
  const placesOf = (parts: ReturnType<typeof part>[]): number[] | string[] => {
    const result = merge(parts);
    return result.ok ? (result.summary?.[1]?.review ?? []) : result.errors;
  };
  const naming = (...refs: string[]) => [FIRST, bullet('This one.', ...refs), REST[1]!];

  it('through `same`, to the one that stands for it', () => {
    expect(placesOf([
      part('answer.json', { findings: [ai('Other', { route: '/c' }), MENU], same: [['answer.json#1', 'visual-answer-1.json#0']], summary: naming('visual-answer-1.json#0') }),
      part('visual-answer-1.json', { findings: [ai('No entry in the navigation', { loss: 'l' })] }),
    ])).toEqual([1]);
  });

  it('through `leaveOut` of one before it', () => {
    expect(placesOf([part('answer.json', { findings: [MENU, TOTAL], leaveOut: [{ finding: 'answer.json#0', kind: 'wrong', checked: 'w' }], summary: naming('answer.json#1') })])).toEqual([0]);
  });

  it('through a `repeat` of `leaveOut`, to the finding it repeats', () => {
    const leaveOut = [{ finding: 'answer.json#1', kind: 'repeat', of: 'answer.json#0' }];
    expect(placesOf([part('answer.json', { findings: [MENU, TOTAL], leaveOut, summary: naming('answer.json#1') })])).toEqual([0]);
  });

  it('refuses the name of a repeat of a code finding, and gives the id of that one', () => {
    const leaveOut = [{ finding: 'answer.json#0', kind: 'repeat', of: ID.price }];
    expect(placesOf([part('answer.json', { findings: [MENU, TOTAL], leaveOut, summary: naming('answer.json#0') })])).toEqual([
      `answer.json: summary[1].findings[0]: "answer.json#0" repeats a code check; name ${ID.price}`,
    ]);
  });

  it('through the join of one fault on several pages', () => {
    expect(placesOf([part('answer.json', { findings: [TOTAL, ai('The footer logo is stretched', { route: '/b' }), ai('The footer logo is stretched', { route: '/a' })], summary: naming('answer.json#1') })])).toEqual([1]);
  });

  it('through the drop of a repeat, to the finding it repeats', () => {
    const repeat = ai('The menu is empty', { loss: 'l' });
    const result = merge([part('answer.json', { findings: [TOTAL, MENU], summary: naming('visual-answer-1.json#0') }), part('visual-answer-1.json', { findings: [repeat] })]);
    // the control: it was dropped, not kept beside the other
    expect(result.dropped?.map((d) => `${d.file}#${d.index}`)).toEqual(['visual-answer-1.json#0']);
    expect(result.ok && result.summary?.[1]?.review).toEqual([1]);
  });

  it('once, when two names mean one finding', () => {
    expect(placesOf([part('answer.json', { findings: [MENU, TOTAL], same: [['answer.json#0', 'answer.json#1']], summary: naming('answer.json#0', 'answer.json#1') })])).toEqual([0]);
  });
});

describe('a summary that names what is not there is refused', () => {
  it.each<[string, string, string]>([
    ['an id of no finding', 'bbbbbbbbbbb1', 'is no finding of the code checks in this run; without the summary, `--check` prints their ids'],
    ['an ignored finding', ID.ignored, 'is ignored in this report; name another finding'],
    ['a place past the end', 'answer.json#2', 'is no finding of these files (answer.json 2; the first finding of a file is #0)'],
    ['a file that was not given', 'other.json#0', 'is no finding of these files (answer.json 2; the first finding of a file is #0)'],
  ])('%s', (_name, ref, why) => {
    expect(second('This one.', ref)).toEqual([`answer.json: summary[1].findings[0]: "${ref}" ${why}`]);
  });

  it('a page that is not in the run and in none of the findings it names, and says which bullet', () => {
    expect(second('The checkout at /checkout shows a wrong price.', ID.price)).toEqual([
      'answer.json: summary[1].text: "/checkout" is no page of this run and stands in no finding this bullet names; write the page as that finding does, or leave it out',
    ]);
    // the control: a page of the run
    expect(second('The page /cart shows a wrong price.', ID.price)).toEqual([]);
  });

  it('a count of problems under another word for them', () => {
    expect(second('Four bugs block the sale.', ID.price)).toEqual(['answer.json: summary[1].text: "Four bugs": this bullet names 1 problem']);
    expect(second('2 defects here.', ID.price)).toEqual(['answer.json: summary[1].text: "2 defects": this bullet names 1 problem']);
  });

  it('a finding that was left out', () => {
    expect(errorsOf([FIRST, bullet('The menu.', 'answer.json#0'), REST[1]!], { leaveOut: [{ finding: 'answer.json#0', kind: 'wrong', checked: 'opens on hover' }] })).toEqual(['answer.json: summary[1].findings[0]: "answer.json#0" was left out as wrong: opens on hover; name another finding']);
  });

  it('a finding that a code check already has, with the name of that one', () => {
    const scrolls = code(ID.price, { source: 'overflow', message: 'Page scrolls sideways: div.wide extends past the right edge', viewports: [375, 1440] });
    const errors = errorsOf([FIRST, bullet('It scrolls.', 'answer.json#0'), REST[1]!], { findings: [ai('The page scrolls sideways', { detail: 'The page scrolls sideways.' })] }, [MUST, scrolls, CODE[2]!]);
    expect(errors).toEqual([`answer.json: summary[1].findings[0]: "answer.json#0" repeats a code check; name ${ID.price}`]);
  });

  it('a file name that two files have', () => {
    const file = part('a.json', { findings: [MENU] });
    const result = merge([part('answer.json', { findings: [], summary: [FIRST, bullet('x', 'a.json#0'), REST[1]!] }), file, { ...file, file: '/other/a.json', rest: { ...file.rest, findings: [TOTAL] } }]);
    expect(result.ok ? [] : result.errors).toEqual(['answer.json: summary[1].findings[0]: "a.json#0" could be of 2 files with this name; rename one']);
  });
});

describe('how many bullets', () => {
  const few = (n: number) => CODE.slice(0, n);
  it.each<[string, unknown[], Finding[], string[]]>([
    ['two of three problems', [FIRST, REST[0]], few(3), ['answer.json: summary: 2 bullets, and this run needs 3 to 5']],
    ['one of two', [FIRST], few(2), ['answer.json: summary: 1 bullet, and this run needs 2 to 5 (it holds 2 problems)']],
    ['two of two', [FIRST, REST[0]], few(2), []],
    ['one of one', [FIRST], few(1), []],
    ['five of three', [FIRST, ...REST, ...REST], few(3), []],
  ])('%s', (_name, summary, codeFindings, errors) => {
    expect(errorsOf(summary, { findings: [] }, codeFindings)).toEqual(errors);
  });

  it('none for a run that holds no problem but an ignored one', () => {
    expect(errorsOf([bullet('All is well.', ID.ignored)], { findings: [] }, [CODE[3]!])).toEqual(['answer.json: summary: this run holds no problem to name; leave the key out']);
  });

  it('six are too many for the schema', () => {
    expect(errorsOf([FIRST, ...REST, ...REST, FIRST])[0]).toMatch(/^summary: /);
  });
});

describe('the first bullet', () => {
  it('names a Must fix problem when the run has one', () => {
    expect(errorsOf([REST[0], FIRST, REST[1]])).toEqual([`answer.json: summary[0]: this run has a Must fix problem, and the first bullet names none; start with one, such as ${ID.cart}`]);
  });

  it('is free when the run has none', () => {
    expect(errorsOf([...REST, bullet('The menu.', 'answer.json#0')], {}, CODE.slice(1))).toEqual([]);
  });
});

describe('who may write one', () => {
  it('no picture job: it sees its own pages only', () => {
    const result = merge([part('answer.json', { findings: [MENU] }), part('visual-answer-1.json', { summary: [FIRST, ...REST] })]);
    expect(result.ok ? [] : result.errors).toEqual(['visual-answer-1.json: summary: only the file of the whole review may hold one; put it into answer.json']);
  });

  it('one file', () => {
    const summary = [FIRST, ...REST];
    const result = merge([part('answer.json', { findings: [MENU], summary }), part('more.json', { findings: [TOTAL], summary })]);
    expect(result.ok ? [] : result.errors).toEqual(['summary: stands in 2 files (answer.json, more.json); leave it in one']);
  });

  it('no answer of a judge-only pack', () => {
    const result = merge([part('answer.json', { summary: [FIRST, ...REST] })], CODE, true);
    expect(result.ok ? [] : result.errors).toEqual(['summary: a judge-only pack holds no findings to sum up; leave the key out']);
  });
});

describe('a count in a bullet', () => {
  const wide = code(ID.price, { route: '/a', message: '12 images have no text' });
  const same = code('aaaaaaaaaaa5', { route: '/b', groupKey: ID.price, message: '12 images have no text' });
  const RUN = [MUST, wide, same, CODE[2]!];
  /** The errors of a bullet that names a code problem on /a and /b, the cart (Must fix), and an AI finding of /b: 3 problems, 3 pages. */
  const said = (text: string): string[] => errorsOf([FIRST, bullet(text, ID.price, ID.cart, 'answer.json#1'), REST[1]!], {}, RUN).map((e) => e.replace('answer.json: summary[1].text: ', ''));

  it.each([
    'Three problems.', '3 layout problems on 3 pages.', 'One cause, three findings.', 'Seen on 3 of 4 pages.', '3 of the 5 problems.', '1 must-fix problem.', '1 should-fix problem.', 'One page fails.',
    'The cart answers 503.', 'It takes 1,200 ms.', '12 images lack text.', 'At 375 px.', 'HTML5 and h1 are fine.', 'A 503 error page.', 'No number at all.',
  ])('is right: %s', (text) => {
    expect(said(text)).toEqual([]);
  });

  it.each<[string, string]>([
    ['Four problems.', '"Four problems": this bullet names 3 problems'],
    ['2 findings.', '"2 findings": this bullet names 3 problems'],
    ['3 problems on 5 pages.', '"5 pages": this bullet names findings on 3 pages'],
    ['Seen on 2 of 4 pages.', '"2 of 4 pages": this bullet names findings on 3 pages'],
    ['Seen on 3 of 9 pages.', '"3 of 9 pages": this run has 4 pages'],
    ['2 must-fix problems.', '"2 must-fix problems": this bullet names 1 Must fix problem'],
    // the third problem is one of the AI review, which has no level
    ['2 should-fix problems.', '"2 should-fix problems": this bullet names 1 Should fix problem'],
    ['3 of the 9 problems.', '"3 of the 9 problems": this run has 5 problems'],
    ['It breaks 4 articles.', '"4" is in none of the findings this bullet names; write it as the finding does, or leave it out'],
    ['It takes 1300 ms.', '"1300" is in none of the findings this bullet names; write it as the finding does, or leave it out'],
    ['It costs 40% of sales.', '"40" is in none of the findings this bullet names; write it as the finding does, or leave it out'],
  ])('is wrong: %s', (text, error) => {
    expect(said(text)).toEqual([error]);
  });

  it('is not proven by a digit of an id, a hash or a file name', () => {
    const hashed = code('77bbbbbbbbb1', { message: 'No label', fingerprint: `a88b${'0'.repeat(60)}`, groupKey: 'c99d', evidence: { screenshot: 'screenshots/66.png' } });
    const errors = errorsOf([FIRST, bullet('77, 88, 99 and 66.', hashed.id), REST[1]!], {}, [MUST, hashed, CODE[2]!]);
    expect(errors.map((e) => /"(\d+)"/.exec(e)?.[1])).toEqual(['77', '88', '99', '66']);
  });

  it('is right under any noun when it is the number of problems or pages', () => {
    // one code finding and two AI findings, on three pages: no text holds a 3
    expect(second('It breaks 3 articles.', ID.cart, 'answer.json#0', 'answer.json#1')).toEqual([]);
    expect(second('It breaks 4 articles.', ID.cart, 'answer.json#0', 'answer.json#1')).toHaveLength(1);
  });

  it('counts a card once, however many of its findings are named', () => {
    expect(errorsOf([FIRST, bullet('2 problems.', ID.price, 'aaaaaaaaaaa5'), REST[1]!], {}, RUN)).toEqual(['answer.json: summary[1].text: "2 problems": this bullet names 1 problem']);
  });

  it('names every wrong bullet at once', () => {
    expect(errorsOf([FIRST, bullet('9 problems.', ID.price), bullet('x', 'answer.json#7')])).toHaveLength(2);
  });
});

describe('the numbers of a sentence, for a bullet of 3 problems (2 Must fix, 1 Should fix) on 2 pages, in a run of 9 (4 Must fix) on 120 pages', () => {
  const FACTS = {
    problem: { named: [3], all: [9] }, must: { named: [2], all: [4] }, should: { named: [1], all: [5] }, page: { named: [2], all: [120] },
    texts: ['/cart', '375', '1440', 'The cart answered 503 after 1200 ms', '404', 'loads in 450 ms'], counts: [4, 3, 2],
  };
  it.each([
    'Seen on 2 of 120 pages.', '2 out of 120 pages.', '2/120 pages.', '2 of the 4 must-fix problems.', '2 of these 4 must-fix problems.', '3 of 9 problems.', 'The other 118 pages are fine.', 'None of the 120 pages has a heading.',
    '2 accessibility problems and 1 layout problem.', '2 accessibility problems and one layout problem.', '1 problem on the cart and 2 problems on checkout.', '2 must-fix problems and 1 should-fix problem.',
    'Two forms have issues.', 'Two buttons cause problems on a phone.', 'It leads to a 404 page.', 'It is a 404 link problem.', '404 pages have no way back.', 'All three problems are on two pages.', 'The cart took 1200ms.', 'One page after the other fails.',
    'Two of the three problems must be fixed.', 'None of the two pages has a heading.', 'The other two problems are cosmetic.', 'Two broken links across two pages.', 'Of the 120 pages checked, 2 fail.', '118 other pages load fine.',
    '3 problems (2 layout problems, 1 contrast problem).', '2 must-fix problems and 1 layout problem.', 'Fix the 404 issues first.', 'The 2 pages share 1 cause.', 'It breaks 4 articles.',
  ])('takes: %s', (text) => {
    expect(numberProblems(text, FACTS)).toEqual([]);
  });

  it.each([
    ['Twenty problems.', '"Twenty problems": this bullet names 3 problems'],
    ['Thirteen pages fail.', '"Thirteen pages": this bullet names findings on 2 pages'],
    ['A dozen problems.', '"dozen problems": this bullet names 3 problems'],
    ['A hundred pages fail.', '"hundred pages": this bullet names findings on 2 pages'],
    ['Twenty-two pages fail.', '"Twenty-two pages": this bullet names findings on 2 pages'],
    ['Two hundred pages fail.', '"Two hundred pages": this bullet names findings on 2 pages'],
    ['One hundred and twenty pages fail.', '"One hundred and twenty pages": this bullet names findings on 2 pages'],
    ['Two dozen problems.', '"Two dozen problems": this bullet names 3 problems'],
    ['Two images across seven pages fail.', '"seven pages": this bullet names findings on 2 pages'],
    ['Of the 14 pages, 2 fail.', '"Of the 14 pages": this run has 120 pages'],
    ['2 of the 4 problems.', '"2 of the 4 problems": this bullet names 3 problems'],
    ['450 pages are slow.', '"450 pages": this bullet names findings on 2 pages'],
    ['It takes 3 seconds.', '"3" is in none of the findings this bullet names; write it as the finding does, or leave it out'],
    ['4% of visitors leave.', '"4" is in none of the findings this bullet names; write it as the finding does, or leave it out'],
    ['Five of the pages fail.', '"Five of the pages": this bullet names findings on 2 pages'],
    ['Eight of its problems block the sale.', '"Eight of its problems": this bullet names 3 problems'],
    ['375 problems on the cart.', '"375 problems": this bullet names 3 problems'],
    ['1,200 pages fail.', '"1,200 pages": this bullet names findings on 2 pages'],
    ['Seven very serious accessibility problems.', '"Seven very serious accessibility problems": this bullet names 3 problems'],
    ['Seven "layout" problems.', '"Seven "layout" problems": this bullet names 3 problems'],
    ['Seven UX/layout problems.', '"Seven UX/layout problems": this bullet names 3 problems'],
    ['One of the 120 pages fails.', '"One of the 120 pages": this bullet names findings on 2 pages'],
    ['2 of 9 must-fix problems.', '"2 of 9 must-fix problems": this run has 4 Must fix problems'],
    ['The other 10 pages are fine.', '"other 10 pages": this run has 118 other pages'],
    ['None of the 12 pages has a heading.', '"None of the 12 pages": this run has 120 pages'],
  ])('refuses: %s', (text, error) => {
    expect(numberProblems(text, FACTS)).toEqual([error]);
  });

  it('refuses parts that do not add up', () => {
    expect(numberProblems('2 accessibility problems and 2 layout problems.', FACTS)).toHaveLength(2);
  });
});

describe('a page that did not load', () => {
  // the verdict counts it apart ("1 problem must be fixed; 1 route could not be checked"), and the header with the others
  const gone = code('aaaaaaaaaaa6', { source: 'page', gating: true, route: '/b', message: 'Page did not load' });
  it('may be counted with the problems or apart', () => {
    for (const text of ['1 must-fix problem.', '2 must-fix problems.', '2 problems.']) expect(errorsOf([bullet(text, ID.cart, gone.id), ...REST], {}, [MUST, gone, CODE[1]!, CODE[2]!])).toEqual([]);
    expect(errorsOf([bullet('3 must-fix problems.', ID.cart, gone.id), ...REST], {}, [MUST, gone, CODE[1]!, CODE[2]!])).toHaveLength(1);
  });
});
