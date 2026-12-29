/** The AI summary on top of the page, in summary.md and as plain lines (D541). */
import { describe, expect, it } from 'vitest';
import type { Report, ReviewFinding } from '@smokejumper/core';
import { renderHtml, renderMarkdown, renderReviewBlock, spliceReview, summaryLines, unsaidLine } from '../src/index';
import { CSS } from '../src/html/css';
import { finding, report, textOf } from './helpers';
import { exitWith, overviewOf, partOf, partsOf, secretFinding, T } from './html-overview-shared';

const said = (title: string, over: Partial<ReviewFinding> = {}): ReviewFinding => ({ route: '/a', severity: 'low', confidence: 'medium', category: 'visual', title, detail: 'd', evidence: 'e', ...over });
const MUST = finding({ id: 'aaaaaaaaaaa1', groupKey: 'one', gating: true });
const ALSO = finding({ id: 'aaaaaaaaaaa2', groupKey: 'one', gating: true, route: '/also' });
const ADVICE = finding({ id: 'aaaaaaaaaaa3', groupKey: 'two', gating: false, severity: 'high' });
const IGNORED = finding({ id: 'aaaaaaaaaaa4', groupKey: 'three', status: 'suppressed', gating: false });
type Bullet = NonNullable<NonNullable<Report['review']>['summary']>[number];
const bullet = (text: string, findings: string[], review: number[] = []): Bullet => ({ text, findings, review });

const withSummary = (summary: Bullet[] | undefined, findings = [MUST, ALSO, ADVICE, IGNORED]): Report =>
  report(findings, { review: { reviewer: {}, ingestedAt: T, kind: 'pages', findings: [said('The logo is stretched'), said('A typo')], ...(summary === undefined ? {} : { summary }) } });
const THREE = [bullet('Fix the form first.', [MUST.id, ALSO.id]), bullet('A label is missing.', [ADVICE.id], [0]), bullet('Small things.', [], [0, 1])];

describe('what stands behind each bullet', () => {
  it('is the number of problems of each level, a card counted once', () => {
    expect(summaryLines(withSummary(THREE))).toEqual(['Fix the form first. (1 must fix)', 'A label is missing. (1 should fix, 1 AI suggestion)', 'Small things. (2 AI suggestions)']);
  });

  it.each([
    ['an ignored finding', bullet('x', [IGNORED.id])],
    ['a finding that is not in the report', bullet('x', ['ffffffffffff'])],
    ['a place the review does not have', bullet('x', [], [2])],
  ])('a bullet of %s alone is not shown', (_name, gone) => {
    expect(summaryLines(withSummary([gone, THREE[0]!]))).toEqual(['Fix the form first. (1 must fix)']);
  });
});

describe('what a report that somebody edited may hold', () => {
  it('is cut to what an answer may hold, so the findings of the comment are not pushed out', () => {
    const long = withSummary(Array.from({ length: 9 }, () => bullet('x'.repeat(61_000), [MUST.id])));
    expect(summaryLines(long).map((l) => l.length)).toEqual(Array.from({ length: 5 }, () => 300 + ' (1 must fix)'.length));
    expect(renderMarkdown(long)).toContain('| ');
  });

  it.each([['# Fine', '- \\# Fine ('], ['- x', '- \\- x ('], ['+ x', '- \\+ x ('], ['1. x', '- 1\\. x ('], ['1) x', '- 1\\) x ('], ['1.5 s', '- 1\\.5 s ('], ['  x', '- x (']])('starts no heading and no list with %j', (text, line) => {
    expect(renderMarkdown(withSummary([bullet(text, [MUST.id])]))).toContain(`\n${line}`);
  });

  it('is cut after its hidden characters are written out', () => {
    expect(summaryLines(withSummary([bullet('x\u202E'.repeat(150), [MUST.id])]))[0]!.length).toBe(300 + ' (1 must fix)'.length);
  });

  it('counts a page that did not load apart, as the verdict does', () => {
    const gone = finding({ id: 'aaaaaaaaaaa5', groupKey: 'gone', source: 'page', gating: true, message: 'Page did not load' });
    expect(summaryLines(withSummary([bullet('x', [MUST.id, gone.id])], [MUST, gone]))).toEqual(['x (1 must fix, 1 page not checked)']);
  });
});

