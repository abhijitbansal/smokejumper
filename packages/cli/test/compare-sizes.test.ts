import { describe, expect, it } from 'vitest';
import type { Report, RunScreen } from '@smokejumper/core';
import { renderHtml, type ComparedRun } from '@smokejumper/report';
import { notesOf, sizesChanged } from '../src/compare/notes';
import { recordOf, type RunRec } from '../src/compare/record';
import { compareRuns } from '../src/compare/rule';
import { compareLines } from '../src/compare/text';
import { runCli } from '../src/program';
import { pageOf } from './analyze-fixture';
import { overflow, reportOn, writeDays } from './compare-world';
import { fakeIo } from './fake-io';

const at = (name: string, width: number, height: number): RunScreen => ({ name, width, height });
const OLD = [at('phone', 375, 812), at('tablet', 768, 900), at('1440px', 1440, 900)];
const NEW = [at('phone', 375, 812), at('tablet', 768, 1024), at('macbook-16', 1728, 1117)];

/** A run of `/a` at the widths of `screens`; `recorded` false leaves `run.screens` out, as a run of 0.3 does. */
function runAt(day: number, screens: readonly RunScreen[], { recorded = true, findingAt = [] as number[] } = {}): Report {
  const report = reportOn({
    day,
    findings: findingAt.map((width, i) => overflow(i + 1, { viewports: [width] })),
    pages: screens.map((s) => pageOf('/a', s.width)),
  });
  if (recorded) report.run.screens = [...screens];
  return report;
}
const rec = (day: number, screens: readonly RunScreen[], over: Parameters<typeof runAt>[2] = {}): RunRec => recordOf(runAt(day, screens, over));

/** One comparison as the terminal and the page get it: the notes and the changed sizes are what `compareOne` puts in it. */
function compared(then: RunRec, now: RunRec): ComparedRun {
  const none = { rows: [], total: 0 };
  const sizes = sizesChanged(then, now);
  return {
    ref: then.ref, startedAt: then.startedAt, command: then.command, baseURL: then.baseURL, toolVersion: then.toolVersion, verdict: 'PASS', how: 'group',
    fresh: none, fixed: none, nowGating: none, still: 0, nowIgnored: 0, unseen: 0, notCompared: 0,
    notChecked: { problems: 0, pages: 0, widths: 0, checks: 0, flows: 0, rules: 0, cut: 0 },
    slower: none, faster: none, transferCompared: true, config: none, notes: notesOf(then, now),
    ...(sizes === null ? {} : { sizes }),
  };
}

const noteIn = (lines: string[]): string => lines.find((line) => line.startsWith('note: ')) ?? '';
function noteOnPage(then: RunRec, now: RunRec): string {
  const html = renderHtml(runAt(2, NEW), { compare: { runs: [compared(then, now)], selected: then.ref, history: [], historyCut: false, trends: [], trendsTotal: 0 } });
  return /<li data-note="viewports">([^<]*)<\/li>/.exec(html)?.[1] ?? '';
}

