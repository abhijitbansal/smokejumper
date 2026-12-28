// A next-step hint after `run --ci` is a command that runs: `run` refuses `--scope all` beside `--changed` and `--ai on`
// beside `--no-model` (D610), and a hint repeats the flags that were typed.
import { describe, expect, it } from 'vitest';
import { hintText, nextSteps } from '../src/next-steps';
import type { GivenFlag } from '../src/given-flags';
import { ctxOf, outcomeOf, RUN_REF } from './next-steps-scenarios';

const hints = (facts: Parameters<typeof outcomeOf<'run'>>[1], given: GivenFlag[]): string[] => nextSteps(outcomeOf('run', facts), ctxOf({ given })).map(hintText);
const CI: GivenFlag = { flag: '--ci', value: true };

describe('hints after run --ci', () => {
  const passed = { verdict: 'PASS' as const, specs: 3, runRef: RUN_REF, url: 'http://localhost:3000' };

  it('offer no --changed run on top of a CI run, which picks its specs by the change already', () => {
    expect(hints(passed, []).join('\n')).toContain('run --changed --base <ref>');
    expect(hints(passed, [CI, { flag: '--scope', value: 'all' }]).join('\n')).not.toContain('--changed');
  });

  it('offer no --no-model run to a person who asked for AI', () => {
    const spent = { verdict: 'INCOMPLETE' as const, skippedPasses: 0, budgetExhausted: true, specs: 3, url: 'http://localhost:3000' };
    expect(hints(spent, [CI]).join('\n')).toContain('--no-model');
    expect(hints(spent, [CI, { flag: '--ai', value: 'on' }]).join('\n')).not.toContain('--no-model');
  });

  it('offer no plan command, which could call a model, after --ai off', () => {
    const none = { verdict: 'PASS' as const, specs: 0, runRef: RUN_REF };
    expect(hints(none, [CI, { flag: '--ai', value: 'on' }]).join('\n')).toContain('npx smokejumper plan --all');
    expect(hints(none, [CI, { flag: '--ai', value: 'off' }])).toEqual(['no specs yet; draft some for the pages found']);
  });

  it('offer a --spec run, not a --changed one, when the time budget cut a CI run short', () => {
    const cut = { verdict: 'INCOMPLETE' as const, skippedPasses: 4, budgetExhausted: true, specs: 3, url: 'http://localhost:3000' };
    expect(hints(cut, []).join('\n')).toContain('run --changed --base <ref>');
    const after = hints(cut, [CI]).join('\n');
    expect(after).not.toContain('--changed');
    expect(after).toContain('run --spec <glob> --ci');
  });
});
