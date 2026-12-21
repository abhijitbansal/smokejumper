import { describe, expect, it } from 'vitest';
import {
  MAX_ASKED_FLOWS,
  MAX_ASKED_IGNORES,
  MAX_ASKED_INVARIANTS,
  MAX_ASKED_SPECS,
  MAX_ASKED_STEPS,
  MAX_ASKED_TEXT_CHARS,
  MAX_ASKED_TOTAL_CHARS,
  MAX_SETTING_ITEMS,
} from '../src/run-record';
import { buildReport, ReportSchema, type AskedSpec, type ReportMeta, type RunAsked, type RunConfig } from '../src/index';
import { meta, outcome } from './report-builder-helpers';

const build = (over: Partial<ReportMeta> = {}) => buildReport(outcome([]), { ...meta, ...over }, { baseline: null, specs: [] });

// `run.asked` and `run.config.settings[].items` as `buildReport` writes them (D419): redacted, then cut to the limits the schema
// holds, so that a report at the end of a run is never refused.

const DIGEST = 'ab12'.repeat(16);
const spec = (over: Partial<AskedSpec> = {}): AskedSpec => ({
  id: 'home', route: '/', run: 'yes', status: 'approved', flows: [], invariants: [], ignores: [], digest: DIGEST, ...over,
});
const written = (asked: RunAsked) => build({ asked }).run.asked;
const one = (over: Partial<AskedSpec>): AskedSpec => written({ specs: [spec(over)], more: 0 })?.specs[0] as AskedSpec;
const many = <T>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i));

describe('run.asked', () => {
  it('is written as given, the digest with it', () => {
    const asked: RunAsked = {
      specs: [spec({ viewports: [375], budgets: { lcpMs: 2500, cls: 0 }, flows: [{ id: 'pay', steps: ['click Pay'], expect: 'a receipt shows' }], invariants: ['a title shows'], ignores: [{ check: 'console', pattern: 'x', reason: 'why' }] })],
      more: 0,
    };
    expect(written(asked)).toEqual(asked);
  });

  it('is absent when the caller made none', () => {
    expect(build().run).not.toHaveProperty('asked');
  });

  it('is in the report of a run that stopped early', () => {
    const report = build({ asked: { specs: [spec()], more: 0 }, crash: 'browser closed' });
    expect(report.run.asked?.specs.map((s) => s.id)).toEqual(['home']);
    expect(report.summary.exitCode).toBe(2);
  });

  it('redacts every text and then cuts it', () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_X0zQ0GQ0E';
    const long = 'x'.repeat(MAX_ASKED_TEXT_CHARS + 50);
    const got = one({ flows: [{ id: 'pay', steps: [`type ${token}`, long], expect: long }], invariants: [long], ignores: [{ check: 'console', pattern: long, reason: token }] });
    expect(JSON.stringify(got)).not.toContain(token);
    const texts = [got.flows[0]?.steps[1], got.flows[0]?.expect, got.invariants[0], got.ignores[0]?.pattern];
    for (const text of texts) expect(text).toMatch(/^x{300}…\[\+50 characters #[0-9a-f]{8}\]$/);
    expect(got).not.toHaveProperty('cut');
  });

  it('counts the specs past the limit', () => {
    const got = written({ specs: many(MAX_ASKED_SPECS + 3, (i) => spec({ id: `s${i}` })), more: 2 });
    expect(got?.specs).toHaveLength(MAX_ASKED_SPECS);
    expect(got?.more).toBe(5);
  });

  it.each<[string, Partial<AskedSpec>]>([
    ['more flows', { flows: many(MAX_ASKED_FLOWS + 1, (i) => ({ id: `f${i}`, steps: ['go'] })) }],
    ['more steps in a flow', { flows: [{ id: 'f', steps: many(MAX_ASKED_STEPS + 1, (i) => `step ${i}`) }] }],
    ['more invariants', { invariants: many(MAX_ASKED_INVARIANTS + 1, (i) => `rule ${i}`) }],
    ['more ignore entries', { ignores: many(MAX_ASKED_IGNORES + 1, (i) => ({ check: 'console', pattern: `p${i}` })) }],
  ])('keeps no text of a spec that has %s than a report holds, and keeps its digest, sizes and budgets', (_name, over) => {
    const got = one({ ...over, viewports: [375], budgets: { lcpMs: 2000 } });
    expect(got).toEqual({ id: 'home', route: '/', run: 'yes', status: 'approved', viewports: [375], budgets: { lcpMs: 2000 }, flows: [], invariants: [], ignores: [], digest: DIGEST, cut: true });
  });

  it('keeps no text of the specs past the total, and the ones before it whole', () => {
    const step = 'y'.repeat(MAX_ASKED_TEXT_CHARS);
    const big = (i: number) => spec({ id: `s${String(i).padStart(3, '0')}`, flows: many(10, (f) => ({ id: `f${f}`, steps: many(MAX_ASKED_STEPS, () => step) })) });
    const got = written({ specs: many(4, big), more: 0 }) as RunAsked;
    expect(got.specs.map((s) => s.cut ?? false)).toEqual([false, false, true, true]);
    expect(JSON.stringify(got).length).toBeLessThan(MAX_ASKED_TOTAL_CHARS + 20_000);
    expect(got.specs[3]?.digest).toBe(DIGEST);
  });

  it('a spec that says it is cut stays cut', () => {
    expect(one({ cut: true }).cut).toBe(true);
  });
});

describe('the entries of a list setting', () => {
  const config = (over: Partial<RunConfig['settings'][number]>): RunConfig => ({
    file: null, flags: [], env: [], settings: [{ key: 'exclude', value: '["/a"]', state: 'changed', ...over }],
  });
  const setting = (over: Partial<RunConfig['settings'][number]>) => build({ config: config(over) }).run.config?.settings[0];

  it('are written beside the one-line value, each with its own cut', () => {
    const long = `/${'a'.repeat(400)}`;
    const got = setting({ items: ['/admin/**', long] });
    expect(got?.items?.[0]).toBe('/admin/**');
    expect(got?.items?.[1]).toMatch(/^\/a{299}…\[\+101 characters #[0-9a-f]{8}\]$/);
    expect(got).not.toHaveProperty('moreItems');
  });

  it('past the limit are counted', () => {
    const got = setting({ items: many(MAX_SETTING_ITEMS + 2, (i) => `/p${i}`), moreItems: 1 });
    expect(got?.items).toHaveLength(MAX_SETTING_ITEMS);
    expect(got?.moreItems).toBe(3);
  });

  it('are absent for a setting that has none', () => {
    expect(setting({})).not.toHaveProperty('items');
  });

  it('leaves a report that parses', () => {
    const report = build({ config: config({ items: [] }), asked: { specs: [spec()], more: 0 } });
    expect(ReportSchema.safeParse(report).success).toBe(true);
  });
});
