import { describe, expect, it } from 'vitest';
import { aiPool, codePool, knownDefects, notesIn, randomOf, rowsToLabel, sharedKeys, shuffled } from '../bench/pool';
import type { Report } from '../bench/report';

const finding = (groupKey: string, more: object = {}) => ({ groupKey, source: 'links', message: `message ${groupKey}`, status: 'new', gating: true, route: '/', ...more });
const report = (more: object): Report => ({ findings: [], pages: [], summary: { exitCode: 0 }, ...more }) as unknown as Report;

describe('shuffled', () => {
  it('gives every value once, the same order for the same seed and another for another', () => {
    const values = Array.from({ length: 50 }, (_, i) => i);
    const first = shuffled(values, randomOf('one'));
    expect([...first].sort((a, b) => a - b)).toEqual(values);
    expect(shuffled(values, randomOf('one'))).toEqual(first);
    expect(shuffled(values, randomOf('two'))).not.toEqual(first);
    expect(first).not.toEqual(values);
  });
});

describe('aiPool', () => {
  const runs = [
    { variant: 'before' as const, run: 'crawl' as const, report: report({ review: { findings: [{ title: 'one', route: '/', onlyBefore: 1 }] }, analysis: { anomalies: [{ title: 'odd', cites: ['F1'] }] } }) },
    { variant: 'after' as const, run: 'journeys' as const, report: report({ review: { findings: [{ title: 'two', route: '/', onlyAfter: 1 }, { title: 'three', route: '/' }] } }) },
  ];
  it('mixes the findings of all runs under neutral ids and keeps the builds in the key only', () => {
    const { ai, anomaly, key } = aiPool(runs, randomOf('x'));
    expect(ai.map((row) => row.id)).toEqual(['R001', 'R002', 'R003']);
    const titled = Object.fromEntries(ai.map((row) => [row.title, key[row.id]]));
    expect(titled).toEqual({ one: ['before'], two: ['after'], three: ['after'] });
    expect(anomaly).toEqual([{ id: 'N001', title: 'odd' }]);
    expect(key.N001).toEqual(['before']);
  });
  it('shows each small finding of a joined line by itself, says nowhere that it was joined, and keeps the line for the count', () => {
    const line = { title: '2 small layout points', route: '/', category: 'layout', small: [{ title: 'four', route: '/', category: 'layout' }, { title: 'five', route: '/', category: 'layout' }] };
    const { ai, lines } = aiPool([{ variant: 'after', run: 'crawl', report: report({ review: { findings: [{ title: 'two', route: '/', category: 'layout' }, line] } }) }], randomOf('x'));
    expect(ai.map((row) => row.title).sort()).toEqual(['five', 'four', 'two']);
    expect(ai.flatMap((row) => Object.keys(row))).not.toContain('line');
    expect(Object.fromEntries(ai.map((row) => [row.title, lines[row.id]]))).toEqual({ two: undefined, four: 'crawl layout', five: 'crawl layout' });
  });
  it('shows only the fields that both builds write, so that no field tells the build', () => {
    expect(new Set(aiPool(runs, randomOf('x')).ai.flatMap((row) => Object.keys(row)))).toEqual(new Set(['id', 'title', 'route']));
  });
});

describe('codePool', () => {
  it('names one problem of both builds once, with its routes, without the note on gating', () => {
    const before = report({ findings: [finding('b', { route: '/2' }), finding('a', { message: 'message b (not gating: seen once)', groupKey: 'other' })] });
    const after = report({ findings: [finding('b'), finding('z', { source: 'a11y' })] });
    const { code, key } = codePool([{ variant: 'before', run: 'crawl', report: before }, { variant: 'after', run: 'crawl', report: after }]);
    expect(code).toEqual([
      { id: 'C001', check: 'a11y', message: 'message z', routes: ['/'] },
      { id: 'C002', check: 'links', message: 'message b', routes: ['/', '/2'] },
    ]);
    expect(key).toEqual({ C001: ['after'], C002: ['before', 'after'] });
  });
});