describe('a comparison of runs at other screen sizes (D411)', () => {
  it('calls a problem at a width this run did not load "not checked", never "fixed"', () => {
    const comparison = compareRuns(rec(1, OLD, { findingAt: [1440] }), rec(2, NEW));
    expect(comparison.fixed).toHaveLength(0);
    expect(comparison.notChecked).toBe(1);
    // control: at a width both runs loaded, the same problem is gone and is called fixed
    expect(compareRuns(rec(1, OLD, { findingAt: [375] }), rec(2, NEW)).fixed).toHaveLength(1);
  });

  it('says which sizes are new, which are gone and which changed height', () => {
    expect(sizesChanged(rec(1, OLD), rec(2, NEW))).toEqual({
      added: [{ width: 1728, name: '16-inch MacBook Pro' }],
      removed: [{ width: 1440, name: null }],
      resized: [{ width: 768, name: 'tablet', then: 900, now: 1024 }],
    });
  });

  it('counts a width at which the site refused every page as not used by that run', () => {
    const now = runAt(2, OLD);
    now.pages = now.pages.map((p) => (p.viewport === 1440 ? { ...p, incomplete: ['refused'] } : p));
    expect(sizesChanged(rec(1, OLD), recordOf(now))).toEqual({ added: [], removed: [{ width: 1440, name: null }], resized: [] });
  });

  it('says nothing of a height one of the two runs did not record', () => {
    expect(sizesChanged(rec(1, OLD, { recorded: false }), rec(2, NEW))!.resized).toEqual([]);
    expect(sizesChanged(rec(1, NEW, { recorded: false }), rec(2, NEW))).toBeNull();
  });

  it('has the note when only a height changed', () => {
    const lower = [at('phone', 375, 812), at('tablet', 768, 900)];
    const higher = [at('phone', 375, 812), at('tablet', 768, 1024)];
    // the reports of this world record no `run.looked`, so `no-record` stands after it
    expect(notesOf(rec(1, lower), rec(2, higher))).toEqual(['viewports', 'no-record']);
    expect(notesOf(rec(1, higher), rec(2, higher))).toEqual(['no-record']);
  });

  it('`compare` prints the sizes of two runs on disk, and counts the problem at the dropped width as not checked', async () => {
    const day = (n: number, screens: readonly RunScreen[], findingAt: number[] = []) => ({
      day: n,
      findings: findingAt.map((width) => overflow(1, { viewports: [width] })),
      pages: screens.map((s) => pageOf('/a', s.width)),
      over: { run: runAt(n, screens).run },
    });
    const { cwd } = await writeDays([day(3, OLD, [1440]), day(9, NEW)]);
    const io = fakeIo(cwd);
    expect(await runCli(['compare'], io.io)).toBe(0);
    const lines = io.stdout().split('\n');
    expect(noteIn(lines)).toContain('new in this run: 16-inch MacBook Pro (1728 px); not used in this run: 1440 px');
    expect(lines).toContain('fixed: none');
    expect(lines.find((line) => line.startsWith('not checked in this run: '))).toContain('not checked in this run: 1 finding');
  });

  it('writes the sizes in words in the terminal', () => {
    const lines = compareLines(compared(rec(1, OLD), rec(2, NEW)), 'now');
    expect(noteIn(lines)).toBe(
      'note: the two runs used different screen sizes; new in this run: 16-inch MacBook Pro (1728 px); not used in this run: 1440 px; tablet (768 px) was 900 high in the earlier run and is 1024 high now',
    );
  });

  it('writes the sizes in words on the page', () => {
    expect(noteOnPage(rec(1, OLD), rec(2, NEW))).toBe(
      'The two runs used different screen sizes. New in this run: 16-inch MacBook Pro (1728 px). Not used in this run: 1440 px. Only a problem at a size that both used can be called fixed. tablet (768 px) was 900 high in the earlier run and is 1024 high now, so a problem there can come or go with no change to the app.',
    );
  });

  it('does not say the sizes differ when only a height did', () => {
    const lower = [at('phone', 375, 812), at('tablet', 768, 900)];
    const higher = [at('phone', 375, 812), at('tablet', 768, 1024)];
    expect(noteOnPage(rec(1, lower), rec(2, higher))).toBe('tablet (768 px) was 900 high in the earlier run and is 1024 high now, so a problem there can come or go with no change to the app.');
  });

  it('lists at most eight of the new sizes and counts the rest, and takes a name of a report as text', () => {
    const many = Array.from({ length: 11 }, (_, i) => at(i === 0 ? '<b>x</b>' : `s${i}`, 1000 + i, 700));
    const note = noteOnPage(rec(1, NEW), rec(2, many));
    expect(note).toContain('&lt;b&gt;x&lt;/b&gt; (1000 px), s1 (1001 px)');
    expect(note).toContain('s7 (1007 px) and 3 more.');
    expect(note).not.toContain('s8');
  });
});
