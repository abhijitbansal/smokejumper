import { describe, expect, it } from 'vitest';
import type { Finding, Report } from '@smokejumper/core';
import { COPY } from '../src/html/copy';
import type { ReportExtras } from '../src/html/extras';
import { healthBlock, runDetails } from '../src/html/tab-overview';
import { runSetup } from '../src/html/run-setup';
import { dataValues, finding, report, textOf } from './helpers';
import { ctxOf, foldOf, overviewOf, networkPage, baseRun, T, slow, loaded, partsOf, partOf } from './html-overview-shared';

describe('the speed line', () => {
  it.each([
    [[slow('slow-load', 'fail')], 'fail'],
    [[slow('slow-request', 'warn')], 'warn'],
    [[slow('slow-request', 'warn'), slow('slow-load', 'fail')], 'fail'], // the worse band wins
  ] as const)('of %# has the band %s', (findings, band) => {
    expect(healthBlock(ctxOf(report([...findings])))).toContain(`data-part="speed" data-band="${band}"`);
  });

  it('is ok, and names the slowest page load in seconds, when a page has a load time and nothing is slow', () => {
    const html = healthBlock(ctxOf(report([], { pages: loaded([752, 1859]) })));
    expect(html).toContain('data-part="speed" data-band="ok"');
    expect(textOf(html)).toContain(COPY.overview.speedOk('1.9 s'));
  });

  it('has no band and says not measured when no page pass has a load time (control for the row above)', () => {
    const html = healthBlock(ctxOf(report([])));
    expect(html).toContain('data-part="speed">');
    expect(html).not.toContain('data-band');
    expect(textOf(html)).toContain(COPY.overview.speedNone);
  });

  it('names the slowest request when there is no page load time and the extras have requests', () => {
    const slowest = { method: 'GET', path: '/api/a', ms: 2500 };
    const extras: ReportExtras = { network: { pages: [networkPage('/products', 375, { slowest: [slowest] })], notAnalyzed: [] } };
    const html = healthBlock(ctxOf(report([]), extras));
    expect(html).not.toContain('data-band');
    expect(textOf(html)).toContain(COPY.overview.speedRequestOnly('2.5 s'));
  });

  it('a fail says how many, how slow and over which limit', () => {
    expect(textOf(healthBlock(ctxOf(report([slow('slow-load', 'fail')]))))).toContain(COPY.overview.speedFail(1, '12.4 s', '10 s', true));
  });

  it('a warn says how many, how slow and over which limit, and that it does not fail the run', () => {
    const text = textOf(healthBlock(ctxOf(report([slow('slow-request', 'warn'), slow('slow-request', 'warn', { id: 'w2' })]))));
    expect(text).toContain(COPY.overview.speedWarn(2, '6.2 s', '5 s'));
    expect(text).toContain('over 5 s (worst 6.2 s). This does not fail the run.');
  });

  // perf.slowWarnMs and perf.slowFailMs are config: the limits in the sentence are the ones the findings carry (B1)
  describe('with limits set in the config', () => {
    const limited = (ruleId: 'slow-load' | 'slow-request', band: 'warn' | 'fail', actual: number, threshold: number, over: Partial<Finding> = {}): Finding =>
      slow(ruleId, band, { details: { ruleId, band, actual, threshold, unit: 'ms' }, ...over });
    /** The text of the speed line alone: its `<li>` ends where the AI line begins. */
    const speedText = (findings: Finding[]): string => {
      const html = healthBlock(ctxOf(report(findings)));
      const start = html.indexOf('<li data-part="speed"');
      return textOf(html.slice(start, html.indexOf('</li>', start)));
    };

    it('a warn names the warn limit of the config, not 5 s', () => {
      const text = speedText([limited('slow-request', 'warn', 3_000, 2_000)]);
      expect(text).toContain('over 2 s (worst 3 s)');
      expect(text).not.toContain('5 s');
    });

    it('a fail names the fail limit of the config, not 10 s', () => {
      const text = speedText([limited('slow-load', 'fail', 4_500, 4_000)]);
      expect(text).toContain('over 4 s (worst 4.5 s). This fails the run.');
      expect(text).not.toContain('10 s');
    });

    it('a limit that is not a whole number of seconds is said as written in the config', () => {
      expect(speedText([limited('slow-request', 'warn', 3_000, 2_500)])).toContain('over 2.5 s (worst 3 s)');
      expect(speedText([limited('slow-request', 'warn', 900, 800)])).toContain('over 800 ms (worst 900 ms)');
    });

    it('with warnings under two limits, the sentence names the lowest, which every one of them is over', () => {
      const text = speedText([limited('slow-request', 'warn', 6_200, 5_000), limited('slow-request', 'warn', 12_000, 10_000, { id: 'pending', details: { ruleId: 'slow-request', band: 'warn', pending: true, actual: 12_000, threshold: 10_000, unit: 'ms' } })]);
      expect(text).toContain('2 pages or requests over 5 s (worst 12 s)');
    });

    it('a request from another site that is over the fail limit warns, and the line does not say nothing is over it', () => {
      // perf-audits.ts: another site past slowFailMs still only warns, with the warn limit as its threshold
      const text = speedText([limited('slow-request', 'warn', 12_000, 5_000)]);
      expect(text).toContain('over 5 s (worst 12 s)');
      expect(text).not.toMatch(/nothing is over/i);
      expect(text).toContain('This does not fail the run.');
    });

    it('a finding with no stored limit still reads as a sentence, with no limit in it', () => {
      const text = speedText([slow('slow-request', 'warn', { details: { ruleId: 'slow-request', band: 'warn', actual: 6_200, unit: 'ms' } })]);
      expect(text).toContain('1 page or request (worst 6.2 s). This does not fail the run.');
      expect(text).not.toMatch(/\b(NaN|undefined|null)\b/);
    });
  });

  // a fail-band finding gates only off a dev server, outside the baseline and on a spec that is not a draft (perf.ts, report-builder.ts)
  describe('a fail that does not gate', () => {
    const speedText = (r: Report): string => {
      const html = healthBlock(ctxOf(r));
      const start = html.indexOf('<li data-part="speed"');
      return textOf(html.slice(start, html.indexOf('</li>', start)));
    };

    it('a dev-server load of 12 s keeps the fail band and does not say the run fails, beside a passing verdict', () => {
      const r = report([slow('slow-load', 'fail', { gating: false })]);
      const html = healthBlock(ctxOf(r));
      expect(dataValues(html, 'verdict')).toEqual(['pass']);
      expect(html).toContain('data-part="speed" data-band="fail"');
      expect(speedText(r)).toContain('over 10 s (worst 12.4 s). This does not fail the run.');
      expect(speedText(r)).not.toContain('This fails the run.');
    });

    it('the same finding that gates says the run fails, beside a failing verdict (control)', () => {
      const r = report([slow('slow-load', 'fail')]);
      expect(dataValues(healthBlock(ctxOf(r)), 'verdict')).toEqual(['fail']);
      expect(speedText(r)).toContain('over 10 s (worst 12.4 s). This fails the run.');
    });

    it('a baselined fail does not gate, and says so', () => {
      const r = report([slow('slow-request', 'fail', { gating: false, status: 'baseline' })]);
      expect(speedText(r)).toContain('This does not fail the run.');
    });

    it('says the run fails when only one of two fail-band findings gates', () => {
      const r = report([slow('slow-request', 'fail', { id: 'quiet', gating: false }), slow('slow-load', 'fail')]);
      expect(speedText(r)).toContain('2 pages or requests over 10 s (worst 12.4 s). This fails the run.');
    });
  });

  it('ignores a slow finding that is suppressed', () => {
    expect(healthBlock(ctxOf(report([slow('slow-load', 'fail', { status: 'suppressed', gating: false })])))).not.toContain('data-band="fail"');
  });
});

