// Settings and flags of `ComparedRun.coverage`, and the entries of a list setting among the settings that differ (D419).
import { describe, expect, it } from 'vitest';
import type { RunSetting } from '@smokejumper/core';
import { CONFIG_REFERENCE } from '@smokejumper/spec';
import { SETTING_DIRECTIONS } from '../src/compare/coverage-direction';
import { recordOf } from '../src/compare/record';
import { configRows } from '../src/compare/notes';
import { at, between, lines, reportOf, setting } from './compare-coverage-run';
import { built, compareBuilt, NOW, THEN, type BuiltPage } from './compare-built';

const list = (key: string, ...items: string[]): RunSetting => setting(key, items, { items });
const changed = (then: RunSetting[], now: RunSetting[], mode: 'run' | 'crawl' = 'run') =>
  lines(between([at('/a'), { settings: then, run: { mode } }], [at('/a'), { settings: now, run: { mode } }]));

describe('every setting has a direction', () => {
  it('every key of the config reference is classified, and no other', () => {
    expect(Object.keys(SETTING_DIRECTIONS).sort()).toEqual(CONFIG_REFERENCE.map((row) => row.path).sort());
  });
});

describe('a setting that makes the run look at less or judge more softly', () => {
  it('a new exclude glob is less, a removed one more', () => {
    expect(changed([list('exclude')], [list('exclude', '/admin/**')])).toEqual(['less setting exclude 1 /admin/**']);
    expect(changed([list('exclude', '/admin/**')], [list('exclude')])).toEqual(['more setting exclude 1 /admin/**']);
  });

  it('is told from the value of a report that stored no entries', () => {
    expect(changed([setting('exclude', ['/a'])], [setting('exclude', ['/a', '/b'])])).toEqual(['less setting exclude 1 /b']);
  });

  it('counts no entry as new past the entries a report kept (near miss)', () => {
    const cut = setting('exclude', ['/a'], { items: ['/a'], moreItems: 5 });
    expect(changed([cut], [list('exclude', '/a', '/b')])).toEqual([]);
  });

  it('an ignore rule is softer whatever its reason says', () => {
    const rule = (reason: string) => JSON.stringify({ check: 'console', match: 'x', reason });
    expect(changed([list('ignore')], [list('ignore', rule('why'))])).toEqual([`softer setting ignore 1 console x`]);
    expect(changed([list('ignore', rule('why'))], [list('ignore', rule('because'))])).toEqual([]);
  });

  it('an API origin that is gone is less', () => {
    expect(changed([list('apiOrigins', 'http://api.test')], [list('apiOrigins')])).toEqual(['less setting apiOrigins 1 http://api.test']);
  });

  it.each([
    ['perf.gateBudgets', true, false, 'softer'],
    ['perf.gateBudgets', false, true, 'stricter'],
    ['checks.a11y.gate', true, false, 'softer'],
    ['perf.slowFailMs', 3000, 9000, 'softer'],
    ['perf.slowFailMs', 9000, 3000, 'stricter'],
    ['model.judge', 'advisory', 'off', 'less'],
    ['model.judge', 'off', 'advisory', 'more'],
  ])('%s from %s to %s is %s', (key, then, now, effect) => {
    const got = between([at('/a'), { settings: [setting(key, then)] }], [at('/a'), { settings: [setting(key, now)] }]);
    expect(got.changes).toEqual([expect.objectContaining({ effect, kind: 'setting', subject: key, count: 1 })]);
  });

  it('shows both values of a number', () => {
    const got = between([at('/a'), { settings: [setting('perf.largeJsKb', 100)] }], [at('/a'), { settings: [setting('perf.largeJsKb', 900)] }]);
    expect(got.changes[0]).toMatchObject({ then: '100', now: '900' });
  });

  it('the page limit and the excludes of a crawl count only between two crawls', () => {
    // neither crawl reached its limit here, so the lower one is listed and takes nothing away (D423)
    expect(changed([setting('crawl.maxPages', 50)], [setting('crawl.maxPages', 5)], 'crawl')).toEqual(['neutral setting crawl.maxPages 1']);
    expect(changed([setting('crawl.maxPages', 50)], [setting('crawl.maxPages', 5)])).toEqual([]);
    expect(changed([list('crawl.exclude')], [list('crawl.exclude', '/x')], 'crawl')).toEqual(['less setting crawl.exclude 1 /x']);
  });

  it('a setting an older run did not store is not a change', () => {
    expect(changed([], [list('exclude', '/a'), setting('perf.slowFailMs', 9000), setting('perf.gateBudgets', false)])).toEqual([]);
    expect(changed([list('exclude', '/a')], [])).toEqual([]);
  });

  it('a setting with no known direction is no change of coverage (near miss)', () => {
    expect(changed([setting('runsDir', 'a'), setting('concurrency', 2)], [setting('runsDir', 'b'), setting('concurrency', 8)])).toEqual([]);
  });

  it('a counted list of a crawl of another site is no change of coverage', () => {
    const count = (n: number): RunSetting => ({ key: 'crawl.exclude', value: `${n} entries`, state: 'changed' });
    expect(changed([count(1)], [count(3)], 'crawl')).toEqual([]);
  });

  it('a route left out by the new glob is told once, as the route', () => {
    const got = between(
      [at('/a', '/b'), { settings: [list('exclude')] }],
      [at('/a'), { settings: [list('exclude', '/b')], run: { excluded: { patterns: ['/b'], paths: ['/b'], more: 0 } } }],
    );
    expect(lines(got)).toEqual(['less route 1 /b exclude']);
  });
});

