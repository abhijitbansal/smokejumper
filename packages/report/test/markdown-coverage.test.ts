/** `renderMarkdown` with the chosen comparison (D419): the headline and up to 5 changes under the verdict. */
import { describe, expect, it } from 'vitest';
import { renderMarkdown, spliceReview, renderReviewLine } from '../src/index';
import { change, coverageOf, EXAMPLE } from './coverage-fixture';
import { report } from './helpers';

/** A run that passed: nothing gates. */
const passing = () => report([], { summary: { ...report([]).summary, exitCode: 0, gating: 0 } });
const linesOf = (body: string): string[] => body.split('\n').filter((line) => line !== '');

describe('renderMarkdown: what the run checked less', () => {
  it('writes the headline and the changes right under the summary sentence', () => {
    const lines = linesOf(renderMarkdown(passing(), { comparison: { verdict: 'FAIL', coverage: coverageOf(EXAMPLE) } }));
    expect(lines.slice(1, 2)).toEqual(['## smokejumper: PASS']);
    expect(lines.slice(3, 7)).toEqual([
      '**Passes now, but it checked less and judged more softly than the earlier run.** 3 routes were left out by exclude, the flow checkout lost 2 steps, and the LCP budget of /cart was removed.',
      '- checked less: 3 routes were left out by exclude: /a, /b, /c',
      '- checked less: the flow checkout of /cart lost 2 steps: Click Buy; Pay',
      '- judged more softly: the LCP budget of /cart was removed',
    ]);
  });

  it('writes at most 5 changes and counts the rest, leaving out what only checks more', () => {
    const changes = [...Array.from({ length: 7 }, (_, i) => change('rule', 'less', { count: i + 1 })), change('route', 'more')];
    const lines = linesOf(renderMarkdown(passing(), { comparison: { verdict: 'PASS', coverage: coverageOf(changes) } }));
    const items = lines.filter((line) => line.startsWith('- '));
    expect(items).toEqual([
      '- checked less: 1 rule was turned off', '- checked less: 2 rules were turned off', '- checked less: 3 rules were turned off',
      '- checked less: 4 rules were turned off', '- checked less: 5 rules were turned off', '- …and 2 more.',
    ]);
  });

  it.each([
    ['there is no comparison', undefined],
    ['the comparison has no coverage', { verdict: 'FAIL' as const }],
    ['nothing is less or softer', { verdict: 'FAIL' as const, coverage: coverageOf([change('route', 'more')]) }],
    ['the runs cannot be compared', { verdict: 'FAIL' as const, coverage: coverageOf(EXAMPLE, { comparable: false }) }],
  ])('is what it is without one when %s', (_name, comparison) => {
    expect(renderMarkdown(passing(), comparison === undefined ? {} : { comparison })).toBe(renderMarkdown(passing()));
  });

  it('writes every name of a report as text, never as markup, a mention or a link', () => {
    const evil = '<img src=x>|`@octocat` [a](http://evil.test)\n## no';
    const coverage = coverageOf([change('route', 'less', { names: [evil], cause: 'exclude' }), change('setting', 'less', { subject: evil, then: '1', now: '2' })]);
    // without the last line, which is the tool's own and links its guide and source
    const body = renderMarkdown(passing(), { comparison: { verdict: 'FAIL', coverage } }).replace(/\n<sub>smokejumper .*<\/sub>\n$/, '');
    expect(body).not.toContain('<img');
    expect(body).not.toContain('@octocat');
    // a link needs a `]` that is not escaped
    expect(body).not.toMatch(/(?<!\\)\]\(/);
    expect(body).not.toContain('http://evil');
    expect(body.split('\n').filter((line) => line.startsWith('## no'))).toEqual([]);
    expect(body).toContain('&lt;img src=x&gt;');
  });

  it('keeps the whole headline when the three changes are longer than one table cell', () => {
    const changes = ['a', 'b', 'c'].map((key) => change('setting', 'less', { subject: `section.${key.repeat(60)}` }));
    const body = renderMarkdown(passing(), { comparison: { verdict: 'FAIL', coverage: coverageOf(changes) } });
    expect(body).toContain(`the setting section.${'c'.repeat(60)} changed.`);
  });

  it('puts the block where a later AI review line leaves it: after that line', () => {
    const comparison = { verdict: 'FAIL' as const, coverage: coverageOf(EXAMPLE) };
    const reviewed = { ...passing(), reviewStatus: { reason: 'declined' as const } } as ReturnType<typeof passing>;
    const spliced = spliceReview(renderMarkdown(passing(), { comparison }), renderReviewLine(reviewed));
    expect(spliced).toBe(renderMarkdown(reviewed, { comparison }));
  });
});
