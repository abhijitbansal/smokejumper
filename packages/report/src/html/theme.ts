import type { Level } from '../classify';

/** The colours the page reads, by name; `css.ts` writes `var(--sj-<name>)` and holds no colour of its own. */
export const TOKEN_NAMES = ['bg', 'surface', 'ink', 'muted', 'line', 'must', 'should', 'look', 'ignored', 'pass', 'fail', 'incomplete', 'ai', 'focus'] as const;
export type TokenName = (typeof TOKEN_NAMES)[number];

export interface Theme {
  name: string;
  /** `#rrggbb` */
  light: Record<TokenName, string>;
  dark: Record<TokenName, string>;
  /** system font stacks; no web font */
  fonts: { text: string; figures: string };
  /** one SVG path each, in a 16x16 box, drawn with fill-rule evenodd */
  icons: Record<Level | 'pass' | 'fail' | 'incomplete' | 'ai', string>;
  /** the layout picked from the mockups; the builder writes the markup and the CSS of the picked value only */
  layout: {
    overview: 'stack' | 'split';
    findings: 'cards' | 'rows';
    performance: 'table' | 'cards';
    fixesShown: number;
    thumbWidth: number;
    legend: 'all' | 'present';
  };
  /** `plate` and `mark` hold the light values; the dark pair is in the SVG text of the favicon. `path` is its inner markup. */
  favicon: { plate: string; mark: string; path: string };
}

/** The pick of Task 6: M3 "dispatch-field-report", a field report on paper, with the parachute favicon. */
export const THEME: Theme = {
  name: 'dispatch-field-report',
  light: {
    bg: '#f8f3ea', surface: '#efe8da', ink: '#1d1914', muted: '#574e42', line: '#d3c8b3',
    must: '#ad2809', should: '#7a5000', look: '#17566a', ignored: '#625a4e',
    pass: '#2a6a2c', fail: '#a3260a', incomplete: '#69488a', ai: '#3a47b0', focus: '#1d1914',
  },
  dark: {
    bg: '#16130f', surface: '#221d17', ink: '#f0e8da', muted: '#b5aa98', line: '#3a3226',
    must: '#ff9a7a', should: '#e8b85c', look: '#7fc3d4', ignored: '#b0a591',
    pass: '#8bd08a', fail: '#ff9a7a', incomplete: '#c8abe6', ai: '#a9b4ff', focus: '#f0e8da',
  },
  fonts: {
    text: '"Iowan Old Style", "Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif',
    figures: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  },
  // the four level shapes differ in silhouette (octagon, triangle, diamond, ring), so a level reads without colour
  icons: {
    must: 'M5.2 1h5.6L15 5.2v5.6L10.8 15H5.2L1 10.8V5.2zM7.2 4h1.6v5H7.2zM7.2 10.4h1.6V12H7.2z',
    should: 'M8 1.4 15.2 14H.8zM7.2 6h1.6v4H7.2zM7.2 11h1.6v1.6H7.2z',
    look: 'M8 1 15 8 8 15 1 8zM8 6.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4z',
    ignored: 'M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zm0 1.5a5 5 0 1 1 0 10A5 5 0 0 1 8 3zM5 7.3h6v1.4H5z',
    pass: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm3.3 4.6 1 1L7.2 11.8 4.4 9l1-1 1.8 1.8z',
    fail: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zM5.6 4.6 8 7l2.4-2.4 1 1L9 8l2.4 2.4-1 1L8 9l-2.4 2.4-1-1L7 8 4.6 5.6z',
    incomplete: 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 1.6v10.8a5.4 5.4 0 0 1 0-10.8z',
    ai: 'M8 1l1.7 4.3L14 7l-4.3 1.7L8 13 6.3 8.7 2 7l4.3-1.7zM13 11l.7 1.3L15 13l-1.3.7L13 15l-.7-1.3L11 13l1.3-.7z',
  },
  layout: { overview: 'stack', findings: 'cards', performance: 'table', fixesShown: 4, thumbWidth: 180, legend: 'all' },
  favicon: {
    plate: '#1f3350',
    mark: '#ffffff',
    path:
      '<path class="m" d="M4 14a12 10 0 0 1 24 0c-1.3-1.5-2.8-1.5-4 0-1.3-1.5-2.7-1.5-4 0-1.3-1.5-2.7-1.5-4 0-1.3-1.5-2.7-1.5-4 0-1.3-1.5-2.7-1.5-4 0z"/>' +
      '<path class="s" stroke-width="1.6" d="M5 15 16 25M27 15 16 25M16 15v10"/>' +
      '<circle class="m" cx="16" cy="26.5" r="2.2"/>',
  },
};

const declarations = (colours: Record<TokenName, string>): string => TOKEN_NAMES.map((name) => `--sj-${name}:${colours[name]}`).join(';');

/** `:root` with the light tokens, then the same tokens with the dark values inside the dark media query. */
export function themeCss(theme: Theme): string {
  return `:root{color-scheme:light dark;${declarations(theme.light)}}\n@media (prefers-color-scheme:dark){:root{${declarations(theme.dark)}}}`;
}
