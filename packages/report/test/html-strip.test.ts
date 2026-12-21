import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { CSS } from '../src/html/css';
import { SCRIPT } from '../src/html/script';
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

  describe('the arrow, the search and the open tab (D385)', () => {
    const navOf = (): string => /<nav class="tabs"[\s\S]*?<\/nav>/.exec(renderHtml(pageReport(), { compare: compareOf([busyRun(2)]) }))![0];
    /** The declarations of the rule of exactly this selector in the sheet, or '' when there is none. */
    const ruleOf = (selector: string): string => {
      const sheet = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
      const found = [...sheet.matchAll(/(?<=^|[{}])([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.trim() === selector).map((m) => m[2]!);
      return found.join(';');
    };

    it('puts the tabs in a strip of their own, a real button after it and the search outside it', () => {
      const nav = navOf();
      expect(nav).toMatch(/^<nav class="tabs" aria-label="[^"]*"><div class="tabs-wrap"><div class="tabs-strip"><ul>/);
      expect(nav).toContain(`</ul></div><button type="button" class="tabs-next" aria-label="${COPY.shell.tabsNext}" hidden>`);
      expect(nav.indexOf('</button>')).toBeLessThan(nav.indexOf('<div class="tools"')); // the search is a sibling of the strip, not inside it
      expect(nav.slice(nav.indexOf('<div class="tabs-strip">'), nav.indexOf('</ul></div>'))).not.toContain('class="tools"');
    });

    it('scrolls the strip and not the bar, so the search holds still: no sticky tools, no scroll on the nav', () => {
      expect(ruleOf('.tabs-strip')).toContain('overflow-x:auto');
      expect(CSS).not.toMatch(/\.tabs\{[^}]*overflow-x/);
      expect(CSS).not.toMatch(/\.tools\{[^}]*position:sticky/);
    });

    it('draws the arrow as a button that takes the pointer, from the tokens, with no pseudo element left', () => {
      const rule = ruleOf('.tabs-next');
      expect(rule).toContain('position:absolute');
      expect(rule).toContain('var(--ink)');
      expect(rule).toContain('var(--ground)');
      expect(rule).not.toContain('pointer-events:none');
      expect(rule).not.toMatch(/#[0-9a-f]{3,6}\b/i);
      expect(CSS).not.toContain('.tabs ul::after');
      expect(CSS.slice(CSS.indexOf('@media print'))).toContain('.tabs-next{display:none}');
    });

    it('the script scrolls the strip by the arrow, shows the arrow only while there is more, and keeps the open tab in view when the window changes', () => {
      expect(SCRIPT).toContain("querySelector('.tabs-next')");
      expect(SCRIPT).toMatch(/next\.hidden = !more/);
      expect(SCRIPT).toMatch(/next\.addEventListener\('click'/);
      expect(SCRIPT).toMatch(/window\.addEventListener\('resize', function \(\) \{\s*strip\(\);\s*keepInView\(\);/);
    });
  });

  it('shows the Compare count as two words and names it in full, and names no other tab', () => {
    const html = renderHtml(pageReport(), { compare: compareOf([busyRun(2)]) });
    const nav = /<nav class="tabs"[\s\S]*?<\/nav>/.exec(html)![0];
    expect(nav).toContain('<a href="#compare" aria-label="Compare 2 new problems">Compare <span class="tab-c">2 new</span></a>');
    expect(nav.match(/aria-label="[^"]*">/g)).toHaveLength(2); // the nav's own label and the one tab
  });
});
