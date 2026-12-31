// What a CI run left out stands in summary.md (the pull request comment) and beside the verdict of the page (D611).
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { healthBlock } from '../src/html/tab-overview';
import { renderMarkdown, spliceReview } from '../src/index';
import { report, textOf } from './helpers';
import { baseRun, ctxOf } from './html-overview-shared';

const NOTE = 'CI did not run everything: only the specs the change affects ran; checks switched off: perf; AI off, so no model was called.';

const ciRun = (): Report =>
  report([], { run: { ...baseRun, mode: 'run', ci: { ai: 'off' }, changed: { base: 'origin/main' }, looked: { checks: ['overflow'], rulesOff: [], off: ['perf'] } } });

const pageLine = (r: Report): string | null => {
  const found = /<p class="cause" data-field="ci">(.*?)<\/p>/s.exec(healthBlock(ctxOf(r)));
  return found === null ? null : textOf(found[1]!);
};

describe('what CI left out', () => {
  it('stands in summary.md, above the findings', () => {
    const lines = renderMarkdown(ciRun()).split('\n');
    expect(lines).toContain(NOTE);
    expect(lines.indexOf(NOTE)).toBeGreaterThan(lines.indexOf('## smokejumper: PASS'));
    expect(lines.indexOf(NOTE)).toBeLessThan(10);
  });

  it('stands beside the verdict of the page', () => {
    expect(pageLine(ciRun())).toBe(NOTE);
  });

  it('is in neither for a run that is no CI run', () => {
    const local = report([], { run: { ...baseRun, changed: { base: 'origin/main' } } });
    expect(renderMarkdown(local)).not.toContain('CI did not run everything');
    expect(pageLine(local)).toBeNull();
  });

  // the check ids come from a report file, which anybody can edit
  it('is text in both, whatever a report holds', () => {
    const hostile = report([], { run: { ...baseRun, ci: { ai: 'off' }, looked: { checks: [], rulesOff: [], off: ['<img src=x>', '[a](http://x)\n# b'] } } });
    expect(healthBlock(ctxOf(hostile))).not.toContain('<img src=x>');
    const markdown = renderMarkdown(hostile);
    expect(markdown).not.toContain('<img src=x>');
    expect(markdown).not.toContain('\n# b');
    expect(markdown).not.toContain('[a](http://x)');
  });
});

describe('a result that does not count (ci.gate: false)', () => {
  const ONLY = 'Report only: this run would have failed, but the config says ci.gate: false.';
  const failed = (ci: Report['run']['ci']): Report => {
    const made = report([], { run: { ...baseRun, mode: 'run', ...(ci ? { ci } : {}) } });
    return { ...made, summary: { ...made.summary, exitCode: 1 } };
  };

  it('opens the first paragraph of summary.md, under a headline that still says FAIL', () => {
    const lines = renderMarkdown(failed({ ai: 'off', gate: false })).split('\n');
    const headline = lines.indexOf('## smokejumper: FAIL');
    expect(headline).toBeGreaterThan(-1);
    expect(lines.slice(headline + 1).find((line) => line !== '')).toMatch(new RegExp(`^\\*\\*${ONLY.replaceAll('.', '\\.')}\\*\\* `));
  });

  it('leaves the review block where a later review puts it', () => {
    const text = renderMarkdown(failed({ ai: 'off', gate: false }));
    const spliced = spliceReview(text, 'AI review: a line');
    const sentence = spliced.indexOf('Run against');
    expect(sentence).toBeGreaterThan(-1);
    expect(spliced.indexOf('AI review: a line')).toBeGreaterThan(sentence);
  });

  it('stands above the verdict of the page', () => {
    const page = healthBlock(ctxOf(failed({ ai: 'off', gate: false })));
    expect(page).toContain(`<p class="cause" data-field="report-only">${ONLY}</p>`);
    expect(page.indexOf('data-field="report-only"')).toBeLessThan(page.indexOf('data-part="verdict"'));
  });

  it('is in neither when the result counts', () => {
    expect(renderMarkdown(failed({ ai: 'off' }))).not.toContain('Report only');
    expect(healthBlock(ctxOf(failed({ ai: 'off' })))).not.toContain('report-only');
  });
});
