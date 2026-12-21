import { describe, expect, it } from 'vitest';
import { COMPARE_CSS } from '../src/html/css-compare';

/** The declarations of the first rule in `COMPARE_CSS` whose selector list holds `selector`. */
function declarationsOf(selector: string): string {
  const rule = new RegExp(`(?:^|\\n)[^{}\\n]*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^{}\\n]*\\{([^}]*)\\}`).exec(COMPARE_CSS);
  if (rule === null) throw new Error(`no rule for ${selector}`);
  return rule[1]!;
}

describe('a row of a list: the state word, the level and the title share a baseline', () => {
  it('lines the rows up on their baselines', () => {
    expect(declarationsOf('.cmp-list li')).toContain('align-items:baseline');
  });

  it('puts the text of a level chip on the baseline of the chip, and the mark in the middle of the text (a mark has no baseline of its own, so by default it sat on the baseline and lifted the text)', () => {
    expect(declarationsOf('#compare span[data-level]')).toContain('align-items:baseline');
    expect(declarationsOf('#compare span[data-level] svg')).toContain('align-self:center');
  });
});

describe('the lines of the commands in the Compare tab', () => {
  it('break at a space first, and inside a word only when the word is wider than the line (the code rule of the page breaks anywhere)', () => {
    const rule = declarationsOf('[data-part="cmp-command"] code');
    expect(rule).toContain('word-break:normal');
    expect(rule).toContain('overflow-wrap:break-word');
    expect(rule).not.toContain('break-all');
  });
});
