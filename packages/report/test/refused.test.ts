// A page the site refused (D451) was loaded and not checked. Every renderer must say so: never passed, never clean, and never
// "the budget ran out". The fixtures are the page entries core writes: status 403, `incomplete: ['refused']`, not `skipped`.
import { describe, expect, it } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { escapeHtml } from '../src/escape';
import { COPY, renderHtml } from '../src/index';
import { incompleteCauses } from '../src/incomplete';
import { renderJunit } from '../src/junit';
import { renderMarkdown } from '../src/markdown';
import { dataValues, finding, report, tab, textOf } from './helpers';
import { findAll, parseXml, type XmlElement } from './xml';

const CAUSE_ONE = 'the site refused 1 page check, which looks like protection against automated visits';
const SKIP_REASON = 'the site refused this page, so this check did not run';
const CHECKS = ['overflow', 'duplicate-requests', 'console', 'failed-requests', 'a11y', 'broken-links'];

function ran(route: string, viewport: number, path = route): PageResult {
  return { route, url: `http://localhost:3100${path}`, viewport, kind: 'page', status: 200, durationMs: 100, metrics: {} };
}
function refused(route: string, viewport: number, path = route): PageResult {
  return { ...ran(route, viewport, path), status: 403, incomplete: ['refused'] };
}

/** An exit 3 report, as a run with a refused page and no gating finding ends. */
function incompleteRun(pages: PageResult[]): Report {
  const made = report([], { pages });
  return { ...made, summary: { ...made.summary, exitCode: 3 } };
}

describe('the causes of a refused run', () => {
  it.each([
    [1, CAUSE_ONE],
    [3, 'the site refused 3 page checks, which looks like protection against automated visits'],
  ])('%i refused page(s): says the site refused, never that the budget ran out', (n, cause) => {
    const pages = Array.from({ length: n }, (_, i) => refused(`/r${i}`, 375));
    expect(incompleteCauses(incompleteRun(pages))).toEqual([cause]);
  });

  it('the pull request comment leads with that cause', () => {
    const comment = renderMarkdown(incompleteRun([refused('/a', 375)]));
    expect(comment).toContain(`**No gating findings, but ${CAUSE_ONE}.**`);
  });
});

/** `[name, child element or 'passed', message]` for each testcase of a suite. */
function cases(root: XmlElement, route: string): Array<[string, string, string | undefined]> {
  const suite = root.children.find((s) => s.attrs.name === route);
  if (suite === undefined) throw new Error(`no testsuite ${route}`);
  return findAll(suite, 'testcase').map((tc) => [tc.attrs.name!, tc.children[0]?.name ?? 'passed', tc.children[0]?.attrs.message]);
}
const suiteOf = (root: XmlElement, route: string) => root.children.find((s) => s.attrs.name === route)!.attrs;
const REFUSED_ERROR = 'the site refused the page, which looks like protection against automated visits, so no check ran on it (see the report warnings)';

describe('JUnit of a refused page', () => {
  it('skips every check with the reason, and the refusal is an error, so the suite never reads as passed', () => {
    const root = parseXml(renderJunit(incompleteRun([refused('/a', 375)])));
    expect(cases(root, '/a')).toEqual([...CHECKS.map((c) => [`${c}@375`, 'skipped', SKIP_REASON]), ['refused@375', 'error', REFUSED_ERROR]]);
    expect(suiteOf(root, '/a')).toMatchObject({ tests: '7', failures: '0', errors: '1', skipped: '6' });
    expect(cases(root, 'smokejumper')).toEqual([['run', 'error', `run did not complete: ${CAUSE_ONE}`]]);
  });

  it('at one width, a checked URL keeps its testcases and the refused URL is still an error', () => {
    const root = parseXml(renderJunit(incompleteRun([ran('/p/[id]', 375, '/p/1'), refused('/p/[id]', 375, '/p/2')])));
    expect(cases(root, '/p/[id]')).toEqual([...CHECKS.map((c) => [`${c}@375`, 'passed', undefined]), ['refused@375', 'error', REFUSED_ERROR]]);
  });

  it('a route refused at one width and checked at another keeps the results of the width that was checked', () => {
    const wide = finding({ route: '/a', url: 'http://localhost:3100/a', viewports: [375], message: 'Text is clipped horizontally' });
    const root = parseXml(renderJunit(report([wide], { pages: [ran('/a', 375), refused('/a', 1440)] })));
    expect(cases(root, '/a')).toEqual([
      ['overflow@375', 'failure', 'Text is clipped horizontally'],
      ...CHECKS.slice(1).map((c) => [`${c}@375`, 'passed', undefined]),
      ...CHECKS.map((c) => [`${c}@1440`, 'skipped', SKIP_REASON]),
      ['refused@1440', 'error', REFUSED_ERROR],
    ]);
  });
});

