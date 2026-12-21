import { describe, expect, it } from 'vitest';
import { ReportSchema } from '../src/index';
import { build, raw, type Raw } from './report-builder-helpers';

/** A raw of one screen width that has its own picture, as a page pass hands it over. */
const pictured = (viewport: number, over: Partial<Raw> = {}): Raw => {
  const path = `screenshots/a@${viewport}.png`;
  return raw({ viewport, evidence: { screenshot: path, pictures: [{ path, viewport, box: true }] }, ...over });
};

describe('buildReport pictures of a finding (D410)', () => {
  it('a finding at several widths keeps the picture of each, narrowest first, whichever pass ended first', () => {
    const f = build([pictured(1440), pictured(375), pictured(768)]).findings[0]!;
    expect(f.evidence.pictures?.map((p) => [p.viewport, p.path])).toEqual([
      [375, 'screenshots/a@375.png'],
      [768, 'screenshots/a@768.png'],
      [1440, 'screenshots/a@1440.png'],
    ]);
    expect(f.evidence.screenshot).toBe('screenshots/a@375.png');
  });

  it('keeps one picture of a width that two passes took one of', () => {
    const flows = 'screenshots/a@375-flows.png';
    const f = build([pictured(375), raw({ specId: 'b', evidence: { screenshot: flows, pictures: [{ path: flows, viewport: 375, box: true }] } })]).findings[0]!;
    expect(f.evidence.pictures).toHaveLength(1);
  });

  it('takes the picture of a wider pass when the narrowest one has none', () => {
    const f = build([raw({ evidence: { screenshot: 'screenshots/a.png' } }), pictured(768)]).findings[0]!;
    expect(f.evidence.screenshot).toBe('screenshots/a.png');
    expect(f.evidence.pictures?.map((p) => p.viewport)).toEqual([768]);
  });

  it('takes no picture of another URL of the route', () => {
    const f = build([pictured(375), pictured(768, { url: 'http://localhost:3100/other' })]).findings[0]!;
    expect(f.evidence.pictures?.map((p) => p.viewport)).toEqual([375]);
  });

  it('a finding with no picture has no pictures key', () => {
    expect(build([raw({ evidence: { screenshot: 'screenshots/a.png' } })]).findings[0]!.evidence).not.toHaveProperty('pictures');
  });

  it('ReportSchema keeps the pictures of a report read back from disk', () => {
    const report = build([pictured(375, { evidence: { pictures: [{ path: 'screenshots/a@375.png', viewport: 375, box: false, edge: 375 }] } })]);
    const read = ReportSchema.parse(JSON.parse(JSON.stringify(report)));
    expect(read.findings[0]!.evidence.pictures).toEqual([{ path: 'screenshots/a@375.png', viewport: 375, box: false, edge: 375 }]);
  });
});
