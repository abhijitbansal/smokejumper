import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { crawlExtras, crawlReport, tabKb } from './size-fixture';

const TWO_MIB = 2 * 1024 * 1024;

describe('the size of the report of a 300-route crawl', () => {
  it('the report of a 300-route crawl stays under 2 MiB', () => {
    const html = renderHtml(crawlReport(), crawlExtras());
    expect(Buffer.byteLength(html, 'utf8')).toBeLessThan(TWO_MIB);
    expect(html.match(/ data-finding="/g)).toHaveLength(200); // control: the findings are all there
    expect(html.match(/class="thumb"/g)).toHaveLength(900);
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