describe('a new glob beside the one that left a route out', () => {
  it('is still told: only the glob that names the route is said by the route', () => {
    const got = between(
      [at('/a', '/b'), { settings: [list('exclude')] }],
      [at('/a'), { settings: [list('exclude', '/b', '/reports/**')], run: { excluded: { patterns: ['/b', '/reports/**'], paths: ['/b', '/reports/q'], more: 0 } } }],
    );
    expect(lines(got)).toEqual(['less route 1 /b exclude', 'less setting exclude 1 /reports/**']);
  });
});

describe('a list setting that differs and could hide a finding', () => {
  const HOST = 'http://api.test';
  const failed: BuiltPage = { route: '/a', w: 375, raws: [{ checkId: 'failed-requests', target: `GET ${HOST}/x`, details: { url: `${HOST}/x` } }] };
  const origins = (items: string[]): RunSetting => ({ key: 'apiOrigins', value: '["http://first.test"…', state: 'changed', items });
  const told = (then: string[], now: string[]) =>
    compareBuilt(reportOf(THEN, [failed], { settings: [origins(then)] }), reportOf(NOW, at('/a'), { settings: [origins(now)] })).before.map((o) => o.result);

  it('is seen in the entries when the one-line value is cut to the same text', () => {
    expect(told([HOST], [])).toEqual(['not-compared']);
  });

  it('hides nothing when the entries are the same (control)', () => {
    expect(told([HOST], [HOST])).toEqual(['fixed']);
  });

  it('a report a run writes already differs in the one-line value: its note carries a hash of the whole', () => {
    const written = (last: string) => {
      const config = { file: null, flags: [], env: [], settings: [setting('exclude', [...Array.from({ length: 30 }, (_, i) => `/path-${i}/**`), last])] };
      return built(THEN, at('/a'), { config }).run.config?.settings[0]?.value;
    };
    expect(written('/aaaa')).toContain('characters #');
    expect(written('/aaaa')).not.toBe(written('/bbbb'));
  });
});

describe('the flags of a run', () => {
  it('--dev-server and --no-judge are softer, their absence stricter', () => {
    expect(lines(between([at('/a')], [at('/a'), { run: { devServer: true } }]))).toEqual(['softer flag --dev-server 1']);
    expect(lines(between([at('/a'), { settings: [] }], [at('/a'), { settings: [], flags: ['--no-judge'] }]))).toEqual(['softer flag --no-judge 1']);
    expect(lines(between([at('/a'), { settings: [], flags: ['--no-judge'] }], [at('/a'), { settings: [] }]))).toEqual(['stricter flag --no-judge 1']);
  });

  it('a run that stored no config says nothing of --no-judge (near miss)', () => {
    expect(lines(between([at('/a')], [at('/a'), { settings: [], flags: ['--no-judge'] }]))).toEqual([]);
  });
});

describe('the settings that differ', () => {
  const rows = (then: RunSetting[], now: RunSetting[]) =>
    configRows(recordOf(reportOf(THEN, at('/a'), { settings: then })), recordOf(reportOf(NOW, at('/a'), { settings: now })))?.rows;

  it('show the entries put in and taken out of a list', () => {
    expect(rows([list('exclude', '/a', '/b')], [list('exclude', '/b', '/c')])).toEqual([expect.objectContaining({ key: 'exclude', added: ['/c'], removed: ['/a'] })]);
  });

  it('have a row when only the entries differ past the one-line value', () => {
    const same = (items: string[]): RunSetting => ({ key: 'exclude', value: '["/a"…', state: 'changed', items });
    expect(rows([same(['/a'])], [same(['/a', '/b'])])).toEqual([expect.objectContaining({ key: 'exclude', added: ['/b'], removed: [] })]);
  });

  it('have no entries for a setting that is no list (near miss)', () => {
    const [row] = rows([setting('budget.maxMinutes', 10)], [setting('budget.maxMinutes', 20)]) ?? [];
    expect(row).not.toHaveProperty('added');
    expect(row).not.toHaveProperty('removed');
  });
});
