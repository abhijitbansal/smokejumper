import { ReportSchema, type Report } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { renderHtml } from '../src/index';
import { COPY } from '../src/html/copy';
import { dataValues, finding, report, tab, textOf } from './helpers';
import {
  COMMIT, crawlElsewhereConfig, defaultsOnly, exampleConfig, exampleReport, gitOf, hostileReport, HOSTILE, setupReport, v03Report, withFindings,
} from './run-setup-fixture';

/** The block on the Overview without its expander: the facts that are always on screen, and the line about changing a setting. */
function closedOf(html: string): string {
  const overview = tab(html, 'overview');
  const start = overview.indexOf('<div data-part="run-setup">');
  const end = overview.indexOf('<details class="rs-all"');
  expect(start, 'the Overview has the block').toBeGreaterThan(-1);
  expect(end, 'the block has the expander').toBeGreaterThan(start);
  return overview.slice(start, end);
}
/** The always-visible facts: name of the fact -> the text a reader sees of its value. */
function factsOf(r: Report): Record<string, string> {
  const hits = closedOf(renderHtml(r)).matchAll(/<div data-fact="([^"]+)"><dt>[\s\S]*?<\/dt><dd[^>]*>([\s\S]*?)<\/dd><\/div>/g);
  return Object.fromEntries([...hits].map((m) => [m[1]!, textOf(m[2]!)]));
}

describe('the fixtures are the real shapes of a report', () => {
  it.each([['the example', exampleReport()], ['a report of 0.3', v03Report()], ['the hostile one', hostileReport()]] as const)('%s parses with the report schema, which drops nothing of it', (_name, r) => {
    expect(ReportSchema.parse(r)).toEqual(r);
  });
});

describe('where "How this run was set up" stands', () => {
  const failing = exampleReport();
  const r = withFindings(failing, [finding({ gating: true })]);

  it('is on the Overview after the fix list and before the counts by kind', () => {
    const parts = dataValues(tab(renderHtml(r), 'overview'), 'part').filter((p) => ['health', 'fix-list', 'run-setup', 'by-kind'].includes(p));
    expect(parts).toEqual(['health', 'fix-list', 'run-setup', 'by-kind']);
  });

  it('has its title, and one closed expander that carries the old address #run-setup', () => {
    const html = renderHtml(r);
    expect(textOf(/<h2[^>]*>[\s\S]*?<\/h2>/.exec(closedOf(html))![0])).toBe('How this run was set up');
    expect(html).toContain('<details class="rs-all" data-part="run-setup-all" id="run-setup">');
    expect(/<details class="rs-all"[^>]*\sopen[\s>]/.test(html)).toBe(false);
    expect([...html.matchAll(/\bid="run-setup"/g)]).toHaveLength(1);
  });

  it('replaces both old places: nothing stands under the header, and there is no Run details block or link', () => {
    const html = renderHtml(r);
    const underHeader = html.slice(html.indexOf('</header>'), html.indexOf('<nav class="tabs"'));
    expect(underHeader).not.toContain('run-setup');
    expect(html).not.toContain('data-part="run-details"');
    expect(html).not.toContain('run-setup-link');
  });
});

