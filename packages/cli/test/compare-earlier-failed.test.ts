// When the comparison the page opens on has no warning, but one with a failed earlier run has, one neutral line names that run
// (D423, review C16): a second green run does not make the first one's loss disappear.
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { NOW, THEN, type BuiltPage } from './compare-built';
import { at, reportOf, setting, type Told } from './compare-coverage-run';
import { surfaces, type Surfaces } from './compare-surfaces';

const OLDER = '20261219-090000-cccc';
const OLDEST = '20261218-090000-dddd';

type Raw = NonNullable<BuiltPage['raws']>[number];
const boom: Raw = { checkId: 'console', target: 'TypeError boom', message: 'TypeError boom' };

const CART: BuiltPage = { route: '/cart', w: 375, raws: [boom] };
const reduced = (id: string, told: Told = {}): Report => reportOf(id, at('/'), { exitCode: 0, run: { excluded: { patterns: ['/cart'], paths: ['/cart'], more: 0 } }, ...told });
const full = (id: string, exitCode: 0 | 1 = 1): Report => reportOf(id, [...at('/'), CART], { exitCode });

const EVERY = (got: Surfaces): string[] => [got.page, got.terminal, got.markdown];

describe('a second reduced run after a failed full one', () => {
  const LINE = `Run ${OLDER} failed and also checked 1 route that this run does not.`;

  it('says one neutral line that names the failed run, and draws no warning', async () => {
    const got = await surfaces(reduced(NOW), reduced(THEN), full(OLDER));

    expect(got.run.ref).toBe(THEN);
    for (const said of EVERY(got)) expect(said).toContain(LINE);
    expect(got.terminal.split(LINE)).toHaveLength(2);
    expect(got.closing.endsWith(`; run ${OLDER} failed and also checked 1 route that this run does not`)).toBe(true);
    expect(got.warn).toBe('');
    expect(got.overview).toBe('');
    expect(got.run.failedBefore?.ref).toBe(OLDER);
  });

  it('names the newest failed run when two have something to say', async () => {
    const got = await surfaces(reduced(NOW), reduced(THEN), full(OLDER), full(OLDEST));

    expect(got.run.failedBefore?.ref).toBe(OLDER);
    for (const said of EVERY(got)) expect(said).not.toContain(`Run ${OLDEST} failed`);
  });

  it('says nothing when the older full run passed (near miss)', async () => {
    const passed = reportOf(OLDER, at('/', '/cart'), { exitCode: 0 });
    const got = await surfaces(reduced(NOW), reduced(THEN), passed);

    expect(got.run.failedBefore).toBeUndefined();
    expect(got.closing).not.toContain(OLDER);
  });

  it('says nothing when the default comparison has its own warning (near miss)', async () => {
    const got = await surfaces(reduced(NOW), full(THEN), full(OLDER));

    expect(got.overview).not.toBe('');
    expect(got.run.failedBefore).toBeUndefined();
    expect(got.closing).not.toContain(OLDER);
  });
});

describe('a hostile name of the failed run', () => {
  it('stays one line of text on every surface', async () => {
    const got = await surfaces(reduced(NOW), reduced(THEN), full('<img src=x> @everyone [x](http://evil.test)\n\u001b[31m'));

    expect(got.terminal).toContain('failed and also checked 1 route');
    for (const said of [got.terminal, got.closing]) expect(said).not.toContain('\u001b');
    expect(got.closing).not.toContain('\n');
    expect(got.markdown).not.toContain('<img');
    expect(got.markdown).not.toContain('@everyone');
    expect(got.html).not.toContain('<img src=x');
  });
});

describe('what the failed run had that this one has not', () => {
  it('was judged more strictly', async () => {
    const told = (gate: boolean): Told => ({ settings: [setting('checks.a11y.gate', gate)] });
    const strict = reportOf(OLDER, at('/'), { exitCode: 1, ...told(true) });
    const soft = (id: string): Report => reportOf(id, at('/'), { exitCode: 0, ...told(false) });

    const got = await surfaces(soft(NOW), soft(THEN), strict);

    for (const said of EVERY(got)) expect(said).toContain(`Run ${OLDER} failed and was judged more strictly than this run.`);
  });

  it('failed with a problem that does not fail this run and is not fixed', async () => {
    const accepted = (id: string): Report => {
      const report = reportOf(id, [CART], { exitCode: 0 });
      return { ...report, findings: report.findings.map((f) => ({ ...f, status: 'baseline' as const, gating: false })) };
    };

    const got = await surfaces(accepted(NOW), accepted(THEN), reportOf(OLDER, [CART], { exitCode: 1 }));

    for (const said of EVERY(got)) expect(said).toContain(`Run ${OLDER} failed, with 1 finding that does not fail this run and is not fixed.`);
  });
});
