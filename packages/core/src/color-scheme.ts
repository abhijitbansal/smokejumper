/** Dark mode (D572): which passes a page gets for its `colorSchemes`, and how a report says which scheme saw what. */
import type { ColorScheme } from '@smokejumper/spec';
import { ranChecks } from './run-counts';
import type { Finding, FindingSource, PageResult } from './types';

/** What stands after the sizes of a finding that dark passes alone saw. */
export const darkWords = ({ colorSchemes }: Pick<Finding, 'colorSchemes'>): string => (colorSchemes === undefined ? '' : ' (dark only)');

const passOf = (p: PageResult): string => JSON.stringify([p.kind, p.route, p.url, p.viewport, p.specId ?? '']);

/** The dark passes that ran beside a light one of the same page and width: they were checked and not measured. */
export function besideLight(pages: readonly PageResult[]): ReadonlySet<PageResult> {
  const light = new Set(pages.filter((p) => p.colorScheme === undefined).map(passOf));
  return new Set(pages.filter((p) => p.colorScheme !== undefined && light.has(passOf(p))));
}

/** The passes a reader of numbers takes: each page and width once. */
export function measuredPasses(pages: readonly PageResult[]): PageResult[] {
  const beside = besideLight(pages);
  return pages.filter((p) => !beside.has(p));
}

/**
 * Whether the run checked the route in dark and never read it in light for this check: a finding of dark alone then says nothing
 * of whether light shows the fault too (D620). A light pass that was refused, did not load or did not finish the check read nothing.
 */
export function readInDarkAlone(pages: readonly PageResult[], route: string, source: FindingSource): boolean {
  const passes = pages.filter((p) => p.kind === 'page' && p.route === route);
  const read = (p: PageResult) => ranChecks(p) && p.status !== null && p.status < 400 && !(p.unfinished ?? p.incomplete ?? []).includes(source);
  return passes.some((p) => p.colorScheme === 'dark') && !passes.some((p) => p.colorScheme === undefined && read(p));
}

export interface ScreenPass {
  width: number;
  /** absent on a light pass */
  colorScheme?: 'dark';
  /** a dark pass of a page that is also checked in light: it is not measured, and reads no links for the crawl */
  beside?: true;
  /** the widest screen of the passes that are measured */
  widest: boolean;
}

/** The key of a pass with its scheme, so that a dark picture or log does not overwrite the light one. */
export const passKey = (key: string, pass: { colorScheme?: 'dark' }): string => (pass.colorScheme ? `${key}-${pass.colorScheme}` : key);

/**
 * The passes of a page: each width in the scheme that leads, which is light when it is asked for, and dark beside light at
 * the narrowest and the widest width only. The light passes come first, so the first pass of a page is one that leads.
 */
export function screenPasses(widths: readonly number[], schemes: readonly ColorScheme[] = ['light']): ScreenPass[] {
  const dark = schemes.includes('dark') ? { colorScheme: 'dark' as const } : {};
  const light = schemes.includes('light');
  const widest = Math.max(...widths);
  const lead = widths.map((width): ScreenPass => ({ width, ...(light ? {} : dark), widest: width === widest }));
  if (!light || !schemes.includes('dark')) return lead;
  const ends = [...new Set([Math.min(...widths), widest])];
  return [...lead, ...ends.map((width): ScreenPass => ({ width, colorScheme: 'dark', beside: true, widest: false }))];
}
