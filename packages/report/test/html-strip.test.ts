import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { CSS } from '../src/html/css';
import { busyRun, compareOf, pageReport } from './compare-fixture';

/** The rule of one tab at the widest layout (the rules for narrower screens come later in the sheet and override it). */
const baseTabRule = (): string => /\.tabs a\{display:block;[^}]*\}/.exec(CSS)![0];

describe('the strip of the tabs', () => {
  it('leaves 12 px at each side of a tab and keeps the letters at 17 px, so that eight tabs fit at 1280 px (a smaller letter is not the way)', () => {
    const rule = baseTabRule();
    expect(rule).toContain('padding:12px 12px 9px');
    expect(rule).toContain('font-size:17px');
  });

  it('keeps 4 px before the count of a tab', () => {
    expect(/\.tabs a \.tab-c\{margin-left:(\d+)px/.exec(CSS)![1]).toBe('4');
    expect(/\.tabs a b\{margin-left:(\d+)px/.exec(CSS)![1]).toBe('4');
  });

  it('shows the Compare count as two words and names it in full, and names no other tab', () => {
    const html = renderHtml(pageReport(), { compare: compareOf([busyRun(2)]) });
    const nav = /<nav class="tabs"[\s\S]*?<\/nav>/.exec(html)![0];
    expect(nav).toContain('<a href="#compare" aria-label="Compare 2 new problems">Compare <span class="tab-c">2 new</span></a>');
    expect(nav.match(/aria-label="[^"]*">/g)).toHaveLength(2); // the nav's own label and the one tab
  });
});
