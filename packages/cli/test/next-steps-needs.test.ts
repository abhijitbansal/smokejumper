// The two guards that keep a hint from offering what cannot work here or what was just done. No rule of the table gives them a case
// that bites today (each row already checks its own flag), so they are tested on their own: they are the net under a new row.
import { describe, expect, it } from 'vitest';
import { isUsable, repeatsCommand } from '../src/next-steps/needs';
import { words } from '../src/next-steps/rule';
import { ext } from '../src/next-steps/words';
import { ctxOf, outcomeOf } from './next-steps-scenarios';

describe('repeatsCommand: a hint never offers what was just done', () => {
  const ran = outcomeOf('routes', { routes: 4, withoutSpec: 1 });

  it('is true for the same command with no new flag', () => {
    expect(repeatsCommand(words('routes'), ran, ctxOf())).toBe(true);
  });

  it('is false for another command', () => {
    expect(repeatsCommand(words('plan', '--all'), ran, ctxOf())).toBe(false);
  });

  it('is false when the command brings a flag the person did not give, true when they gave every one of them', () => {
    expect(repeatsCommand(words('routes', '--crawl'), ran, ctxOf({ given: [] }))).toBe(false);
    expect(repeatsCommand(words('routes', '--crawl'), ran, ctxOf({ given: [{ flag: '--crawl', value: true }] }))).toBe(true);
  });

  it('is false for another subcommand of the same command, true for its own', () => {
    const status = outcomeOf('skills', { sub: 'status', changed: 2 }, { sub: 'status' });

    expect(repeatsCommand(words('skills', 'install'), status, ctxOf())).toBe(false);
    expect(repeatsCommand(words('skills', 'status'), status, ctxOf())).toBe(true);
  });
});

describe('isUsable: a hint never offers what cannot work here', () => {
  const ran = outcomeOf('history', { runs: 3 });

  it.each([
    ['run', words('run'), { hasConfig: false }],
    ['baseline', words('baseline'), { hasConfig: false }],
    ['plan', words('plan', '--all'), { hasConfig: false }],
    ['routes', words('routes'), { hasConfig: false }],
    ['spec', words('spec', 'proposals'), { hasConfig: false }],
    ['auth', words('auth', 'login', ext('user', 'name')), { hasConfig: false }],
    ['impact', words('impact', '--base', ext('main', 'ref')), { hasGit: false }],
    ['run --changed', words('run', '--changed', '--base', ext('main', 'ref')), { hasGit: false }],
  ])('refuses %s where its need is missing, and accepts it where the need is met (control)', (_name, command, missing) => {
    expect(isUsable(command, ran, ctxOf(missing))).toBe(false);
    expect(isUsable(command, ran, ctxOf())).toBe(true);
  });

  it('refuses a command that needs a project after the crawl of another site, and accepts one that does not', () => {
    const foreign = outcomeOf('crawl', { via: 'crawl', verdict: 'FAIL', anonymous: true, specs: null }, { code: 1 });

    expect(isUsable(words('run'), foreign, ctxOf())).toBe(false);
    expect(isUsable(words('plan', '--all'), foreign, ctxOf())).toBe(false);
    expect(isUsable(words('report'), foreign, ctxOf())).toBe(true);
    expect(isUsable(words('run'), outcomeOf('crawl', { via: 'crawl', verdict: 'FAIL', anonymous: false, specs: 2 }, { code: 1 }), ctxOf())).toBe(true);
  });

  it('accepts a command that runs anywhere in a folder with no config and no git (report, history, crawl, init)', () => {
    const nowhere = ctxOf({ hasConfig: false, hasGit: false });

    for (const command of [words('report'), words('history'), words('compare'), words('init'), words('skills', 'install')]) {
      expect(isUsable(command, ran, nowhere)).toBe(true);
    }
  });
});
