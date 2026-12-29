import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Finding, Report, StoredReviewKnown } from '@smokejumper/core';
import { renderMarkdown } from '@smokejumper/report';
import { mergeAnswers } from '../src/commands/review-merge';
import { attachSteps } from '../src/commands/review-pack-attach';
import { pg, project, report, review } from './review-shared';

// A bullet of the summary may name a fault that an earlier review reported, by the finding left out as its repeat.

const EARLIER = '20261201-080000-aaaa';
const known = (title: string, route = '/b', more: Partial<StoredReviewKnown> = {}): StoredReviewKnown => ({ route, url: `http://localhost:3100${route}`, category: 'layout', severity: 'high', title, run: EARLIER, ...more });
const FOOTER = known('The footer covers the price');
const TABS = known('3 of the tabs open nothing', '/done');

const ai = (title: string, over: Record<string, unknown> = {}) => ({ route: '/a', category: 'layout', severity: 'low', confidence: 'high', title, detail: `Detail of ${title}.`, evidence: 'e', ...over });
const MENU = ai('The menu is empty');
const AGAIN = ai('Covered price', { route: '/b' });
const bullet = (text: string, ...findings: string[]) => ({ text, findings });
const repeat = (finding: string, of: StoredReviewKnown | string) => ({ finding, kind: 'repeat', of: typeof of === 'string' ? of : { route: of.route, title: of.title } });

function merge(answer: Record<string, unknown>, listed: StoredReviewKnown[] = [FOOTER, TABS], codeFindings: Finding[] = []) {
  const parts = [{ file: 'answer.json', rest: { reviewer: {}, findings: [] as unknown[], ...answer }, specUpdates: undefined }];
  return mergeAnswers(parts, { context: { routes: ['/a', '/b', '/c'], widths: [375, 1440], invariants: [] }, refreshable: [], judgeOnly: false, codeFindings, known: listed });
}
const summaryOf = (answer: Record<string, unknown>, listed?: StoredReviewKnown[]) => {
  const result = merge(answer, listed);
  return result.ok ? result.summary : result.errors;
};
const errorsOf = (answer: Record<string, unknown>, listed?: StoredReviewKnown[]): string[] => {
  const result = merge(answer, listed);
  return result.ok ? [] : result.errors;
};
/** `MENU` stays; `AGAIN` is left out as a repeat of `of`. The summary is one bullet with this text and these names. */
const one = (text: string, of: StoredReviewKnown, ...names: string[]) => ({ findings: [MENU, AGAIN], leaveOut: [repeat('answer.json#1', of)], summary: [bullet(text, ...names), bullet('More.', 'answer.json#0')] });

describe('a bullet that names a finding left out as a repeat of an earlier review\'s', () => {
  it('is stored with the place of that known finding in the report', () => {
    expect(summaryOf(one('The tabs are dead.', TABS, 'answer.json#1'))).toEqual([
      { text: 'The tabs are dead.', findings: [], review: [], known: [1] },
      { text: 'More.', findings: [], review: [0] },
    ]);
  });

  it('counts the places of the report, which lists no known finding that is said again', () => {
    // MENU says the first entry again, so the report lists only the second: it is the first of the list
    const listed = [known(MENU.title, '/a'), TABS];
    expect(summaryOf(one('The tabs are dead.', TABS, 'answer.json#1'), listed)).toEqual(expect.arrayContaining([{ text: 'The tabs are dead.', findings: [], review: [], known: [0] }]));
  });

  it('means the finding that says it again, when one that stays does', () => {
    expect(summaryOf(one('The menu.', known(MENU.title, '/a'), 'answer.json#1'), [known(MENU.title, '/a')])).toEqual([
      { text: 'The menu.', findings: [], review: [0] },
      { text: 'More.', findings: [], review: [0] },
    ]);
  });

  it('is followed through a repeat of that repeat', () => {
    const answer = { findings: [MENU, AGAIN, ai('Price under the footer', { route: '/c' })], leaveOut: [repeat('answer.json#1', FOOTER), repeat('answer.json#2', 'answer.json#1')], summary: [bullet('x', 'answer.json#2'), bullet('More.', 'answer.json#0')] };
    expect(summaryOf(answer)).toEqual(expect.arrayContaining([{ text: 'x', findings: [], review: [], known: [0] }]));
  });

  it('is refused when the answer calls that known finding gone', () => {
    const errors = errorsOf({ ...one('x', FOOTER, 'answer.json#1'), gone: [{ route: FOOTER.route, title: FOOTER.title }] });
    expect(errors).toEqual(['answer.json: leaveOut[0].of: "The footer covers the price" on /b is in "gone" too, so the problem would be told nowhere; take it out of "gone", or keep the finding']);
  });

  it('counts as one problem, however often it is named', () => {
    const answer = (text: string) => ({ findings: [MENU, AGAIN, AGAIN], leaveOut: [repeat('answer.json#1', FOOTER), repeat('answer.json#2', FOOTER)], summary: [bullet(text, 'answer.json#1', 'answer.json#2', 'answer.json#0'), bullet('More.', 'answer.json#0')] });
    expect(errorsOf(answer('2 problems on 2 pages.'))).toEqual([]);
    expect(errorsOf(answer('3 problems.'))).toEqual(['answer.json: summary[0].text: "3 problems": this bullet names 2 problems']);
  });

  it('may hold the page and the numbers of the known finding', () => {
    expect(errorsOf(one('On /done, 3 tabs open nothing.', TABS, 'answer.json#1'))).toEqual([]);
    // the control: a bullet that does not name it may say neither
    expect(errorsOf(one('On /done, 3 tabs open nothing.', TABS, 'answer.json#0'))).toHaveLength(2);
  });

  it('is enough for a run with no problem of its own', () => {
    expect(summaryOf({ findings: [AGAIN], leaveOut: [repeat('answer.json#0', FOOTER)], summary: [bullet('The footer still covers the price.', 'answer.json#0')] })).toEqual([
      { text: 'The footer still covers the price.', findings: [], review: [], known: [0] },
    ]);
  });

  it('asks for no more bullets than the run\'s own problems did', () => {
    expect(errorsOf(one('Both.', TABS, 'answer.json#1', 'answer.json#0'))).toEqual([]);
    expect(errorsOf({ ...one('Both.', TABS, 'answer.json#1'), summary: [bullet('Both.', 'answer.json#1', 'answer.json#0')] })).toEqual([]);
  });

  it('is not a way to name one the answer only lists, without a finding left out as its repeat', () => {
    expect(errorsOf({ summary: [bullet('x', 'answer.json#0')] })).toEqual(['answer.json: summary: this run holds no problem to name; leave the key out']);
  });
});

