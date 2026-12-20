import { describe, expect, it } from 'vitest';
import { APP_VERSION_SOURCES, GIT_REASONS } from '@smokejumper/core';
import { CATEGORIES, LEVELS } from '../src/classify';
import { COPY, titleOf, whatToDo } from '../src/html/copy';

// one row per sentence; the rows below are fixed by the spec, the rest come from `.scratch/mocks/copy.md`
describe('COPY: the sentences the spec fixes', () => {
  it.each([
    [COPY.ai.notRun('unattended'), 'not run (no one to approve sending pages)'],
    [COPY.ai.notRun('declined'), 'not run (declined)'],
    [COPY.ai.notRecorded, 'not run (no review was recorded for this run)'],
    [COPY.ai.judgeOnly, 'spec rules judged, pages not reviewed'],
    [COPY.ai.inPack, 'in the AI review pack'],
    [COPY.ai.reviewed, 'reviewed (reported by the reviewer)'],
    [COPY.ai.noCoverage, 'routes covered: not recorded'],
    [COPY.analysis.nothingOdd, 'code found nothing odd'],
    [COPY.analysis.flagged(30), 'code flagged 30 numbers; the AI was not asked'],
    [COPY.run.crawlAuth('user'), 'crawled signed in as "user"'],
    [COPY.verdict.failAndUnchecked(7, 2), '7 problems must be fixed; 2 routes could not be checked'],
    [COPY.level.must, 'Must fix'],
    [COPY.level.should, 'Should fix'],
    [COPY.level.look, 'Worth a look'],
    [COPY.level.ignored, 'Ignored'],
  ])('%s', (actual, expected) => expect(actual).toBe(expected));
});

describe('COPY.run: the provenance of the run (p6)', () => {
  it.each([
    [COPY.run.commit('a1b2c3d', 'main'), 'commit a1b2c3d on main'],
    [COPY.run.commit('a1b2c3d', null), 'commit a1b2c3d (detached)'],
    [COPY.run.dirty(3), 'dirty: 3 files were not committed when this run was made'],
    [COPY.run.dirty(1), 'dirty: 1 file was not committed when this run was made'],
    [COPY.run.dirty(null), 'dirty: files were not committed when this run was made'],
    [COPY.run.dirtyUnknown('timeout'), 'uncommitted changes were not checked: git did not answer in time'],
    [COPY.run.dirtyUnknown('error'), 'uncommitted changes were not checked: git could not be read'],
    [COPY.run.dirtyUnknown('not-a-repo'), 'uncommitted changes were not checked'], // a reason p6 never writes beside dirty: null
    [COPY.run.dirtyUnknown(undefined), 'uncommitted changes were not checked'],
    [COPY.run.gitUnknown('not-a-repo'), 'not a git repository'],
    [COPY.run.gitUnknown('no-git'), 'git was not found'],
    [COPY.run.gitUnknown('no-commit'), 'the repository has no commit yet'],
    [COPY.run.gitUnknown('timeout'), 'git did not answer in time'],
    [COPY.run.gitUnknown('error'), 'git could not be read'],
    [COPY.run.gitUnknown(undefined), 'git could not be read'],
    [COPY.run.app('1.4.2', 'package.json'), 'app version 1.4.2 (from package.json)'],
    [COPY.run.app('1.4.2', 'config'), 'app version 1.4.2 (from the config)'],
    [COPY.run.app('3.1.0', 'meta'), 'app version 3.1.0 (from a meta tag of the page)'],
    [COPY.run.app('2.14.0', 'ai'), 'app version 2.14.0 (read from the page by the AI review, not verified)'],
    [COPY.run.tool('0.3.0'), 'smokejumper 0.3.0'],
  ])('%s', (actual, expected) => expect(actual).toBe(expected));

  it('every reason and every source has a sentence of its own', () => {
    expect(new Set(GIT_REASONS.map((r) => COPY.run.gitUnknown(r))).size).toBe(GIT_REASONS.length);
    expect(new Set(APP_VERSION_SOURCES.map((s) => COPY.run.app('1.0.0', s))).size).toBe(APP_VERSION_SOURCES.length);
  });

  it('no provenance sentence prints a placeholder word for a missing value', () => {
    const sentences = [COPY.run.dirty(null), COPY.run.dirtyUnknown(undefined), COPY.run.gitUnknown(undefined), COPY.run.commit('a1b2c3d', null)];
    for (const s of sentences) expect(s).not.toMatch(/undefined|null|NaN/);
  });
});