describe('the facts that are always visible', () => {
  it('are the config file, the command, the screen sizes, what is ignored and changed, git, when, where and by what, in that order', () => {
    expect(Object.keys(factsOf(exampleReport()))).toEqual(['config-file', 'mode', 'widths', 'ignored', 'changed', 'commit', 'started', 'duration', 'base-url', 'tool', 'run']);
    expect(factsOf(exampleReport())).toMatchObject({
      'config-file': 'smokejumper.config.yaml', mode: 'crawl', widths: '375 px', ignored: 'none', changed: '2 settings',
      commit: 'commit 5aa3f21 on feat/checkout-12, 2 files not committed', started: '2026-12-03 12:00 UTC', duration: '1 s',
      'base-url': 'http://localhost:3100', tool: 'smokejumper 0.0.0', run: 'shop-42',
    });
  });

  it('hold the sign-in of a crawl and the version of the app when the run has them', () => {
    const base = exampleReport();
    const r: Report = { ...base, run: { ...base.run, crawlAuth: 'admin', app: { version: '1.4.2', source: 'package.json' } } };
    expect(factsOf(r)).toMatchObject({ 'crawl-auth': COPY.run.crawlAuth('admin'), 'app-version': COPY.run.app('1.4.2', 'package.json') });
    expect(Object.keys(factsOf(r)).slice(-5)).toEqual(['base-url', 'crawl-auth', 'app-version', 'tool', 'run']);
  });

  it('name each screen with its size when the report has the screens', () => {
    const base = exampleReport();
    const r: Report = { ...base, run: { ...base.run, screens: [{ name: 'phone', width: 375, height: 812 }, { name: 'macbook-16', width: 1728, height: 1117 }] } };
    expect(factsOf(r).widths).toBe('phone (375 x 812) 16-inch MacBook Pro (1728 x 1117)');
  });

  it('give the widths of the pages for a report with no screens, and for one with an empty list of them', () => {
    const base = exampleReport();
    const pages = [base.pages[0]!, { ...base.pages[0]!, viewport: 1440 }];
    expect(factsOf({ ...base, pages }).widths).toBe('375, 1440 px');
    expect(factsOf({ ...base, pages, run: { ...base.run, screens: [] } }).widths).toBe('375, 1440 px');
  });

  it.each([
    ['two patterns and five paths', { patterns: ['/a/**', '/b'], paths: ['/a/1', '/a/2', '/b'], more: 2 }, '2 patterns, 5 paths'],
    ['one pattern and one path', { patterns: ['/b'], paths: ['/b'], more: 0 }, '1 pattern, 1 path'],
    ['a pattern that matched no path, or a report that keeps no path', { patterns: ['/b'], paths: [], more: 0 }, '1 pattern'],
    ['a crawl of another site, which keeps only the number of patterns', { patterns: [], patternCount: 3, paths: ['/b'], more: 0 }, '3 patterns, 1 path'],
  ])('count the routes left out for %s', (_name, excluded, words) => {
    const base = exampleReport();
    expect(factsOf({ ...base, run: { ...base.run, excluded } }).excluded).toBe(words);
  });

  it('name the checks that the config switched off, and have no such fact when every check ran', () => {
    const base = exampleReport();
    const r: Report = { ...base, run: { ...base.run, looked: { checks: ['console'], rulesOff: [], off: ['layout', 'perf'] } } };
    expect(ReportSchema.parse(r).run.looked?.off).toEqual(['layout', 'perf']);
    expect(factsOf(r)['checks-off']).toBe('layout, perf');
    expect(factsOf({ ...base, run: { ...base.run, looked: { checks: ['console'], rulesOff: [] } } })).not.toHaveProperty('checks-off');
  });

  it('say nothing of routes left out when the report records none, since an older report cannot tell', () => {
    expect(factsOf(v03Report())).not.toHaveProperty('excluded');
    expect(factsOf(exampleReport())).not.toHaveProperty('excluded');
  });

  it('count the ignored cards and link to them; a finding that is not ignored is not counted', () => {
    const base = exampleReport();
    const r = withFindings(base, [finding({ id: 'a', status: 'suppressed' }), finding({ id: 'b', status: 'suppressed', target: 'x', route: '/other' } as never), finding({ id: 'c' })]);
    expect(factsOf(r).ignored).toBe('2 findings: show them');
    expect(closedOf(renderHtml(r))).toContain('<a href="#findings?sup=1">');
    expect(factsOf(withFindings(base, [finding({ id: 'a', status: 'suppressed' })])).ignored).toBe('1 finding: show it');
  });

  it('count only the settings in the state changed: a setting that is set is not a change', () => {
    const config = exampleConfig();
    expect(config.settings.filter((s) => s.state === 'set')).toHaveLength(1); // control: the fixture has a `set` row
    expect(factsOf(setupReport({ config })).changed).toBe('2 settings');
    expect(factsOf(setupReport({ config: defaultsOnly() })).changed).toBe('none');
    const one = { ...defaultsOnly(), settings: [{ key: 'viewports', value: '[390]', state: 'changed' as const }] };
    expect(factsOf(setupReport({ config: one })).changed).toBe('1 setting');
  });

  it('say that a report of 0.3 holds no record of the config, and count no change for it', () => {
    expect(factsOf(v03Report())['config-file']).toBe(COPY.setup.configNotRecorded);
    expect(factsOf(v03Report())).not.toHaveProperty('changed');
  });

  it('say "No config file: the defaults" only where that is true', () => {
    // a run with no config file stores baseURL among its settings; a crawl of another address does not store it
    const none = { ...defaultsOnly(), settings: [{ key: 'baseURL', value: 'http://localhost:3100', state: 'set' as const }, ...defaultsOnly().settings] };
    expect(factsOf(setupReport({ config: none }))['config-file']).toBe('No config file: the defaults');
    const flagged = { ...none, settings: [{ key: 'crawl.maxPages', value: '3', state: 'changed' as const }, ...none.settings] };
    expect(factsOf(setupReport({ config: flagged }))['config-file']).toBe(COPY.setup.noConfigFile);
    expect(factsOf(setupReport({ config: crawlElsewhereConfig() }))['config-file']).toBe(COPY.setup.configNotNamed);
  });

  it.each([
    ['a clean tree', gitOf({ dirty: false, changedFiles: 0, files: undefined }), 'commit 5aa3f21 on feat/checkout-12, no uncommitted changes'],
    ['one file', gitOf({ changedFiles: 1 }), 'commit 5aa3f21 on feat/checkout-12, 1 file not committed'],
    ['changes that were not read', gitOf({ dirty: null, changedFiles: null, files: undefined }), 'commit 5aa3f21 on feat/checkout-12, changes not checked'],
    ['a detached head', gitOf({ branch: null }), 'commit 5aa3f21 (detached), 2 files not committed'],
  ])('say the commit and the state for %s', (_name, git, words) => {
    expect(factsOf(setupReport({ git })).commit).toBe(words);
  });

  it('hold the whole commit in a title', () => {
    expect(closedOf(renderHtml(exampleReport()))).toContain(`title="${COMMIT}"`);
  });

  it('give the reason when git could not be read, and no git fact when it was not asked', () => {
    expect(factsOf(setupReport({ git: null, gitReason: 'not-a-repo' }))['git-unknown']).toBe(COPY.run.gitUnknown('not-a-repo'));
    expect(factsOf(setupReport({ git: null, gitReason: 'not-a-repo' }))).not.toHaveProperty('commit');
    const none = factsOf(setupReport());
    expect(none).not.toHaveProperty('commit');
    expect(none).not.toHaveProperty('git-unknown');
  });

  it('name the run by its name and its id, and the command that made it', () => {
    const facts = factsOf(setupReport({ runName: 'pr-42', id: '20261203-120000-abcd', command: 'baseline' }));
    expect(facts.run).toBe('pr-42/20261203-120000-abcd');
    expect(facts.mode).toBe('baseline');
  });
});

