import type { Finding, Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderJson, renderMarkdown } from '../src/index';
import { dataValues, tab, textOf } from './helpers';
import { overviewOf, partOf, partsOf } from './html-overview-shared';
import { renderHtml } from '../src/index';
import { header, on, page, routeAt, routesUpTo, siteReport } from './site-wide-fixture';

const PAGES = routesUpTo(31);
const headers = [...PAGES.map((r) => header(r, 'referrer-policy')), ...PAGES.map((r) => header(r, 'x-content-type-options'))];
const brokenPage = on(routeAt(1), 'clip', { source: 'overflow', severity: 'high', gating: true, selector: '.card', details: undefined, id: 'clip-one' });

/** A gating problem on every page: the same link in the header of each. */
const everywhere = PAGES.map((r) => on(r, 'logo', { gating: true, severity: 'high' }));

/** The markup of one Overview part, up to the next part of the page that is not inside it. */
function between(html: string, from: string, to: string): string {
  const all = partOf(html, from);
  const end = all.indexOf(`data-part="${to}"`);
  if (end === -1) throw new Error(`no part "${to}" after "${from}"`);
  return all.slice(0, end);
}
const siteBlock = (r: Report): string => {
  const html = overviewOf(r);
  const after = partsOf(html).slice(partsOf(html).indexOf('site-wide') + 1).find((part) => ['advice', 'secret-callout', 'limits', 'details'].includes(part));
  return after === undefined ? partOf(html, 'site-wide') : between(html, 'site-wide', after);
};

describe('the Site-wide and platform group of the Overview', () => {
  it('says how many problems reach how many pages, with the likely owner and the pages under it, right after the fix list', () => {
    const r = siteReport(PAGES, [...headers, brokenPage]);
    const order = partsOf(overviewOf(r)).filter((p) => ['health', 'site-wide', 'fix-list'].includes(p));
    expect(order).toEqual(['health', 'fix-list', 'site-wide']);
    const said = textOf(siteBlock(r));
    expect(said).toContain('Site-wide and platform 2 problems');
    expect(said).toContain('A safety header is missing');
    expect(said).toContain('2 problems on 31 pages');
    expect(said).toContain('Likely owner: hosting or server settings');
    expect(said).toContain('referrer-policy');
    expect(said).toContain('x-content-type-options');
    expect(said).toContain('/p1, /p2');
    expect(said).toContain('and 11 more');
  });

  it('is closed until opened when nothing of it fails the run, and links each problem to its finding', () => {
    const block = siteBlock(siteReport(PAGES, [...headers, brokenPage]));
    expect(block).toMatch(/^data-part="site-wide"[^>]*>\s*<details>/);
    expect(block).toContain('href="#finding-hdr-referrer-policy-p1"');
    expect(block).toContain('href="#finding-hdr-x-content-type-options-p1"');
    expect(block).not.toContain('data-fix=');
  });

  it('leaves a problem that fails the run to the list of fixes, which says how far it reaches, and does not tell it again', () => {
    const html = overviewOf(siteReport(PAGES, [...everywhere, brokenPage]));
    const list = between(html, 'fix-list', 'details');
    expect(list).toContain('data-fix="logo-p1"');
    expect(list).toContain('href="#finding-clip-one"');
    expect(textOf(list)).toContain('1 problem on 31 pages');
    expect(partsOf(html)).not.toContain('site-wide');
  });

  it('never says all clear when the only problems are of every page', () => {
    for (const findings of [everywhere, headers.map((f): Finding => ({ ...f, severity: 'medium' }))]) {
      expect(partsOf(overviewOf(siteReport(PAGES, findings)))).not.toContain('all-clear');
    }
  });

  it('takes no finding and no count of problems away', () => {
    const r = siteReport(PAGES, [...headers, brokenPage]);
    const page1 = renderHtml(r);
    for (const id of ['hdr-referrer-policy-p31', 'hdr-x-content-type-options-p31', 'clip-one']) expect(tab(page1, 'findings'), id).toContain(id);
    expect(textOf(partOf(overviewOf(r), 'by-kind'))).toContain('Security');
    expect(JSON.parse(renderJson(r)).findings).toHaveLength(63);
  });

  it.each(['baseline', 'suppressed'] as const)('is absent when every finding of it is %s', (status) => {
    const known = headers.map((f): Finding => ({ ...f, status, gating: false }));
    expect(partsOf(overviewOf(siteReport(PAGES, [...known, brokenPage])))).not.toContain('site-wide');
  });
});

