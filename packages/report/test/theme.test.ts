import { describe, expect, it } from 'vitest';
import { LEVELS } from '../src/classify';
import { renderHtml } from '../src/html';
import { CSS } from '../src/html/css';
import { THEME, themeCss, TOKEN_NAMES } from '../src/html/theme';
import { finding, report } from './helpers';

/** WCAG 2.x relative luminance and contrast ratio of two `#rrggbb` colours. */
function luminance(hex: string): number {
  const channel = (at: number): number => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe('contrast (the test helper)', () => {
  it('is 21 for black on white and 1 for a colour on itself', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#336699', '#336699')).toBeCloseTo(1, 5);
  });
  it('is 4.48 for #777777 on white (a known pair under the 4.5 bar)', () => {
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
  });
});

describe('THEME', () => {
  it.each(['light', 'dark'] as const)('every %s token is a six-digit hex colour', (scheme) => {
    for (const name of TOKEN_NAMES) expect(THEME[scheme][name], name).toMatch(/^#[0-9a-f]{6}$/);
  });

  it.each(['light', 'dark'] as const)('in %s, text and every state colour reach 4.5:1 on the page and on a surface', (scheme) => {
    const t = THEME[scheme];
    for (const name of ['ink', 'muted', 'must', 'should', 'look', 'ignored', 'pass', 'fail', 'incomplete', 'ai', 'critHigh', 'critLow'] as const) {
      expect(contrast(t[name], t.bg), `${name} on bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t[name], t.surface), `${name} on surface`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(['light', 'dark'] as const)('in %s, the focus ring reaches 3:1 on the page and on a surface', (scheme) => {
    const t = THEME[scheme];
    expect(contrast(t.focus, t.bg)).toBeGreaterThanOrEqual(3);
    expect(contrast(t.focus, t.surface)).toBeGreaterThanOrEqual(3);
  });

  it('the four levels have four different icon shapes', () => {
    expect(new Set(LEVELS.map((l) => THEME.icons[l])).size).toBe(4);
  });

  it('the layout numbers are in range', () => {
    expect(THEME.layout.fixesShown).toBeGreaterThanOrEqual(1);
    expect(THEME.layout.fixesShown).toBeLessThanOrEqual(5);
    expect(THEME.layout.thumbWidth).toBeGreaterThanOrEqual(120);
    expect(THEME.layout.thumbWidth).toBeLessThanOrEqual(480);
  });

  it('holds the values of the pick: M3 dispatch, four fixes, 180 px thumbnails, the whole legend', () => {
    expect(THEME).toMatchObject({
      name: 'dispatch-field-report',
      light: { bg: '#f8f3ea', ink: '#1d1914', must: '#ad2809' },
      dark: { bg: '#16130f', ink: '#f0e8da', must: '#ff9a7a' },
      layout: { overview: 'stack', findings: 'cards', performance: 'table', fixesShown: 4, thumbWidth: 180, legend: 'all' },
      favicon: { plate: '#1f3350', mark: '#ffffff' },
    });
  });
});

describe('themeCss', () => {
  it('writes every token once per scheme', () => {
    const css = themeCss(THEME);
    for (const name of TOKEN_NAMES) expect(css.split(`--sj-${name}:`).length - 1, name).toBe(2);
  });

  it('writes the light values on :root and the dark values in the dark media block', () => {
    const css = themeCss(THEME);
    const dark = css.slice(css.indexOf('@media (prefers-color-scheme:dark)'));
    expect(css.slice(0, css.indexOf('@media')).includes(`--sj-bg:${THEME.light.bg}`)).toBe(true);
    expect(dark).toContain(`--sj-bg:${THEME.dark.bg}`);
    expect(dark).not.toContain(THEME.light.bg);
  });
});

describe('the page takes its colours from the theme', () => {
  it('the stylesheet has no colour of its own', () => {
    expect(CSS).toContain(themeCss(THEME)); // control: the replace below removes something
    expect(CSS.replace(themeCss(THEME), '')).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
  });

  it('no tab writes a colour into the page', () => {
    const html = renderHtml(report([finding()]));
    const body = html.slice(html.indexOf('</style>'));
    expect(body).not.toMatch(/style="[^"]*(#[0-9a-f]{3,8}\b|rgba?\(|hsla?\()/i);
  });

  it('the page carries the theme colours in its stylesheet (control for the test above)', () => {
    const html = renderHtml(report([finding()]));
    expect(html.slice(0, html.indexOf('</style>'))).toContain(`--sj-must:${THEME.light.must}`);
  });
});
