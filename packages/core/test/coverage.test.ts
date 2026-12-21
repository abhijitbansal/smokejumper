/**
 * What a run looked at: `lookedOf` writes `run.looked` from the checks that ran, and `cappedMarks` says, for one check on one
 * page, whose list was cut or who answered from part of its data (v0.4 design, section 4).
 */
import { describe, expect, it } from 'vitest';
import { cappedMarks, lookedOf, needsPage, type CheckPlugin, type CheckSession, type RunScope } from '../src/index';

const plugin = (over: Partial<CheckPlugin> & { id: CheckPlugin['id'] }): CheckPlugin => ({ listener: false, create: () => ({}) as CheckSession, ...over });
const session = (over: Partial<CheckSession> = {}): CheckSession => ({ setup: async () => {}, collect: async () => {}, evaluate: async () => [], ...over });

describe('lookedOf', () => {
  const scope: RunScope = { devServer: false };

  it('lists the ids of the checks that ran, sorted and once each', () => {
    const looked = lookedOf([plugin({ id: 'perf' }), plugin({ id: 'a11y' }), plugin({ id: 'perf' })], scope);
    expect(looked.checks).toEqual(['a11y', 'perf']);
  });

  it('lists no check and no rule for a run with no check', () => {
    expect(lookedOf([], scope)).toEqual({ checks: [], rulesOff: [] });
  });

  it('collects the rules each check leaves out, sorted and once each, and asks each check with the scope of the run', () => {
    const seen: RunScope[] = [];
    const checks = [
      plugin({ id: 'perf', rulesOff: (run) => (seen.push(run), ['unused-js', 'heavy-page']) }),
      plugin({ id: 'security', rulesOff: () => ['missing-headers:content-security-policy', 'heavy-page'] }),
      plugin({ id: 'a11y' }),
    ];
    const looked = lookedOf(checks, { devServer: true });
    expect(looked.rulesOff).toEqual(['heavy-page', 'missing-headers:content-security-policy', 'unused-js']);
    expect(seen).toEqual([{ devServer: true }]);
  });

  it('keeps a check that leaves no rule out in checks (positive control)', () => {
    const looked = lookedOf([plugin({ id: 'a11y' }), plugin({ id: 'perf', rulesOff: () => ['unused-js'] })], scope);
    expect(looked).toEqual({ checks: ['a11y', 'perf'], rulesOff: ['unused-js'] });
  });
});

describe('needsPage', () => {
  it.each([
    ['a check that reads the page', { listener: false }, true],
    ['a listener check', { listener: true }, false],
    ['a check that says it needs no page', { listener: false, needsPage: false }, false],
    ['a listener that says it needs the page', { listener: true, needsPage: true }, true],
  ] as const)('is as the check says for %s', (_name, over, expected) => {
    expect(needsPage(plugin({ id: 'perf', ...over }))).toBe(expected);
  });
});

describe('cappedMarks', () => {
  it('is empty for a check with nothing cut on a page that did not stall', () => {
    expect(cappedMarks(plugin({ id: 'security', needsPage: false }), session(), false)).toEqual([]);
  });

  it('names the check that needs no page and answered after the page stalled', () => {
    expect(cappedMarks(plugin({ id: 'security', needsPage: false }), session(), true)).toEqual(['security']);
    expect(cappedMarks(plugin({ id: 'console', listener: true }), session(), true)).toEqual(['console']);
  });

  it('leaves a check that needs the page to `unfinished` after a stall, and names nothing for it', () => {
    expect(cappedMarks(plugin({ id: 'a11y' }), session(), true)).toEqual([]);
  });

  it('takes the ids the session names, and no more', () => {
    const marked = session({ capped: () => ['secret-in-url', 'cookie-flags'] });
    expect(cappedMarks(plugin({ id: 'security', needsPage: false }), marked, false)).toEqual(['cookie-flags', 'secret-in-url']);
  });

  it('names an id once when the stall and the session both give it', () => {
    const marked = session({ capped: () => ['security', 'open-cors'] });
    expect(cappedMarks(plugin({ id: 'security', needsPage: false }), marked, true)).toEqual(['open-cors', 'security']);
  });

  it('names the check when its own list of cuts throws, since nothing is known of what it cut', () => {
    const broken = session({
      capped: () => {
        throw new Error('boom');
      },
    });
    expect(cappedMarks(plugin({ id: 'overflow' }), broken, false)).toEqual(['overflow']);
  });
});