describe('failures, advice and missing coverage on the Overview', () => {
  // a fault of contrast costs a visitor nothing the list would hold beside a failure
  const advice = on('/p2', 'label', { severity: 'medium', details: { ruleId: 'color-contrast' } });
  const small = on('/p3', 'tip', { severity: 'low' });

  it('counts the advice apart from the fixes of a run that fails', () => {
    const r = siteReport(routesUpTo(3), [brokenPage, advice, small]);
    const said = textOf(between(overviewOf(r), 'advice', 'details'));
    expect(said).toContain('Advice, which fails nothing: 1 should fix, 1 worth a look.');
    expect(partOf(overviewOf(r), 'advice')).toContain('href="#findings?level=should"');
  });

  it('does not count among the advice what stands in the list above it', () => {
    const listed = on('/p2', 'name', { severity: 'medium' });
    const r = siteReport(routesUpTo(3), [brokenPage, listed, small]);
    expect(dataValues(overviewOf(r), 'fix')).toContain(listed.id);
    expect(textOf(between(overviewOf(r), 'advice', 'details'))).toContain('Advice, which fails nothing: 1 worth a look.');
    expect(partOf(overviewOf(r), 'advice')).toContain('href="#findings?level=look"');
  });

  it('says no advice line when the list itself is of suggestions, or there is none', () => {
    expect(partsOf(overviewOf(siteReport(routesUpTo(3), [advice, small])))).not.toContain('advice');
    expect(partsOf(overviewOf(siteReport(routesUpTo(3), [brokenPage])))).not.toContain('advice');
  });

  it('names what the run did not check as missing coverage, not as a fix or as advice', () => {
    const r = siteReport(routesUpTo(2), [advice]);
    r.pages.push(page('/late', { skipped: 'time' }));
    expect(textOf(partOf(overviewOf(r), 'limits'))).toContain('Not covered by this run');
  });
});

describe('the response headers of a header finding on its card', () => {
  const sent = [{ name: 'content-type', value: 'text/html' }, { name: 'set-cookie' }, { name: 'x-odd', value: '<img src=x>' }];

  it('are listed in the card of the finding, each as text, a header without a value by its name', () => {
    const one = header('/p1', 'referrer-policy', { details: { ruleId: 'missing-headers', subject: 'referrer-policy', headers: sent } });
    const card = tab(renderHtml(siteReport(['/p1'], [one])), 'findings');
    expect(card).toContain('<dt>Headers the page sent</dt><dd data-field="headers"><pre><code>content-type: text/html\nset-cookie\nx-odd: &lt;img src=x&gt;</code></pre></dd>');
  });

  it('are absent for a report that holds none', () => {
    expect(tab(renderHtml(siteReport(['/p1'], [header('/p1', 'referrer-policy')])), 'findings')).not.toContain('Headers the page sent');
  });
});

describe('gate strength beside the verdict', () => {
  const asked = { specs: [], more: 0 };
  const r = (): Report => {
    const made = siteReport(routesUpTo(2), [], {});
    made.run = { ...made.run, asked };
    made.pages.push(page('/late', { skipped: 'time' }));
    return made;
  };
  const SAID = '2 of 3 pages checked, no specs (only the built-in checks gate), no user journeys, judge off';

  it('stands in the verdict block of the page, before the screen-size visits', () => {
    const health = textOf(between(overviewOf(r()), 'health', 'limits'));
    expect(health).toContain(`Gate: ${SAID}.`);
    expect(health.indexOf('Gate:')).toBeLessThan(health.indexOf('screen size'));
  });

  it('stands in the head of summary.md, the pages ahead of the screen-size visits in its first sentence', () => {
    const lines = renderMarkdown(r()).split('\n');
    expect(lines[3]).toContain('Crawl of http://\u200blocalhost:3100: 2 of 3 pages checked; 3 routes at 1 screen size, 2 checks, 0 findings');
    expect(lines.slice(4, 7)).toEqual(['', 'Gate: no specs (only the built-in checks gate), no user journeys, judge off.', '']);
  });

  it('adds the pages checked and tried to report.json', () => {
    const { summary } = JSON.parse(renderJson(r())) as Report;
    expect([summary.routesChecked, summary.routesTried]).toEqual([2, 3]);
  });
});

describe('the Site-wide and platform section of summary.md', () => {
  it('has one line for each rule, with its problems, pages, owner and first pages, before the table of findings', () => {
    const md = renderMarkdown(siteReport(PAGES, [...headers, brokenPage]));
    const line = md.split('\n').find((l) => l.startsWith('- **A safety header is missing**'))!;
    expect(line).toContain('2 problems on 31 pages');
    expect(line).toContain('(referrer-policy, x-content-type-options)');
    expect(line).toContain('Likely owner: hosting or server settings.');
    expect(line).toContain('and 26 more');
    expect(md.indexOf('### Site-wide and platform')).toBeGreaterThan(-1);
    expect(md.indexOf('### Site-wide and platform')).toBeLessThan(md.indexOf('| Level |'));
  });

  it('is absent when no problem is site-wide', () => {
    expect(renderMarkdown(siteReport(['/p1'], [brokenPage]))).not.toContain('Site-wide');
  });
});