describe('how to change a setting', () => {
  const lineOf = (r: Report): string => textOf(/<p class="rs-change"[\s\S]*?<\/p>/.exec(closedOf(renderHtml(r)))![0]);

  it('names the config file and the command that prints every setting', () => {
    expect(lineOf(exampleReport())).toBe('To change a setting, edit smokejumper.config.yaml. To see every setting and its default, run npx smokejumper init --print-config.');
  });

  it('says to add the setting to a config file when the report names none', () => {
    expect(lineOf(v03Report())).toBe('To change a setting, add it to a smokejumper config file (npx smokejumper init writes one). To see every setting and its default, run npx smokejumper init --print-config.');
  });
});

describe('the block holds only text', () => {
  it('writes every text of a hostile report as text', () => {
    const base = hostileReport();
    const r: Report = {
      ...base,
      run: { ...base.run, baseURL: HOSTILE, screens: [{ name: HOSTILE, width: 375, height: 812 }], excluded: { patterns: [HOSTILE], paths: [HOSTILE], more: 0 }, crawlAuth: HOSTILE },
    };
    const block = closedOf(renderHtml(r));
    expect(block).not.toContain('<img');
    expect(block).not.toContain('<script');
    expect(textOf(block)).toContain(HOSTILE);
    expect(factsOf(r).widths).toBe(`${HOSTILE.slice(0, 32)}… (375 x 812)`);
    expect(factsOf(r).run).toContain(HOSTILE);
  });

  it('has a run with no finding and no config show the block still', () => {
    expect(Object.keys(factsOf(report([])))).toEqual(['config-file', 'mode', 'widths', 'ignored', 'started', 'duration', 'base-url', 'tool', 'run']);
  });
});