describe('rowsToLabel', () => {
  const crawls = [
    { variant: 'before' as const, folder: '/r/1', report: report({ findings: [finding('known1'), finding('known2')] }) },
    { variant: 'after' as const, folder: '/r/2', report: report({ findings: [finding('known1'), finding('fresh', { evidence: { screenshot: 'screenshots/p.png' }, details: { ruleId: 'r', newField: 1 } })] }) },
  ];
  const input = { site: 'alpha', crawls, isKnown: (key: string) => key.startsWith('known'), details: { links: new Set(['ruleId']) }, random: randomOf('x') };

  it('takes every problem without a label and as many with one, as controls', () => {
    const { rows, key, groupKeys } = rowsToLabel(input);
    expect(rows).toHaveLength(2);
    const fresh = Object.keys(groupKeys).find((id) => groupKeys[id] === 'fresh')!;
    expect(key[fresh]).toEqual(['after']);
    expect(rows.find((row) => row.id === fresh)).toMatchObject({ check: 'links', message: 'message fresh', routes: ['/'], count: 1, details: { ruleId: 'r' }, picture: '/r/2/screenshots/p.png' });
    expect(Object.values(groupKeys).filter((name) => name.startsWith('known'))).toHaveLength(1);
  });
  it('keeps in the key every run that reports the problem, also one that did not draw it', () => {
    const others = Array.from({ length: 11 }, (_, i) => finding(`o${i}`, { gating: false, details: { ruleId: `o${i}` } }));
    const late = { variant: 'after2' as const, run: 'journeys' as const, report: report({ findings: [...others, finding('fresh', { gating: false, details: { ruleId: 'last' } })] }) };
    const { key, groupKeys } = rowsToLabel({ ...input, reporting: [late] });
    expect(key[Object.keys(groupKeys).find((id) => groupKeys[id] === 'fresh')!]).toEqual(['after', 'after2']);
    expect(Object.values(groupKeys)).not.toContain('o1');
  });
  it('cuts long details', () => {
    const long = report({ findings: [finding('fresh', { details: { ruleId: 'x'.repeat(5000) } })] });
    expect(String(rowsToLabel({ ...input, crawls: [{ variant: 'after', folder: '/r', report: long }] }).rows[0]!.details)).toHaveLength(700);
  });
  it('refuses a picture outside the run', () => {
    const outside = report({ findings: [finding('fresh', { evidence: { screenshot: '../../secret.png' } })] });
    expect(() => rowsToLabel({ ...input, crawls: [{ variant: 'after', folder: '/r/2', report: outside }] })).toThrow('a picture leaves its run: ../../secret.png');
  });
  it('does not say that a row fails the run, nor which rows are controls', () => {
    for (const row of rowsToLabel(input).rows) expect(Object.keys(row)).not.toEqual(expect.arrayContaining(['gating']));
    expect(JSON.stringify(rowsToLabel(input).rows)).not.toMatch(/gating|known"|control/);
  });
  it('shows nothing when every problem has a label', () => {
    expect(rowsToLabel({ ...input, isKnown: () => true }).rows).toEqual([]);
  });
});

it('sharedKeys: the detail fields that both builds write, per check', () => {
  const before = report({ findings: [finding('a', { details: { x: 1, old: 1 } })] });
  const after = report({ findings: [finding('a', { details: { x: 1, new: 1 } }), finding('b', { source: 'perf', details: { y: 1 } })] });
  expect(sharedKeys([before], [after])).toEqual({ links: new Set(['x']) });
});

it('knownDefects: each defect of the site that a build still reports, with what it looks like and without its label', () => {
  const ledger = [
    { site: 'alpha', groupKey: 'a', label: 'real' as const, defect: 7 },
    { site: 'alpha', groupKey: 'b', label: 'real' as const, defect: 7 },
    { site: 'alpha', groupKey: 'gone', label: 'false' as const, defect: 9 },
    { site: 'beta', groupKey: 'a', label: 'real' as const, defect: 3 },
  ];
  expect(knownDefects(ledger, 'alpha', [report({ findings: [finding('a'), finding('b')] })])).toEqual([{ defect: 7, examples: ['links: message a [/]', 'links: message b [/]'] }]);
});

describe('notesIn a friction log', () => {
  it('takes each point of a list with the lines that belong to it', () => {
    expect(notesIn('# Friction\n\n- one\n  more of one\n* two\n3. three\n\nfree text\n')).toEqual(['one more of one', 'two', 'three']);
  });
  it('leaves out what stands under praise', () => {
    expect(notesIn('## Worked well\n- nice\n## Friction\n- bad\n### Observations\n- so\n')).toEqual(['bad']);
  });
  it('keeps what stands under "has not worked"', () => {
    expect(notesIn('## What has not worked\n- bad\n')).toEqual(['bad']);
  });
  it('refuses a log whose text holds no point, because an obstacle would be lost', () => {
    expect(() => notesIn('# Friction\n\nThe pack was unclear.\n')).toThrow('the notes hold text and no point of a list');
    expect(notesIn('# Friction\n')).toEqual([]);
  });
});
