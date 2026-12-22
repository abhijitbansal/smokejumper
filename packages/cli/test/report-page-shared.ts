import type { Page } from 'playwright';
import type { Finding, Report } from '@smokejumper/core';
import { THEME } from '@smokejumper/report';
import { catchAllReport, sheetReport } from './report-fixture';

// The colours are the light tokens of the theme (Task 8): the page holds none of its own. The tabs still use the 0.2 names, which map to
// tokens: ground to bg, hair to line, track to surface, band to line, band-edge to muted, crit to must (three different colours for the
// strip, its band and the band's edge). Task 9 renames them and rewrites these tests for the new page; the colour tests (ink on white, the
// band and its edge, the green run with nothing red) are replaced by the browser colour tests of Task 15, so these are superseded by D320.
// They are kept until then on purpose, as a guard that the interim 0.2 page takes every colour from THEME.
export const rgbOf = (hex: string): string => `rgb(${[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`;

export const INK = rgbOf(THEME.light.ink);

export const GROUND = rgbOf(THEME.light.bg);

export const CRITICAL_RED = rgbOf(THEME.light.must);

export const BAND = rgbOf(THEME.light.line);

export const BAND_EDGE = rgbOf(THEME.light.muted);

export const WIDE = 1440;

export const HEIGHT = 900;

export const PHONE_HEIGHT = 667;

export const RIGHT_MARGIN_MAX = 60;

export const TABS = ['overview', 'findings', 'compare', 'routes', 'performance', 'network', 'anomalies', 'review'] as const;

/** Draws the page in a wide fallback face (the context must have been opened with `bypassCSP`, or the style tag is refused). */
export const useWideFace = async (page: Page): Promise<void> => {
  await page.addStyleTag({ content: '*{font-family:Verdana,"DejaVu Sans",sans-serif!important}' });
};

/** A pattern route crawled at three URLs, with one finding at the first: its card lists that one URL, which the route does not say. */
export const catchAll = catchAllReport({ urls: 3, findingAt: 1 });

/**
 * Three Must fix overflow findings on three routes, in the order /c, /a, /b: by route that is a, b, c; by screen size (c at 375, b at
 * 768, a at 1440) it is c, b, a. They share a level and a category, so they sit in one list and the sort moves them inside it.
 */
export function sortReport(): Report {
  const base = sheetReport();
  const overflow = (id: string, route: string, viewports: number[]): Finding => ({
    id, fingerprint: id.padEnd(64, 'a'), groupKey: id.padEnd(64, 'b'), source: 'overflow', severity: 'high', status: 'new', gating: true,
    route, url: `http://localhost:3100${route}`, viewports, message: `Text is clipped on ${route}`, selector: '.card', evidence: { screenshot: `screenshots/${id}.png` },
  });
  const findings = [overflow('sortc0000001', '/c', [375]), overflow('sorta0000002', '/a', [1440]), overflow('sortb0000003', '/b', [768])];
  return { ...base, findings, summary: { ...base.summary, findings: 3, gating: 3, new: 3, baseline: 0, suppressed: 0 } };
}
