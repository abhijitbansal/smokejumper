import { describe, expect, it } from 'vitest';
import { COMPARE_CSS } from '../src/html/css-compare';

/** The declarations of the first rule in `COMPARE_CSS` whose selector list holds `selector`. */
function declarationsOf(selector: string): string {
  const rule = new RegExp(`(?:^|\\n)[^{}\\n]*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^{}\\n]*\\{([^}]*)\\}`).exec(COMPARE_CSS);
  if (rule === null) throw new Error(`no rule for ${selector}`);
  return rule[1]!;
}

describe('the lines of the commands in the Compare tab', () => {
  it('break at a space first, and inside a word only when the word is wider than the line (the code rule of the page breaks anywhere)', () => {
    const rule = declarationsOf('[data-part="cmp-command"] code');
    expect(rule).toContain('word-break:normal');
    expect(rule).toContain('overflow-wrap:break-word');
    expect(rule).not.toContain('break-all');
  });
});