describe('the steps of a pack that lists known findings', () => {
  const RULE = 'A fault that an earlier run reported is named by a finding you left out as its repeat';
  it.each([false, true])('say how a bullet names one (picture jobs: %s)', (hasJobs) => {
    expect(attachSteps(hasJobs, true).filter((line) => line.includes(RULE))).toHaveLength(1);
    expect(attachSteps(hasJobs, false).join('\n')).not.toContain(RULE);
  });
});

describe('the ingest of such a summary', () => {
  const MENU_KNOWN = 'The menu covers the title';
  const earlier = { route: '/a', url: 'http://localhost:3100/a', category: 'layout', severity: 'medium', title: MENU_KNOWN, run: EARLIER };

  /** A packed run whose pack lists one known finding on `/a`, as `review` writes it. */
  async function packed(codeFindings: Finding[] = []) {
    const base = report([pg('/a', 1440)], codeFindings);
    const ran: Report = { ...base, run: { ...base.run, mode: 'run' }, flows: [], judgments: [], judgeInputs: [] };
    const p = await project(ran);
    await writeFile(join(p.dir, 'summary.md'), renderMarkdown(ran));
    expect(await review(p.cwd, [p.dir, '--no-visual'])).toMatchObject({ code: 0 });
    const file = join(p.dir, 'review', 'pack.json');
    const json = JSON.parse(await readFile(file, 'utf8')) as { routes: Array<{ known?: unknown }> };
    (json.routes[0] as { known?: unknown }).known = { findings: [earlier] };
    await writeFile(file, JSON.stringify(json));
    const answer = join(p.dir, 'review', 'answer.json');
    const say = async (more: Record<string, unknown>, args: string[] = []) => {
      await writeFile(answer, JSON.stringify({ reviewer: {}, findings: [ai('Title hidden')], leaveOut: [repeat('answer.json#0', known(MENU_KNOWN, '/a'))], ...more }));
      return review(p.cwd, [p.dir, '--ingest', answer, ...args]);
    };
    return { ...p, say };
  }
  const summary = [bullet('The title is still hidden by the menu.', 'answer.json#0')];
  const LINE = `The title is still hidden by the menu. (reported by an earlier review: “${MENU_KNOWN}”)`;

  it('stores it, and shows it in the terminal and summary.md as reported by an earlier review', async () => {
    const { say, dir } = await packed();
    const r = await say({ summary });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(`AI summary (advisory):\n- ${LINE}\n`);
    const stored = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report;
    expect(stored.review?.summary).toEqual([{ text: 'The title is still hidden by the menu.', findings: [], review: [], known: [0] }]);
    expect(await readFile(join(dir, 'summary.md'), 'utf8')).toContain(`\n- ${LINE}\n`);
    expect(await readFile(join(dir, 'report.html'), 'utf8')).toContain(`reported by an earlier review: <a href="#review">${MENU_KNOWN}</a>`);
  });

  it('asks a run with nothing else for 1 bullet or more', async () => {
    const { say } = await packed();
    const r = await say({}, ['--check']);
    expect(r.stdout).toContain('no summary yet: when the findings are settled, add "summary" to answer.json, 1 to 5 bullets that name findings of these lists\n');
  });
});
