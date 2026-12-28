// What a CI run left out stands in summary.md (the pull request comment) and beside the verdict of the page (D611).
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { healthBlock } from '../src/html/tab-overview';
import { renderMarkdown } from '../src/index';
import { report, textOf } from './helpers';
import { baseRun, ctxOf } from './html-overview-shared';

const NOTE = 'CI did not run everything: only the specs the change affects ran; checks switched off: perf; AI off, so no model was called.';

const ciRun = (): Report =>
  report([], { run: { ...baseRun, ci: { ai: 'off' }, changed: { base: 'origin/main' }, looked: { checks: ['overflow'], rulesOff: [], off: ['perf'] } } });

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
