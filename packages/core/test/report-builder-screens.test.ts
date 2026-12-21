import { describe, expect, it } from 'vitest';
import { screensOf } from '@smokejumper/spec';
import { buildReport } from '../src/index';
import { meta, outcome, pageOf } from './report-builder-helpers';

const built = (widths: number[], screens = screensOf(['macbook-16', 'phone', { name: 'classic', width: 1600, height: 1200 }])) =>
  buildReport(outcome([], { pages: widths.map((viewport) => pageOf({ viewport })) }), { ...meta, screens }, { baseline: null, specs: [] });

describe('run.screens (D411)', () => {
  it('lists the screens that a page was opened at, narrowest first, each width once', () => {
    expect(built([1728, 375, 1728]).run.screens).toEqual([
      { name: 'phone', width: 375, height: 812 },
      { name: 'macbook-16', width: 1728, height: 1117 },
    ]);
  });

  it('names a width of a page that the run has no screen for by its size', () => {
    expect(built([1100]).run.screens).toEqual([{ name: '1100px', width: 1100, height: 900 }]);
  });

  it('keeps the first 50 widths, so the report can be read back', () => {
    const widths = Array.from({ length: 60 }, (_, i) => 1000 + i);
    const screens = built(widths).run.screens ?? [];
    expect([screens.length, screens[0]!.width, screens.at(-1)!.width]).toEqual([50, 1000, 1049]);
  });

  it('writes no key for a run that opened no page, or that was given no screens', () => {
    expect(built([]).run).not.toHaveProperty('screens');
    expect(buildReport(outcome([], { pages: [pageOf()] }), meta, { baseline: null, specs: [] }).run).not.toHaveProperty('screens');
  });
});