const routesTab = (r: Report): string => tab(renderHtml(r), 'routes');
const overviewTab = (r: Report): string => tab(renderHtml(r), 'overview');

function rowOf(html: string, route: string): string {
  const start = html.indexOf(`<article data-route-row="${escapeHtml(route)}"`);
  if (start === -1) throw new Error(`no row for the route ${route}`);
  return html.slice(start, html.indexOf('</article>', start));
}
/** Whether the row of `route` is inside the fold of the clean routes. */
const isFolded = (html: string, route: string): boolean => {
  const fold = html.indexOf('data-part="clean-routes"');
  return fold !== -1 && html.indexOf(`data-route-row="${route}"`) > fold;
};

describe('the HTML report of a refused page', () => {
  it('a refused route is not checked: not clean, not folded away, and its row says why', () => {
    const html = routesTab(incompleteRun([refused('/a', 375), ran('/b', 375)]));
    expect(dataValues(rowOf(html, '/a'), 'route-state')).toEqual(['unchecked']);
    expect(dataValues(rowOf(html, '/a'), 'mark')).toEqual(['unchecked']);
    expect(textOf(rowOf(html, '/a'))).toContain('incomplete: the site refused the page');
    expect(isFolded(html, '/a')).toBe(false);
    expect(isFolded(html, '/b')).toBe(true);
  });

  it('a width that was refused does not read as no problem, and the route stays in view', () => {
    const html = routesTab(incompleteRun([ran('/a', 375), refused('/a', 1440)]));
    expect(dataValues(rowOf(html, '/a'), 'mark')).toEqual(['ok', 'unchecked']);
    expect(isFolded(html, '/a')).toBe(false);
  });

  it('at one width, one URL checked and one refused is not "no problem"; a problem found there still shows', () => {
    const pages = [ran('/p/[id]', 375, '/p/1'), refused('/p/[id]', 375, '/p/2')];
    expect(dataValues(rowOf(routesTab(incompleteRun(pages)), '/p/[id]'), 'mark')).toEqual(['unchecked']);
    const found = finding({ route: '/p/[id]', viewports: [375] });
    expect(dataValues(rowOf(routesTab(report([found], { pages })), '/p/[id]'), 'mark')).toEqual(['problem']);
  });

  it('the verdict of a run with every route checked at some width says the refusal, not a model and not "run again"', () => {
    const html = overviewTab(incompleteRun([ran('/a', 375), refused('/a', 1440)]));
    expect(textOf(html)).toContain(COPY.verdict.incompleteRefused(1));
    expect(textOf(html)).not.toContain('need a model');
    expect(textOf(html)).not.toContain('run again');
    expect(textOf(html)).not.toContain('budget');
  });

  it('a refused route is counted as not checked and listed with what limited the run', () => {
    const html = overviewTab(incompleteRun([refused('/a', 375), refused('/c', 375), ran('/b', 375)]));
    expect(textOf(html)).toContain(COPY.verdict.incompleteRefused(2));
    expect(textOf(html)).toContain(COPY.overview.refused(2));
    expect(dataValues(html, 'limit')).toContain('refused');
  });

  it('a failed run counts a refused route as one that could not be checked', () => {
    const gating = finding({ route: '/b', url: 'http://localhost:3100/b' });
    const html = overviewTab(report([gating], { pages: [refused('/a', 375), ran('/b', 375)] }));
    expect(textOf(html)).toContain(COPY.verdict.failAndUnchecked(1, 1, 'route'));
    expect(textOf(html)).toContain(`1 ${COPY.overview.kindWordRefused}`);
  });

  it('the vitals of a run with only refused pages say that nothing was measured', () => {
    const text = textOf(tab(renderHtml(incompleteRun([refused('/a', 375)])), 'performance'));
    expect(text).toContain('No vitals were measured in this run.');
  });

  it('the anomaly scan of a run with only refused pages says the site refused them', () => {
    const text = textOf(tab(renderHtml(incompleteRun([refused('/a', 375)])), 'anomalies'));
    expect(text).toContain(COPY.anomalies.why.allRefused);
    expect(text).not.toContain(COPY.anomalies.why.noLog);
  });
});
