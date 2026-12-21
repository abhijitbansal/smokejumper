import { describe, expect, it } from 'vitest';
import { fitProposals } from '../src/commands/plan-ingest-flows';
import { MAX_SPEC_UPDATES } from '../src/commands/spec-refresh-answer';
import type { SpecProposal } from '../src/commands/spec-refresh-write';

// What a proposals file of at most MAX_SPEC_UPDATES keeps when an ingest adds proposals to an earlier answer of the same drafter.
// `base` tells the two apart: the earlier proposal of a spec has an `a` base, the fresh one a `b` base.

const proposal = (specId: string, base: 'a' | 'b'): SpecProposal => ({
  specId,
  relFile: `drafts/${specId}.md`,
  status: 'draft',
  why: 'flows',
  base: base.repeat(64),
  changes: [{ field: 'flows', before: [], after: [{ id: 'buy', steps: ['Click "Buy"'] }] }],
});
const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `p${String(i).padStart(3, '0')}`);
const earlierOf = (specIds: string[]): SpecProposal[] => specIds.map((id) => proposal(id, 'a'));
const freshOf = (specIds: string[]): SpecProposal[] => specIds.map((id) => proposal(id, 'b'));
const baseOf = (all: readonly SpecProposal[], id: string): string | undefined => all.find((p) => p.specId === id)?.base[0];

describe('fitProposals', () => {
  it('takes a fresh proposal of a new spec while there is room, in the order of spec ids, and names the rest', () => {
    const fit = fitProposals(earlierOf(ids(190)), freshOf(['z-late', 'a-early', 'm-mid', ...Array.from({ length: 10 }, (_, i) => `n${i}`)]));
    expect(fit.all).toHaveLength(MAX_SPEC_UPDATES);
    expect(fit.taken.map((p) => p.specId)).toEqual(['a-early', 'm-mid', 'n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7']);
    expect(fit.leftOut).toEqual(['n8', 'n9', 'z-late']);
  });

  it('a fresh proposal for a spec that has one takes its place and needs no room', () => {
    const fit = fitProposals(earlierOf(ids(MAX_SPEC_UPDATES)), freshOf(['p000', 'p199']));
    expect(fit.leftOut).toEqual([]);
    expect(fit.all).toHaveLength(MAX_SPEC_UPDATES);
    expect(baseOf(fit.all, 'p000')).toBe('b');
    expect(baseOf(fit.all, 'p199')).toBe('b');
    expect(baseOf(fit.all, 'p100')).toBe('a');
  });

  // the first design freed the earlier proposal of every spec in `fresh` and then gave the room to the new specs that sort first,
  // so a spec whose fresh proposal sorted last lost both
  it('a spec with an earlier proposal keeps a proposal when a new spec that sorts before it is left out', () => {
    const fit = fitProposals(earlierOf(ids(MAX_SPEC_UPDATES)), freshOf(['a-new', 'p199']));
    expect(fit.leftOut).toEqual(['a-new']);
    expect(fit.all.map((p) => p.specId)).toContain('p199');
    expect(baseOf(fit.all, 'p199')).toBe('b');
    expect(fit.all).toHaveLength(MAX_SPEC_UPDATES);
  });

  it('never holds more than the cap, and the earlier proposals of other specs all stay', () => {
    const earlier = ids(MAX_SPEC_UPDATES);
    const fit = fitProposals(earlierOf(earlier), freshOf(['a-new', 'b-new', 'p003', 'p150']));
    expect(fit.all).toHaveLength(MAX_SPEC_UPDATES);
    expect(fit.all.map((p) => p.specId).sort()).toEqual([...earlier].sort());
    expect(fit.taken.map((p) => p.specId)).toEqual(['p003', 'p150']);
    expect(fit.leftOut).toEqual(['a-new', 'b-new']);
  });

  it('keeps the list sorted by spec id, and does not change the earlier proposals it keeps', () => {
    const fit = fitProposals(earlierOf(['m', 'c']), freshOf(['x', 'a']));
    expect(fit.all.map((p) => p.specId)).toEqual(['a', 'c', 'm', 'x']);
    expect(['a', 'c', 'm', 'x'].map((id) => baseOf(fit.all, id))).toEqual(['b', 'a', 'a', 'b']);
  });

  it('with no earlier proposal it takes the first MAX_SPEC_UPDATES by id (control)', () => {
    const fit = fitProposals([], freshOf(ids(MAX_SPEC_UPDATES + 3)));
    expect(fit.taken).toHaveLength(MAX_SPEC_UPDATES);
    expect(fit.leftOut).toEqual(ids(MAX_SPEC_UPDATES + 3).slice(MAX_SPEC_UPDATES));
  });
});
