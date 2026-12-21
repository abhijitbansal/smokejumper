import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { crawlExtras, crawlReport, PREVIOUS_ROWS, REPORT_LIMIT_BYTES, tabKb } from './size-fixture';

describe('the size of the report of a 300-route crawl', () => {
  it('the report of a 300-route crawl stays under 10 MiB (D361)', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(REPORT_LIMIT_BYTES).toBe(10 * 1024 * 1024);
    expect(Buffer.byteLength(html, 'utf8')).toBeLessThan(REPORT_LIMIT_BYTES);
    expect(html.match(/ data-finding="/g)).toHaveLength(200); // control: the findings are all there
    expect(html.match(/class="thumb"/g)).toHaveLength(900);
  });

  it('the 20 worse pages of the previous run are in the report, and the report is still under the limit', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(html.match(/ data-previous-page="/g)).toHaveLength(PREVIOUS_ROWS);
    expect(Buffer.byteLength(html, 'utf8')).toBeLessThan(REPORT_LIMIT_BYTES);
  });

  it('the same report and extras give the same bytes', () => {
    expect(renderHtml(crawlReport(), crawlExtras())).toBe(renderHtml(crawlReport(), crawlExtras()));
  });

  it('the Anomalies and Review tabs of a run without either are small', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(tabKb(html, 'anomalies')).toBeLessThan(2);
    expect(tabKb(html, 'review')).toBeLessThan(2);
  });
});