describe('the AI line', () => {
  const coverage = {
    offered: [{ route: '/a', urls: ['http://localhost:3100/a'] }, { route: '/b', urls: ['http://localhost:3100/b'] }],
    widths: [375], runWidths: [375], notReviewable: [], leftOut: [], leftOutMore: 0,
  };
  const reviewed = (over: object = {}): Partial<Report> => ({ review: { reviewer: { model: 'm' }, ingestedAt: T, kind: 'pages', findings: [], ...over } });
  const suggestion = { route: '/a', category: 'wording', severity: 'low', confidence: 'medium', title: 'Odd label', detail: 'The label reads oddly.', evidence: 'screenshot' } as const;
  const lineOf = (r: Report): string => textOf(partOf(healthBlock(ctxOf(r)), 'ai-line'));

  it.each([
    [{}, 'not-recorded'],
    [{ reviewStatus: { state: 'not-run', reason: 'declined', recordedAt: T } }, 'not-run'],
    [reviewed(), 'ran-empty'],
    [reviewed({ findings: [suggestion] }), 'ran'],
    [reviewed({ kind: 'judge-only' }), 'judge-only'],
  ] as const)('says the state %#: %s', (over, state) => {
    expect(healthBlock(ctxOf(report([], over)))).toContain(`data-part="ai-line" data-state="${state}"`);
  });

  it.each([
    [{}, COPY.ai.notRecorded],
    [{ reviewStatus: { state: 'not-run', reason: 'unattended', recordedAt: T } }, COPY.ai.notRun('unattended')],
    [{ reviewStatus: { state: 'not-run', reason: 'declined', recordedAt: T } }, COPY.ai.notRun('declined')],
    [reviewed({ kind: 'judge-only' }), COPY.ai.judgeOnly],
    [reviewed({ findings: [suggestion] }), COPY.ai.lineNoCoverage(1)],
    [reviewed({ findings: [suggestion], coverage: { ...coverage, reviewed: [{ route: '/a' }] } }), COPY.ai.lineRan(1, 2, 1)],
    [reviewed({ findings: [suggestion], coverage }), COPY.ai.lineRanPack(2, 1)], // the reviewer gave no list: only what the pack held is said
    [reviewed({ coverage: { ...coverage, reviewed: [{ route: '/a' }, { route: '/b' }] } }), COPY.ai.lineRanEmpty(2, 2)],
    [reviewed({ coverage }), COPY.ai.lineRanEmptyPack(2)],
  ] as const)('writes the sentence of case %#', (over, sentence) => {
    expect(lineOf(report([], over))).toContain(sentence);
  });

  // the reviewer's own list can name a route the pack did not hold: it is not one of the offered routes, so it never counts, and "N of M" never has N above M
  const two = { ...suggestion, route: '/b', title: 'Odd heading' };
  it.each([
    ['one reviewed route that was offered and one that was not', [{ route: '/a' }, { route: '/x' }], '1 of 2 routes reviewed, 2 suggestions'],
    ['a route twice (two URLs of it) beside a foreign route', [{ route: '/a', url: 'http://localhost:3100/a?p=1' }, { route: '/a', url: 'http://localhost:3100/a?p=2' }, { route: '/x' }], '1 of 2 routes reviewed, 2 suggestions'],
    ['only routes that were not offered', [{ route: '/x' }, { route: '/y' }], '0 of 2 routes reviewed, 2 suggestions'],
    ['every offered route (control)', [{ route: '/a' }, { route: '/b' }], '2 of 2 routes reviewed, 2 suggestions'],
  ] as const)('counts the routes the pack held that the reviewer reports: %s', (_name, list, sentence) => {
    const line = lineOf(report([], reviewed({ findings: [suggestion, two], coverage: { ...coverage, reviewed: list } })));
    expect(line).toContain(sentence);
  });

  it('a reviewed list that names a route the pack did not hold, with nothing to suggest, still says N of M with N at most M', () => {
    const line = lineOf(report([], reviewed({ coverage: { ...coverage, reviewed: [{ route: '/a' }, { route: '/b' }, { route: '/x' }] } })));
    expect(line).toContain('2 of 2 routes reviewed, nothing to suggest');
  });
});