describe('a report without a summary', () => {
  it.each([['none', undefined], ['an empty one', []], ['one that names nothing any more', [bullet('x', ['ffffffffffff'])]]])('is the same page and the same Markdown: %s', (_name, summary) => {
    const [without, other] = [withSummary(undefined), withSummary(summary)];
    expect(renderHtml(other)).toBe(renderHtml(without));
    expect(renderMarkdown(other)).toBe(renderMarkdown(without));
    expect(`${renderHtml(without)}${renderMarkdown(without)}`).not.toContain('smokejumper:summary');
    // the control: a summary with a bullet to show changes both
    expect(renderMarkdown(withSummary(THREE))).not.toBe(renderMarkdown(without));
  });
});

describe('on the Overview', () => {
  const partsIn = (r: Report): string[] => partsOf(overviewOf(r)).filter((p) => ['verdict', 'secret-callout', 'ai-summary', 'fix-list', 'ai-findings'].includes(p));

  it('stands right under the verdict and before the fixes', () => {
    expect(partsIn(withSummary(THREE))).toEqual(['verdict', 'ai-summary', 'fix-list']);
  });

  it('stands under the callout of a leaked secret on a green run', () => {
    const r = exitWith(withSummary([bullet('x', ['secret1'])], [secretFinding()]), 0);
    expect(partsIn(r).slice(0, 3)).toEqual(['verdict', 'secret-callout', 'ai-summary']);
  });

  it('says that AI wrote it and that it decides nothing', () => {
    const block = partOf(overviewOf(withSummary(THREE)), 'ai-summary');
    expect(textOf(/<h2[^>]*>(.*?)<\/h2>/s.exec(block)![1]!)).toBe('AI summary (advisory)');
    expect(textOf(block)).toContain('do not change pass or fail');
    expect(CSS).toMatch(/\[data-part="ai-summary"\] b[^{]*\{[^}]*color:var\(--sj-ai\)/);
  });

  it('links each bullet to what it names: a card once, an AI finding on its tab, three at most', () => {
    const more = [1, 2, 3, 4].map((n) => finding({ id: `bbbbbbbbbbb${n}`, groupKey: `more ${n}`, gating: false }));
    const html = overviewOf(withSummary([bullet('One.', [MUST.id, ALSO.id], [0]), bullet('Many.', more.map((f) => f.id))], [MUST, ALSO, ...more]));
    const items = [...html.matchAll(/<li data-summary="bullet">(.*?)<\/li>/gs)].map((m) => m[1]!);
    expect(items.map((item) => [...item.matchAll(/href="([^"]+)"/g)].map((m) => m[1]))).toEqual([['#finding-aaaaaaaaaaa1', '#review'], ['#finding-bbbbbbbbbbb1', '#finding-bbbbbbbbbbb2', '#finding-bbbbbbbbbbb3']]);
    expect(textOf(items[1]!)).toContain('and 1 more');
    // every link leads somewhere on the page
    const page = renderHtml(withSummary(THREE));
    expect(page).toContain('id="finding-aaaaaaaaaaa1"');
  });
});

describe('a problem that fails the run and that no bullet names', () => {
  const failing = (n: number) => finding({ id: `ccccccccccc${n}`, groupKey: `failing ${n}`, gating: true, message: `Fault ${n}` });
  const run = (summary: Bullet[], findings = [MUST, ADVICE, failing(1)]): Report => withSummary(summary, findings);
  const SAID = 'Also fails the run, not in this summary:';
  const unsaidIn = (r: Report): string => /<p[^>]*data-summary="unsaid"[^>]*>(.*?)<\/p>/s.exec(overviewOf(r))?.[1] ?? '';
  const hrefs = (html: string): string[] => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]!);
  const lineOf = (r: Report): string | undefined => renderMarkdown(r).split('\n').find((line) => line.startsWith(SAID));

  it('stands under the bullets on the page, with a link to each', () => {
    const r = run([bullet('Fix the form first.', [MUST.id])]);
    expect(textOf(unsaidIn(r))).toContain(SAID);
    expect(hrefs(unsaidIn(r))).toEqual(['#finding-ccccccccccc1']);
    expect(partOf(overviewOf(r), 'ai-summary')).toContain('data-summary="unsaid"');
  });

  it('stands under the bullets in Markdown, inside the markers of the summary', () => {
    const lines = renderMarkdown(run([bullet('Fix the form first.', [MUST.id])])).split('\n');
    const from = lines.indexOf('<!-- smokejumper:summary:start -->');
    const block = lines.slice(from, lines.indexOf('<!-- smokejumper:summary:end -->') + 1);
    expect(block.slice(3, -3)).toEqual(['- Fix the form first. (1 must fix)', '']);
    expect(block.at(-3)).toMatch(/^Also fails the run, not in this summary: .+\.$/);
    expect(block.at(-2)).toBe('');
  });

  it('names three and counts the rest', () => {
    const r = run([bullet('Fix the form first.', [MUST.id])], [MUST, ...[1, 2, 3, 4, 5].map(failing)]);
    expect(hrefs(unsaidIn(r))).toHaveLength(3);
    expect(textOf(unsaidIn(r))).toContain('and 2 more');
    expect(lineOf(r)).toContain('and 2 more');
  });

  it.each([
    ['every failing one is named', run([bullet('Fix both.', [MUST.id, failing(1).id])])],
    ['the other one fails nothing', run([bullet('Fix the form first.', [MUST.id])], [MUST, ADVICE])],
    ['the other one is ignored', run([bullet('Fix the form first.', [MUST.id])], [MUST, finding({ id: IGNORED.id, groupKey: 'x', status: 'suppressed', gating: false })])],
    ['there is no summary', run([])],
  ])('says nothing when %s', (_name, r) => {
    expect(`${overviewOf(r)}${renderMarkdown(r)}`).not.toContain('not in this summary');
  });
});

describe('in summary.md and the pull request comment', () => {
  it('stands in the block of the review, over its line and right under the sentence of the verdict', () => {
    const lines = renderMarkdown(withSummary(THREE)).split('\n');
    const from = lines.indexOf('<!-- smokejumper:review:start -->');
    expect(lines.slice(from, lines.indexOf('<!-- smokejumper:review:end -->') + 1)).toEqual([
      '<!-- smokejumper:review:start -->',
      '<!-- smokejumper:summary:start -->',
      '**AI summary (advisory)**',
      '',
      '- Fix the form first. (1 must fix)',
      '- A label is missing. (1 should fix, 1 AI suggestion)',
      '- Small things. (2 AI suggestions)',
      '',
      '<!-- smokejumper:summary:end -->',
      'AI review (advisory): 2 suggestions',
      '<!-- smokejumper:review:end -->',
    ]);
    expect(lines.slice(from - 4, from).map((l) => l.slice(0, 15))).toEqual(['## smokejumper: ', '', expect.any(String), ''].map((l) => (typeof l === 'string' ? l.slice(0, 15) : l)));
  });

  it('a splice gives the bytes of a render, in place of an earlier review or of none', () => {
    const want = renderMarkdown(withSummary(THREE));
    const { review: _review, ...bare } = withSummary(undefined);
    for (const before of [withSummary(undefined), withSummary([THREE[0]!]), bare as Report]) expect(spliceReview(renderMarkdown(before), renderReviewBlock(withSummary(THREE)))).toBe(want);
    // and takes a summary out again
    expect(spliceReview(want, renderReviewBlock(withSummary(undefined)))).toBe(renderMarkdown(withSummary(undefined)));
  });
});

describe('the words of a bullet are text', () => {
  const EVIL = '<script>alert(1)</script> [x](https://evil.example) @team ![i](//e.example/a.png) \u202Eesrever <!-- smokejumper:review:end -->';
  const evil = withSummary([bullet(EVIL, [MUST.id])]);

  it('in the page', () => {
    const block = partOf(overviewOf(evil), 'ai-summary').split('smokejumper:summary:end')[0]!;
    expect(block).not.toMatch(/<script|<img|evil\.example"|\u202E/);
    expect(block).toContain('&lt;script&gt;');
    expect(block).toContain('\\u{202E}');
  });

  it('in Markdown', () => {
    const md = renderMarkdown(evil);
    expect(md).toContain('&lt;script&gt;');
    expect(md).toContain('\\[x\\](https://\u200Bevil.example) @\u200Bteam');
    expect(md).not.toMatch(/<script|\u202E/);
    // one real end marker: the one in the text is escaped, so a splice cannot stop there
    expect(md.split('<!-- smokejumper:review:end -->')).toHaveLength(2);
  });
});

describe('a bullet that rests on a fault an earlier review reported', () => {
  const entry = (title: string, over: { gone?: true } = {}) => ({ route: '/b', url: 'http://localhost:3100/b', category: 'layout' as const, severity: 'high' as const, title, run: '20261201-080000-aaaa', ...over });
  const named = (known: ReturnType<typeof entry>[], places: number[], findings: string[] = [], review: number[] = []): Report => {
    const base = withSummary([{ text: 'Fix the footer.', findings, review, known: places }]);
    return { ...base, review: { ...base.review!, known } };
  };
  const ONE = named([entry('The footer covers the price')], [0]);

  it('says so, with the title, beside what else it rests on', () => {
    expect(summaryLines(ONE)).toEqual(['Fix the footer. (reported by an earlier review: “The footer covers the price”)']);
    expect(summaryLines(named([entry('The footer covers the price'), entry('The tabs are dead')], [1, 0], [MUST.id], [0]))).toEqual([
      'Fix the footer. (1 must fix, 1 AI suggestion; reported by an earlier review: “The tabs are dead”, “The footer covers the price”)',
    ]);
  });

  it('names three titles and counts the rest', () => {
    const many = [1, 2, 3, 4, 5].map((n) => entry(`Fault ${n}`));
    expect(summaryLines(named(many, [0, 1, 2, 3, 4]))).toEqual(['Fix the footer. (reported by an earlier review: “Fault 1”, “Fault 2”, “Fault 3” and 2 more)']);
  });

  it.each([
    ['that the reviewer called gone', named([entry('x', { gone: true })], [0])],
    ['at a place the report does not have', named([entry('x')], [3])],
  ])('shows nothing for a known finding %s', (_what, r) => {
    expect(summaryLines(r)).toEqual([]);
    expect(renderMarkdown(r)).not.toContain('AI summary');
  });

  it('is linked on the page to the Review tab, with the words', () => {
    expect(partOf(overviewOf(ONE), 'ai-summary')).toContain('reported by an earlier review: <a href="#review">The footer covers the price</a>');
    // beside the links of the findings of this run, and not cut off by their limit of three
    const more = [1, 2, 3, 4].map((n) => finding({ id: `bbbbbbbbbbb${n}`, groupKey: `more ${n}`, gating: false }));
    const base = withSummary([{ text: 'Many.', findings: more.map((f) => f.id), review: [], known: [0] }], more);
    const many = partOf(overviewOf({ ...base, review: { ...base.review!, known: [entry('Old fault')] } }), 'ai-summary');
    expect(textOf(many)).toContain('and 1 more');
    expect(many).toContain('<a href="#review">Old fault</a>');
  });

  it('stands in summary.md with the title as text, whatever it holds', () => {
    const evil = named([entry('<script>alert(1)</script> [x](https://evil.example) <!-- smokejumper:review:end -->')], [0]);
    const md = renderMarkdown(evil);
    expect(md).toContain('(reported by an earlier review: “&lt;script&gt;');
    expect(md).not.toContain('<script');
    expect(md.split('<!-- smokejumper:review:end -->')).toHaveLength(2);
    expect(partOf(overviewOf(evil), 'ai-summary').split('smokejumper:summary:end')[0]).not.toContain('<script');
  });

  it('does not hide a failing problem that no bullet names', () => {
    expect(unsaidLine(ONE)).toContain('Also fails the run, not in this summary:');
  });
});