describe('COPY: the words of the levels and the categories', () => {
  it('has a level word for every level and nothing else', () => {
    expect(Object.keys(COPY.level)).toEqual([...LEVELS]);
  });
  it('has a category word for every category, as the page prints them', () => {
    expect(Object.keys(COPY.category)).toEqual([...CATEGORIES]);
    expect(COPY.category).toEqual({
      a11y: 'Accessibility', layout: 'Layout', errors: 'Errors', network: 'Network', links: 'Links',
      performance: 'Performance', security: 'Security', unchecked: 'Could not be checked',
    });
  });
});

describe('COPY: the sentences that count', () => {
  it.each([
    [COPY.verdict.failAndUnchecked(1, 1), '1 problem must be fixed; 1 route could not be checked'],
    [COPY.verdict.failAndUnchecked(4, 2), '4 problems must be fixed; 2 routes could not be checked'],
    [COPY.verdict.uncheckedOnly(1), '1 route could not be checked'],
    [COPY.verdict.uncheckedOnly(2), '2 routes could not be checked'],
    [COPY.verdict.passWithSuggestions(19, 15), 'Nothing must be fixed. 19 suggestions on 15 routes.'],
    [COPY.verdict.passWithSuggestions(1, 1), 'Nothing must be fixed. 1 suggestion on 1 route.'],
    [COPY.analysis.flagged(1), 'code flagged 1 number; the AI was not asked'],
    [COPY.review.judgeOnly('declined'), 'The spec rules were judged by an AI, but the pages were not reviewed (declined).'],
    [COPY.review.judgeOnly('unattended'), 'The spec rules were judged by an AI, but the pages were not reviewed.'], // names no reason it was not told
    [COPY.review.judgeOnly(), 'The spec rules were judged by an AI, but the pages were not reviewed.'],
    [COPY.ai.notRun('declined'), 'not run (declined)'],
  ])('%s', (actual, expected) => expect(actual).toBe(expected));
});

describe('titleOf and whatToDo', () => {
  it.each([
    ['overflow', 'Content does not fit the screen', 'Make the content fit the screen width. Let a wide table scroll inside its own box and give long text or images a maximum width.'],
    ['a11y', 'Accessibility problem', 'Open the how-to-fix link, then change the marked element. Fix the critical and serious ones first.'],
    ['page', 'The page could not be checked', 'Fix what blocks the page (sign-in, address, server) and run again. Nothing was checked on it.'],
  ] as const)('the source %s has the title and sentence of copy.md', (source, title, todo) => {
    expect(titleOf(source)).toBe(title);
    expect(whatToDo(source)).toBe(todo);
  });

  it.each([
    ['perf', 'slow-api', 'A call is slow', 'Look at what the call does on the server; add an index, cache the result, or return less.'],
    ['security', 'secret-in-url', 'A secret is in a web address', 'Send it in a header or the request body instead, and replace the secret.'],
    ['page', 'redirected-to-login', 'The page needs a sign-in the run does not have', 'Give the run a saved sign-in (smokejumper auth), or refresh the saved one if it expired.'],
  ] as const)('the rule %s %s has the title and sentence of copy.md', (source, rule, title, todo) => {
    expect(titleOf(source, rule)).toBe(title);
    expect(whatToDo(source, rule)).toBe(todo);
  });

  it('an unknown rule gets the sentence of its source', () => {
    expect(whatToDo('perf', 'no-such-rule')).toBe(whatToDo('perf'));
    expect(titleOf('perf', 'no-such-rule')).toBe(titleOf('perf'));
  });

  it('a rule of another source gets the sentence of its own source, not that rule', () => {
    expect(whatToDo('console', 'slow-api')).toBe(whatToDo('console'));
  });

  it('a name that Object.prototype holds is not a rule', () => {
    expect(whatToDo('perf', 'constructor')).toBe(whatToDo('perf'));
    expect(titleOf('perf', '__proto__')).toBe(titleOf('perf'));
  });
});
