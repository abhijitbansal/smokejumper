import { describe, expect, it } from 'vitest';
import { nextLedger } from '../bench/figures';

describe('nextLedger', () => {
  const site = (label: 'real' | 'false', defect: number) => ({ rows: [{ id: 'r1', label, defect }, { id: 'r2', label: 'false' as const, defect: 9 }], pool: [], blind: [] });
  it('adds the labels of this sitting for each reviewer and never changes an earlier one', () => {
    const setup = { notes: [], obstacles: [] };
    const old = { site: 'alpha', groupKey: 'old', label: 'trivial' as const, defect: 9 };
    const next = nextLedger({
      sites: ['alpha'],
      reviewers: { A: { sites: { alpha: site('real', 1001) }, setup }, B: { sites: { alpha: site('false', 1004) }, setup } },
      key: { letters: {}, findings: {}, notes: {}, rows: { alpha: { r1: 'new', r2: 'old' } } },
      ledger: { A: [old], B: [old] },
    });
    expect(next.A).toEqual([old, { site: 'alpha', groupKey: 'new', label: 'real', defect: 1001 }]);
    expect(next.B).toEqual([old, { site: 'alpha', groupKey: 'new', label: 'false', defect: 1004 }]);
  });
});
