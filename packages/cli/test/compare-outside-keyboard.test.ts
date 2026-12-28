/** What `compare` calls fixed for `outside-links` (D600) and `keyboard` (D602): only what the later run did look at. */
import { describe, expect, it } from 'vitest';
import type { FindingRec, RunRec } from '../src/compare/record';
import { classify } from '../src/compare/rule';
import { finding, page, run } from './compare-fixture';

function thenResult(then: RunRec, now: RunRec): { result: string; why?: string } {
  const outcome = classify(then, now).before.find((o) => o.finding.id === 'f1');
  if (outcome === undefined) throw new Error('no earlier finding f1');
  return outcome.why === undefined ? { result: outcome.result } : { result: outcome.result, why: outcome.why };
}

const ADDRESS = 'https://docs.example.org/gone';
const dead = (over: Partial<FindingRec> = {}) => finding({ id: 'f1', source: 'outside-links', rule: 'dead-link', address: ADDRESS, ...over });
const CHECKS = ['outside-links', 'keyboard', 'console'];
const withLooked = (over: Partial<RunRec['looked']>): RunRec => ({ ...run(), looked: { checks: new Set(CHECKS), rulesOff: new Set(), ...over } });

describe('a dead link that is gone', () => {
  const then = run({ findings: [dead()], checks: CHECKS });

  it('is fixed when the later run asked and reports it no longer', () => {
    expect(thenResult(then, run({ checks: CHECKS }))).toEqual({ result: 'fixed' });
  });

  it('is not looked for when the later run did not check its address', () => {
    const now = withLooked({ unchecked: new Set([ADDRESS, 'https://other.example.org/']) });

    expect(thenResult(then, now)).toEqual({ result: 'not-checked', why: 'unchecked' });
  });

  it('is fixed when another address is the one that was not checked', () => {
    expect(thenResult(then, withLooked({ unchecked: new Set(['https://other.example.org/']) }))).toEqual({ result: 'fixed' });
  });

  it('is not looked for when the list of unchecked addresses was cut, as it may hold this one', () => {
    const now = withLooked({ unchecked: new Set(['https://other.example.org/']), uncheckedCut: true });

    expect(thenResult(then, now)).toEqual({ result: 'not-checked', why: 'unchecked' });
  });

  it('is not looked for when the check did not run, as when it was off', () => {
    expect(thenResult(then, run({ checks: ['console'] }))).toEqual({ result: 'not-checked', why: 'check' });
  });

  it('is not looked for when a page of another route that linked to it was not loaded', () => {
    const shared = run({ findings: [dead({ sharedRoutes: ['/a', '/b'] })], checks: CHECKS });

    expect(thenResult(shared, run({ checks: CHECKS }))).toEqual({ result: 'not-checked', why: 'page' });
    expect(thenResult(shared, run({ routes: ['/a', '/b'], checks: CHECKS }))).toEqual({ result: 'fixed' });
  });
});

describe('a keyboard problem that is gone', () => {
  const trap = finding({ id: 'f1', source: 'keyboard', rule: 'focus-trap', viewports: [375] });
  const then = run({ findings: [trap], checks: CHECKS });

  it('is fixed when the later run pressed Tab at that width, its widest', () => {
    expect(thenResult(then, run({ checks: CHECKS }))).toEqual({ result: 'fixed' });
  });

  // the check presses Tab at the widest width of a page only
  it('is not looked for when the later run has a wider screen for the route', () => {
    const now = run({ widths: [375, 1440], checks: CHECKS });

    expect(thenResult(then, now)).toEqual({ result: 'not-checked', why: 'width' });
  });

  it('is fixed when the wider screen is of another route', () => {
    const now = run({ checks: CHECKS, pages: [page('/a', 375), page('/b', 1440)] });

    expect(thenResult(then, now)).toEqual({ result: 'fixed' });
  });
});