describe('the dirty mark and the run details (p6)', () => {
  const gitFacts = { commit: 'a1b2c3d4'.padEnd(40, '0'), branch: 'main', dirty: true, changedFiles: 3 };

  // the "dirty" and "not compared" rows of Run details moved into the Run setup (html-run-setup-body.test.ts holds the rest of what that section shows); the mark of the health block stays
  it('a dirty run has the dirty mark in the health block, the commit and branch rows in the run details and the dirty sentence in the Run setup', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: gitFacts, app: { version: '1.4.2', source: 'package.json' } } }));
    expect(partsOf(healthBlock(ctx))).toContain('dirty');
    expect(textOf(healthBlock(ctx))).toContain(COPY.run.dirty(3));
    const facts = dataValues(runDetails(ctx), 'fact');
    for (const fact of ['commit', 'branch', 'app-version', 'tool']) expect(facts, fact).toContain(fact);
    expect(facts).not.toContain('dirty');
    expect(textOf(runDetails(ctx))).toContain(COPY.run.commit('a1b2c3d', 'main'));
    expect(textOf(runSetup(ctx))).toContain(COPY.run.dirty(3));
  });

  it('puts the provenance rows in the order of the contract, after the sign-in row', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, crawlAuth: 'user', git: gitFacts, app: { version: '1.4.2', source: 'package.json' } } }));
    expect(dataValues(runDetails(ctx), 'fact').slice(-5)).toEqual(['crawl-auth', 'commit', 'branch', 'app-version', 'tool']);
  });

  it('the commit row holds the whole commit in a title', () => {
    expect(runDetails(ctxOf(report([], { run: { ...baseRun, git: gitFacts } })))).toContain(`title="${gitFacts.commit}"`);
  });

  it.each([1, 3])('a run with %i git-lfs files that were not compared says so in the health block and in a row after the dirty row of the Run setup, and no longer in Run details', (count) => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, notCompared: count } } }));
    expect(partsOf(healthBlock(ctx))).toContain('not-compared');
    expect(textOf(healthBlock(ctx))).toContain(COPY.run.notCompared(count));
    expect(dataValues(runDetails(ctx), 'fact')).not.toContain('not-compared');
    expect(dataValues(foldOf(ctx), 'rs-fact').filter((f) => ['dirty', 'not-compared'].includes(f))).toEqual(['dirty', 'not-compared']);
    expect(textOf(runSetup(ctx))).toContain(COPY.run.notCompared(count));
  });

  it('the count words are 1 git-lfs file was and N git-lfs files were not compared', () => {
    expect(COPY.run.notCompared(1)).toBe('1 git-lfs file was not compared');
    expect(COPY.run.notCompared(3)).toBe('3 git-lfs files were not compared');
  });

  it('a run whose every changed file is git-lfs (dirty: null, filters) has the not-compared row after the dirty row, in the Run setup', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, dirty: null, changedFiles: null, notCompared: 2 }, gitReason: 'filters' } }));
    expect(dataValues(foldOf(ctx), 'rs-fact').filter((f) => ['dirty', 'not-compared'].includes(f))).toEqual(['dirty', 'not-compared']);
    expect(textOf(runSetup(ctx))).toContain(COPY.run.notCompared(2));
  });

  it.each([undefined, 0])('a run with notCompared %s shows no not-compared mark and no row (control)', (count) => {
    const git = count === undefined ? gitFacts : { ...gitFacts, notCompared: count };
    const ctx = ctxOf(report([], { run: { ...baseRun, git } }));
    expect(partsOf(healthBlock(ctx))).not.toContain('not-compared');
    expect(dataValues(foldOf(ctx), 'rs-fact')).not.toContain('not-compared');
    expect(textOf(runSetup(ctx))).not.toContain('not compared');
  });

  it('a clean run has no dirty mark, and the Run setup says that nothing is uncommitted (control)', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, dirty: false, changedFiles: 0 } } }));
    expect(partsOf(healthBlock(ctx))).not.toContain('dirty');
    expect(textOf(runSetup(ctx))).toContain(COPY.setup.clean);
    expect(textOf(runSetup(ctx))).not.toContain(COPY.run.dirty(0));
  });

  it.each(['timeout', 'error', 'index-flags', 'filters'] as const)('a run whose uncommitted changes were not read (%s) shows the commit and the branch, says so in the Run setup, and has no dirty mark', (reason) => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, dirty: null, changedFiles: null }, gitReason: reason } }));
    expect(partsOf(healthBlock(ctx))).not.toContain('dirty');
    expect(dataValues(runDetails(ctx), 'fact').filter((f) => ['commit', 'branch', 'dirty', 'git-unknown'].includes(f))).toEqual(['commit', 'branch']);
    expect(textOf(runDetails(ctx))).toContain(COPY.run.commit('a1b2c3d', 'main'));
    const text = textOf(runSetup(ctx));
    expect(text).toContain(COPY.run.dirtyUnknown(reason));
    expect(text).not.toContain(COPY.run.dirty(null));
    expect(text).not.toMatch(/\b(null|undefined)\b/);
  });

  it('a report that says dirty: null and gives no reason still has the row in the Run setup, with no placeholder in it', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, dirty: null, changedFiles: null } } }));
    expect(textOf(runSetup(ctx))).toContain(COPY.run.dirtyUnknown(undefined));
    expect(textOf(runSetup(ctx))).not.toMatch(/\b(null|undefined)\b/);
  });

  it('keeps one commit line and a link to the Run setup, which holds the rest of the git state', () => {
    const html = runDetails(ctxOf(report([], { run: { ...baseRun, git: gitFacts } })));
    expect(html).toContain('<p data-part="run-setup-link"><a href="#run-setup">Uncommitted files, settings and flags: see Run setup</a></p>');
    expect(dataValues(html, 'fact').filter((f) => ['commit', 'branch', 'dirty', 'not-compared'].includes(f))).toEqual(['commit', 'branch']);
  });

  it('a detached HEAD has a commit row and no branch row', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, branch: null, dirty: false, changedFiles: 0 } } }));
    expect(dataValues(runDetails(ctx), 'fact')).toContain('commit');
    expect(dataValues(runDetails(ctx), 'fact')).not.toContain('branch');
    expect(textOf(runDetails(ctx))).toContain(COPY.run.commit('a1b2c3d', null));
  });

  it('the tool row names the version of the smokejumper that made the run', () => {
    expect(textOf(runDetails(ctxOf(report([], { tool: { name: 'smokejumper', version: '9.8.7' } }))))).toContain(COPY.run.tool('9.8.7'));
  });

  it('a run outside a git repository says why and has no commit row or mark', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: null, gitReason: 'not-a-repo' } }));
    expect(dataValues(runDetails(ctx), 'fact')).toContain('git-unknown');
    expect(dataValues(runDetails(ctx), 'fact')).not.toContain('commit');
    expect(textOf(runDetails(ctx))).toContain(COPY.run.gitUnknown('not-a-repo'));
    expect(partsOf(healthBlock(ctx))).not.toContain('dirty');
  });

  it('a 0.2 report has none of the provenance rows and no dirty mark', () => {
    const facts = dataValues(runDetails(ctxOf(report())), 'fact');
    for (const fact of ['commit', 'branch', 'dirty', 'git-unknown', 'app-version']) expect(facts, fact).not.toContain(fact);
  });

  it('a version the AI review read from the page says it is not verified', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, app: { version: '2.14.0', source: 'ai' } } }));
    expect(textOf(runDetails(ctx))).toContain(COPY.run.app('2.14.0', 'ai'));
  });

  it('a hostile branch name is text', () => {
    const ctx = ctxOf(report([], { run: { ...baseRun, git: { ...gitFacts, branch: ['<img src=x ', 'onerror=1>'].join('') } } }));
    expect(runDetails(ctx)).not.toContain('<img');
    expect(textOf(runDetails(ctx))).toContain('<img src=x onerror=1>');
  });

  it('names the crawl sign-in only when there was one', () => {
    expect(textOf(runDetails(ctxOf(report([], { run: { ...baseRun, crawlAuth: 'user' } }))))).toContain(COPY.run.crawlAuth('user'));
    expect(dataValues(runDetails(ctxOf(report())), 'fact')).not.toContain('crawl-auth');
  });

  it('has the start, the duration, the address, the mode and the screen sizes first', () => {
    const facts = dataValues(runDetails(ctxOf(report())), 'fact');
    expect(facts.slice(0, 5)).toEqual(['started', 'duration', 'base-url', 'mode', 'widths']);
    expect(textOf(runDetails(ctxOf(report())))).toContain('2026-12-03 12:00 UTC');
  });

  it('a green run with a dirty tree still has no must-fix mark', () => {
    const html = overviewOf(report([finding({ gating: false, severity: 'low' })], { run: { ...baseRun, git: gitFacts } }));
    expect(dataValues(html, 'verdict')).toEqual(['pass']);
    expect(dataValues(html, 'level')).not.toContain('must');
    expect(partsOf(html)).toContain('dirty');
  });
});
