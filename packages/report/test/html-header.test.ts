import type { Finding, Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { dataValues, finding, report, textOf } from './helpers';

/** The header element of a page, tags and all. */
const headerOf = (html: string): string => /<header class="top">[\s\S]*?<\/header>/.exec(html)?.[0] ?? '';
/** What the stats line says for one stat, as a reader sees it. */
const statOf = (html: string, name: string): string | undefined => {
  const hit = new RegExp(`<li data-stat="${name}">([\\s\\S]*?)</li>`).exec(headerOf(html));
  return hit === null ? undefined : textOf(hit[1]!);
};
/** The value of an attribute as the browser reads it (the five entities `escapeHtml` writes, decoded). */
const decode = (value: string): string => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const withBase = (baseURL: string, over: Partial<Report> = {}): Report => {
  const base = report(over.findings ?? [finding()]);
  return { ...base, run: { ...base.run, baseURL }, ...over };
};

/** Three URLs on two routes at two screen sizes: 5 passes, one of them skipped, so 4 checks. */
function crawled(findings: Finding[]): Report {
  const base = report(findings);
  const pass = (route: string, path: string, viewport: number, skipped?: 'time'): Report['pages'][number] => ({
    ...base.pages[0]!, route, url: `http://localhost:3100${path}`, viewport, ...(skipped === undefined ? {} : { skipped }),
  });
  return {
    ...base,
    pages: [pass('/a', '/a', 375), pass('/a', '/a', 1440), pass('/p/[id]', '/p/1', 375), pass('/p/[id]', '/p/1', 1440), pass('/p/[id]', '/p/2', 375, 'time')],
  };
}

const group = (id: string, over: Partial<Finding>): Finding =>
  finding({ id, fingerprint: id.padEnd(64, 'a'), groupKey: id.padEnd(64, 'b'), ...over });

describe('the header names what was scanned, right under the title', () => {
  it('shows the base URL as a real link after the title and before the stats and the run facts', () => {
    const html = renderHtml(withBase('https://shop.example.test:8443/app'));
    const head = headerOf(html);
    expect(head).toContain('<h1>Run result report</h1>');
    const link = /<a class="scanned-url"[^>]*>/.exec(head)?.[0] ?? '';
    expect(link).toContain('href="https://shop.example.test:8443/app"');
    expect(link).toContain('title="https://shop.example.test:8443/app"');
    expect(textOf(/<a class="scanned-url"[^>]*>([\s\S]*?)<\/a>/.exec(head)?.[1] ?? '')).toBe('https://shop.example.test:8443/app');
    expect(head.indexOf('<h1>')).toBeLessThan(head.indexOf('data-part="scanned"'));
    expect(head.indexOf('data-part="scanned"')).toBeLessThan(head.indexOf('data-part="run-stats"'));
    expect(head.indexOf('data-part="run-stats"')).toBeLessThan(head.indexOf('data-part="mode-toggle"')); // the stats end the title block; the side column follows
  });

  it('opens the link in a new tab without handing the page its opener', () => {
    const link = /<a class="scanned-url"[^>]*>/.exec(headerOf(renderHtml(withBase('http://localhost:3100'))))?.[0] ?? '';
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
  });

  it('writes a hostile base URL as text in the link, its address and its title, never as markup', () => {
    const hostile = 'http://evil.test/"><img src=x onerror=alert(1)>?q=<script>alert(1)</script>&a=\'b\'';
    const html = renderHtml(withBase(hostile));
    const head = headerOf(html);
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>alert');
    expect(head).toContain('&lt;img src=x onerror=alert(1)&gt;');
    const attrs = /<a class="scanned-url" href="([^"]*)" title="([^"]*)"/.exec(head);
    expect(attrs).not.toBeNull();
    expect(decode(attrs![1]!)).toBe(hostile);
    expect(decode(attrs![2]!)).toBe(hostile); // control: the whole value survives the attribute, so the full text is in the title
  });

  it('shows a base URL that is not http or https as plain text with no link', () => {
    const html = renderHtml(withBase('javascript:alert(1)'));
    const head = headerOf(html);
    expect(head).not.toMatch(/<a[^>]*href="javascript:/i);
    expect(head).not.toContain('<a class="scanned-url"');
    expect(textOf(/data-part="scanned"[^>]*>([\s\S]*?)<\/p>/.exec(head)?.[1] ?? '')).toBe('Scanned javascript:alert(1)');
  });

  it('says not recorded when the report has no base URL', () => {
    const head = headerOf(renderHtml(withBase('')));
    expect(textOf(/data-part="scanned"[^>]*>([\s\S]*?)<\/p>/.exec(head)?.[1] ?? '')).toBe('Scanned not recorded');
    expect(head).not.toContain('<a class="scanned-url"');
  });

  it('keeps the full text of a very long URL in the title and the link text, for the style to clamp', () => {
    const long = `https://example.test/${'segment/'.repeat(80)}end`;
    const head = headerOf(renderHtml(withBase(long)));
    expect(head).toContain(`title="${long}"`);
    expect(textOf(/<a class="scanned-url"[^>]*>([\s\S]*?)<\/a>/.exec(head)?.[1] ?? '')).toBe(long);
  });
});

describe('the header shows the site: its icon, its title and its tagline (D543)', () => {
  const withSite = (site: Report['run']['site']): string => {
    const base = withBase('https://shop.test');
    return headerOf(renderHtml({ ...base, run: { ...base.run, ...(site === undefined ? {} : { site }) } }));
  };
  const lineOf = (head: string): string | undefined => /<p class="site" data-part="site"[^>]*>([\s\S]*?)<\/p>/.exec(head)?.[1];

  it('has the icon in front of the address, as decoration, and the words of the site in quotes under it', () => {
    const head = withSite({ title: 'Acme Shop', tagline: 'Tools for small teams.', icon: 'screenshots/site-icon.png' });
    expect(head).toContain('<img class="site-icon" src="screenshots/site-icon.png" alt="" width="24" height="24">');
    expect(head.indexOf('site-icon')).toBeLessThan(head.indexOf('scanned-url'));
    expect(textOf(lineOf(head) ?? '')).toBe('“Acme Shop” “Tools for small teams.”');
  });

  it.each([
    ['a report without the key', undefined],
    ['a site with no icon', { title: 'Acme Shop' }],
    ['a file outside the run folder', { icon: '../../secret.png' }],
    ['an address', { icon: 'https://evil.test/x.png' }],
  ])('has a neutral mark and no picture for %s', (_what, site) => {
    const head = withSite(site);
    expect(head).not.toContain('<img');
    expect(head).toContain('<svg class="site-icon"');
  });

  it('has only the words there are, and no line when there are none', () => {
    expect(textOf(lineOf(withSite({ title: 'Acme Shop' })) ?? '')).toBe('“Acme Shop”');
    expect(textOf(lineOf(withSite({ tagline: 'Tools.' })) ?? '')).toBe('“Tools.”');
    expect(lineOf(withSite({ icon: 'screenshots/site-icon.png' }))).toBeUndefined();
    expect(lineOf(withSite(undefined))).toBeUndefined();
  });

  it('writes hostile words as text, in the line and in its title', () => {
    const head = withSite({ title: '<img src=x onerror=alert(1)>', tagline: '" onmouseover="alert(1)' });
    expect(head).not.toContain('<img src=x');
    expect(head).not.toContain('" onmouseover="');
    expect(textOf(lineOf(head) ?? '')).toContain('onerror=alert(1)');
  });
});

describe('the stats line under the URL', () => {
  const findings = [
    // one defect on 20 routes is one Must fix (the page counts fixes, as the Findings tab does)
    ...Array.from({ length: 20 }, (_, i) => group(`wide${String(i).padStart(8, '0')}`, { groupKey: 'w'.repeat(64), route: `/r${i}` })),
    group('must00000002', { route: '/other' }),
    group('shld00000003', { gating: false, severity: 'high' }),
    group('shld00000004', { gating: false, severity: 'medium' }),
    group('look00000005', { gating: false, severity: 'low' }),
    group('ignd00000006', { gating: true, status: 'suppressed' }),
  ];
  const html = renderHtml(crawled(findings));

  it('lists the stats in a fixed order', () => {
    expect(dataValues(headerOf(html), 'stat')).toEqual(['urls', 'routes', 'widths', 'checks', 'must', 'should', 'took', 'date']);
  });

  it('counts URLs, routes, screen sizes and checks as the rest of the report does', () => {
    expect(statOf(html, 'urls')).toBe('3 URLs visited');
    expect(statOf(html, 'routes')).toBe('2 routes');
    expect(statOf(html, 'widths')).toBe('2 screen sizes');
    expect(statOf(html, 'checks')).toBe('4 checks'); // the skipped pass is no check
  });

  it('counts Must fix and Should fix as fixes: a defect on 20 routes is one, a look and an ignored finding are none', () => {
    expect(statOf(html, 'must')).toBe('2 Must fix');
    expect(statOf(html, 'should')).toBe('2 Should fix');
  });

  it('says how long the run took and when it started', () => {
    expect(statOf(html, 'took')).toBe('took 1 s');
    expect(statOf(html, 'date')).toBe('2026-12-03 12:00 UTC');
  });

  it('writes one URL and one route in the singular', () => {
    const one = renderHtml(withBase('http://localhost:3100'));
    expect(statOf(one, 'urls')).toBe('1 URL visited');
    expect(statOf(one, 'routes')).toBe('1 route');
    expect(statOf(one, 'widths')).toBe('1 screen size');
    expect(statOf(one, 'checks')).toBe('1 check');
  });

  it('writes 0 for a run that visited nothing, not a blank', () => {
    const none = renderHtml({ ...report([]), pages: [] });
    expect(statOf(none, 'urls')).toBe('0 URLs visited');
    expect(statOf(none, 'checks')).toBe('0 checks');
    expect(statOf(none, 'must')).toBe('0 Must fix');
    expect(statOf(none, 'should')).toBe('0 Should fix');
  });

  it('writes a start time that is not a date as it is, escaped', () => {
    const base = report();
    const odd = renderHtml({ ...base, run: { ...base.run, startedAt: '<b>soon</b>' } });
    expect(statOf(odd, 'date')).toBe('<b>soon</b>');
    expect(headerOf(odd)).not.toContain('<b>soon</b>');
  });

  it('colours no level: the header of a run with a Must fix and a Should fix finding shows the words and no level mark (F18)', () => {
    const run = report([finding({ id: 'must00000001', gating: true }), finding({ id: 'should0000002', fingerprint: 's'.repeat(64), groupKey: 's'.repeat(64), gating: false, severity: 'medium' })]);
    const html = renderHtml(run);
    expect(statOf(html, 'must')).toBe('1 Must fix'); // control: the header does count the findings, so a mark could have been drawn
    expect(statOf(html, 'should')).toBe('1 Should fix');
    expect(headerOf(html)).not.toContain('data-level');
    expect(headerOf(html)).not.toContain('<svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" fill-rule="evenodd"><path d="M5.2 1h5.6'); // the Must fix chip icon
  });
});

describe('the run reference and the command', () => {
  // they took two rows of the header until 0.4; the Overview's "How this run was set up" holds them now (html-run-setup.test.ts)
  it('are no longer in the header, which holds the address, the stats, the switch and the verdict only', () => {
    const head = headerOf(renderHtml(withBase('http://localhost:3100')));
    for (const word of ['Run reference', 'Command', 'specimen', 'Base URL', 'Collected', 'Duration']) expect(head).not.toContain(word);
    expect(dataValues(head, 'part')).toEqual(['scanned', 'run-stats', 'mode-toggle', 'verdict']);
  });
});

describe('the Day and Night switch', () => {
  it('is a labelled button in the header that waits for the script and stays off the printed page', () => {
    const head = headerOf(renderHtml(report()));
    expect(head).toContain('<button type="button" class="mode no-print" data-part="mode-toggle" aria-pressed="false" hidden>Night mode</button>');
  });

  it('writes the page as Day, so a reader with no script and a dark computer still gets Day', () => {
    expect(renderHtml(report())).toMatch(/<html lang="en" data-theme="dispatch-field-report" data-mode="day">/);
  });
});
