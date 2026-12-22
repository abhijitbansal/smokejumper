/**
 * What a run records of itself in `report.json` (v0.4 design, sections 3 and 4): the config snapshot, the git file names, and
 * what the run looked at (`run.looked`, `pages[].unfinished`, `pages[].capped`). Every key is optional, so a report of 0.3 parses.
 */
import { describe, expect, it } from 'vitest';
import { parseSpec, type Spec } from '@smokejumper/spec';
import {
  buildReport,
  fingerprint,
  ReportSchema,
  type Baseline,
  type PageResult,
  type ReportMeta,
  type RunConfig,
  type RunGit,
  type RunOutcome,
} from '../src/index';

const COMMIT = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const meta: ReportMeta = { toolVersion: '0.0.0', runId: 'r1', mode: 'run', baseURL: 'http://localhost:3100', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 };
const spec = (id: string, status: 'draft' | 'approved'): Spec => parseSpec(`---\nroute: /${id}\npurpose: p\nstatus: ${status}\n---\n`, `/r/${id}.md`, '/r').spec;
type Raw = RunOutcome['findings'][number];
const page = (over: Partial<PageResult> = {}): PageResult => ({ route: '/a', url: 'http://localhost:3100/a', viewport: 375, kind: 'page', status: 200, durationMs: 1, metrics: {}, ...over });
const outcome = (over: Partial<RunOutcome> = {}): RunOutcome => ({
  pages: [],
  findings: [],
  flows: [],
  judgments: [],
  judgeInputs: [],
  warnings: [],
  startedAt: '2026-12-21T12:00:00.000Z',
  durationMs: 5,
  budgetExhausted: false,
  ...over,
});
const build = (over: Partial<RunOutcome> = {}, withMeta: Partial<ReportMeta> = {}, specs: Spec[] = [spec('a', 'approved')], baseline: Baseline | null = null) =>
  buildReport(outcome(over), { ...meta, ...withMeta }, { baseline, specs });
// a reader that refuses a key this version does not know: a key the schema silently strips would pass the default schema
const StrictRun = ReportSchema.extend({ run: ReportSchema.shape.run.strict() });
const StrictPage = ReportSchema.extend({ pages: ReportSchema.shape.pages.element.strict().array() });

/** A token of a known shape; its first 4 characters are all a mask keeps. */
const TOKEN = `ghp_${'A'.repeat(36)}`;
/** Text of `length` characters with `TOKEN` across character 200, the place a cut falls: a cut before the mask leaves most of it. */
const acrossTheCut = (length: number): string => `${'x'.repeat(190)} ${TOKEN} ${'y'.repeat(length - 190 - TOKEN.length - 2)}`;

const config = (over: Partial<RunConfig> = {}): RunConfig => ({
  file: 'smokejumper.config.yaml',
  settings: [
    { key: 'viewports', value: '[375,1440]', state: 'changed' },
    { key: 'crawl.maxPages', value: '50', state: 'default' },
    { key: 'baseURL', value: 'http://localhost:3100', state: 'set' },
  ],
  flags: [{ name: '--max-pages', value: '20' }],
  env: ['SMOKEJUMPER_APP_VERSION'],
  ...over,
});

describe('run.config', () => {
  it('writes the snapshot of the meta, and the strict schema keeps every key of it', () => {
    const report = build({}, { config: config() });
    expect(report.run.config).toEqual(config());
    expect(StrictRun.safeParse(JSON.parse(JSON.stringify(report)))).toMatchObject({ success: true });
  });

  it('writes no run.config when the meta has none, as a report of 0.3 has none', () => {
    const report = build();
    expect('config' in report.run).toBe(false);
    expect(StrictRun.safeParse(report).success).toBe(true);
  });

  it('keeps a file of null, which says that no config file was used', () => {
    expect(build({}, { config: config({ file: null }) }).run.config?.file).toBeNull();
  });

  it.each([
    ['a setting value', (text: string) => config({ settings: [{ key: 'model.name', value: text, state: 'changed' }] }), (c: RunConfig) => c.settings[0]!.value],
    ['a flag value', (text: string) => config({ flags: [{ name: '--url', value: text }] }), (c: RunConfig) => c.flags[0]!.value],
    ['the file name', (text: string) => config({ file: text }), (c: RunConfig) => c.file ?? ''],
    ['the name of a variable', (text: string) => config({ env: [text] }), (c: RunConfig) => c.env[0]!],
  ])('masks a token across the cut of %s of 400 characters before it cuts, and the report parses', (_where, made, read) => {
    const report = build({}, { config: made(acrossTheCut(400)) });
    const stored = read(report.run.config!);
    // cut first, the first 200 characters would end in `ghp_AAAAA`, a token with no shape left to mask
    expect(stored).not.toContain('ghp_A');
    expect(stored.length).toBeLessThan(260);
    expect(stored).toMatch(/…\[\+\d+ characters #[0-9a-f]{8}\]$/);
    expect(ReportSchema.safeParse(JSON.parse(JSON.stringify(report))).success).toBe(true);
  });

  it('uses a fixture whose first 200 characters, cut before any masking, hold the start of the token (positive control of the four tests above)', () => {
    const text = acrossTheCut(400);
    expect(text).toHaveLength(400);
    expect(text.slice(0, 200).endsWith('ghp_AAAAA')).toBe(true);
    expect(text.slice(0, 200)).not.toContain(TOKEN);
  });

  it('does not lose the report when redaction makes a setting longer than it was (a query value becomes REDACTED)', () => {
    const longer = 'a?token=x&'.repeat(40);
    const report = build({}, { config: config({ settings: [{ key: 'model.name', value: longer, state: 'changed' }] }) });
    const stored = report.run.config!.settings[0]!.value;
    expect(stored).toContain('token=REDACTED');
    expect(stored.length).toBeLessThan(260);
    expect(ReportSchema.safeParse(JSON.parse(JSON.stringify(report))).success).toBe(true);
  });

  it('leaves a value of exactly 200 characters whole, and cuts one of 201', () => {
    const at = (length: number) => build({}, { config: config({ settings: [{ key: 'k', value: 'v'.repeat(length), state: 'changed' }] }) }).run.config!.settings[0]!.value;
    expect(at(200)).toBe('v'.repeat(200));
    expect(at(201)).toMatch(/^v{200}…\[\+1 characters #[0-9a-f]{8}\]$/);
  });

  it('keeps at most 200 settings, 100 flags and 100 variable names, so that the schema never refuses what it was handed', () => {
    const many = config({
      settings: Array.from({ length: 250 }, (_, i) => ({ key: `k${i}`, value: String(i), state: 'default' as const })),
      flags: Array.from({ length: 150 }, (_, i) => ({ name: `--f${i}`, value: 'x' })),
      env: Array.from({ length: 150 }, (_, i) => `V${i}`),
    });
    const stored = build({}, { config: many }).run.config!;
    expect([stored.settings.length, stored.flags.length, stored.env.length]).toEqual([200, 100, 100]);
    expect(stored.settings[199]!.key).toBe('k199');
  });
});

describe('run.git.files', () => {
  const git = (over: Partial<RunGit> = {}): RunGit => ({ commit: COMMIT, branch: 'main', dirty: true, changedFiles: 2, ...over });
  const files = (count: number) => Array.from({ length: count }, (_, i) => ({ status: ' M', path: `src/f${i}.ts` }));

  it('writes the names and what is left out, and the strict schema keeps both', () => {
    const stored = build({}, { git: git({ files: files(2), moreFiles: 3 }) });
    expect(stored.run.git?.files).toEqual(files(2));
    expect(stored.run.git?.moreFiles).toBe(3);
    expect(StrictRun.shape.run.safeParse(JSON.parse(JSON.stringify(stored.run))).success).toBe(true);
  });

  it('writes neither key when the meta has none, as a report of 0.3 has none', () => {
    const stored = build({}, { git: git() }).run.git!;
    expect('files' in stored).toBe(false);
    expect('moreFiles' in stored).toBe(false);
  });

  it('keeps 30 files and counts 5 more of 35 in moreFiles', () => {
    const stored = build({}, { git: git({ files: files(35) }) }).run.git!;
    expect(stored.files).toEqual(files(30));
    expect(stored.moreFiles).toBe(5);
  });

  it('adds what it cuts to what the reader of git already left out', () => {
    expect(build({}, { git: git({ files: files(32), moreFiles: 4 }) }).run.git?.moreFiles).toBe(6);
  });

  it('leaves exactly 30 files whole and gives no moreFiles', () => {
    const stored = build({}, { git: git({ files: files(30) }) }).run.git!;
    expect(stored.files).toHaveLength(30);
    expect('moreFiles' in stored).toBe(false);
  });

  it('drops a file whose status is not two characters of git, counts it, and the report parses', () => {
    const stored = build({}, { git: git({ files: [{ status: 'ZZ', path: 'a' }, { status: 'M', path: 'b' }, { status: '??', path: 'c' }, { status: 'RM', path: 'd' }] }) });
    expect(stored.run.git?.files).toEqual([{ status: '??', path: 'c' }, { status: 'RM', path: 'd' }]);
    expect(stored.run.git?.moreFiles).toBe(2);
    expect(ReportSchema.safeParse(JSON.parse(JSON.stringify(stored))).success).toBe(true);
  });

  it.each([-1, 0, 1.5, Number.NaN])('ignores a moreFiles of %j that is not a count of at least one', (moreFiles) => {
    expect('moreFiles' in build({}, { git: git({ files: files(1), moreFiles }) }).run.git!).toBe(false);
  });

  it('masks a token across the cut of a path of 400 characters before it cuts, and the report parses', () => {
    const report = build({}, { git: git({ files: [{ status: '??', path: acrossTheCut(400) }] }) });
    const stored = report.run.git!.files![0]!.path;
    expect(stored).not.toContain('ghp_A');
    expect(stored.length).toBeLessThan(260);
    expect(ReportSchema.safeParse(JSON.parse(JSON.stringify(report))).success).toBe(true);
  });

  it('masks a secret in a short path, where nothing is cut', () => {
    expect(build({}, { git: git({ files: [{ status: ' M', path: 'src/cb?token=abc123456.ts' }] }) }).run.git?.files?.[0]?.path).toBe('src/cb?token=REDACTED');
    expect(build({}, { git: git({ files: [{ status: ' M', path: `src/${TOKEN}.ts` }] }) }).run.git?.files?.[0]?.path).toBe('src/ghp_…REDACTED.ts');
  });

  describe('a report on disk that holds a value the schema must refuse', () => {
    const good = (): Record<string, any> => JSON.parse(JSON.stringify(build({}, { git: git({ files: files(2), moreFiles: 1 }) })));
    it('parses the unchanged copy (control)', () => {
      expect(ReportSchema.safeParse(good()).success).toBe(true);
    });
    it.each([
      ['31 files', (r: Record<string, any>) => (r.run.git.files = files(31))],
      ['a status of one character', (r: Record<string, any>) => (r.run.git.files[0].status = 'M')],
      ['a status of a letter git does not use', (r: Record<string, any>) => (r.run.git.files[0].status = 'ZZ')],
      ['a status of three characters', (r: Record<string, any>) => (r.run.git.files[0].status = ' M ')],
      ['a path that is not a string', (r: Record<string, any>) => (r.run.git.files[0].path = 4)],
      ['a moreFiles of 0', (r: Record<string, any>) => (r.run.git.moreFiles = 0)],
      ['a moreFiles that is not whole', (r: Record<string, any>) => (r.run.git.moreFiles = 1.5)],
    ])('does not parse %s', (_name, damage) => {
      const report = good();
      damage(report);
      expect(ReportSchema.safeParse(report).success).toBe(false);
    });
  });
});

describe('run.looked', () => {
  it('writes the checks and the rules the run left out, and the strict schema keeps both', () => {
    const looked = { checks: ['a11y', 'overflow'], rulesOff: ['unused-js', 'missing-headers:content-security-policy'] };
    const report = build({ looked });
    expect(report.run.looked).toEqual(looked);
    expect(StrictRun.safeParse(JSON.parse(JSON.stringify(report))).success).toBe(true);
  });

  it('writes no run.looked when the run recorded none, as a report of 0.3 has none', () => {
    expect('looked' in build().run).toBe(false);
  });

  it('keeps an empty list of checks: a run that looked at nothing says so', () => {
    expect(build({ looked: { checks: [], rulesOff: [] } }).run.looked).toEqual({ checks: [], rulesOff: [] });
  });
});

describe('pages[].unfinished', () => {
  const thrown = { incomplete: ['a11y'] };
  const approved = spec('a', 'approved');
  const draft = spec('a', 'draft');

  it('is the checks that did not finish on a page of an approved spec, beside incomplete, which keeps the exit code at 3', () => {
    const report = build({ pages: [page({ specId: 'a', ...thrown })] }, {}, [approved]);
    expect(report.pages[0]).toMatchObject({ incomplete: ['a11y'], unfinished: ['a11y'] });
    expect(report.summary.exitCode).toBe(3);
    expect(StrictPage.safeParse(report).success).toBe(true);
  });

  it('is kept on a page of a draft spec, which loses incomplete, so the exit code stays 0', () => {
    const report = build({ pages: [page({ specId: 'a', ...thrown })] }, {}, [draft]);
    expect(report.pages[0]).toHaveProperty('unfinished', ['a11y']);
    expect(report.pages[0]).not.toHaveProperty('incomplete');
    expect(report.summary.exitCode).toBe(0);
  });

  it('is absent on a page where every check finished', () => {
    expect(build({ pages: [page({ specId: 'a' })] }).pages[0]).not.toHaveProperty('unfinished');
  });

  it('keeps what the runner wrote when it differs from incomplete', () => {
    const report = build({ pages: [page({ specId: 'a', incomplete: ['a11y'], unfinished: ['a11y', 'perf'] })] });
    expect(report.pages[0]?.unfinished).toEqual(['a11y', 'perf']);
  });
});

describe('pages[].capped', () => {
  const node = (i: number, over: Partial<Raw> = {}): Raw => ({
    checkId: 'a11y',
    severity: 'high',
    gating: true,
    message: `contrast at #n${i}`,
    target: `color-contrast #n${String(i).padStart(2, '0')}`,
    selector: `#n${String(i).padStart(2, '0')}`,
    details: { ruleId: 'color-contrast' },
    route: '/a',
    url: 'http://localhost:3100/a',
    viewport: 375,
    specId: 'a',
    evidence: {},
    ...over,
  });
  const range = (to: number): number[] => Array.from({ length: to }, (_, k) => k + 1);
  const baselineOf = (nodes: number[]): Baseline => ({
    version: 1,
    createdAt: 'x',
    entries: nodes.map((i) => ({ fingerprint: fingerprint('a11y', '/a', `color-contrast #n${String(i).padStart(2, '0')}`), source: 'a11y', route: '/a', message: 'm' })),
  });
  const pages = [page({ viewport: 375 }), page({ viewport: 1440 }), page({ route: '/b', url: 'http://localhost:3100/b' })];

  it('names the a11y rule on every page of the route where baselined nodes were cut past 10, and on no other page', () => {
    const report = build({ pages, findings: range(12).map((i) => node(i)) }, {}, [spec('a', 'approved')], baselineOf(range(12)));
    expect(report.findings).toHaveLength(10);
    expect(report.pages.map((p) => [p.route, p.viewport, p.capped])).toEqual([
      ['/a', 375, ['color-contrast']],
      ['/a', 1440, ['color-contrast']],
      ['/b', 375, undefined],
    ]);
  });

  it('marks nothing when exactly 10 baselined nodes fit (positive control)', () => {
    const report = build({ pages, findings: range(10).map((i) => node(i)) }, {}, [spec('a', 'approved')], baselineOf(range(10)));
    expect(report.findings).toHaveLength(10);
    expect(report.pages.every((p) => !('capped' in p))).toBe(true);
  });

  it('adds the rule to what the pass wrote, sorted and without a repeat', () => {
    const own = [page({ capped: ['security', 'color-contrast'] })];
    const report = build({ pages: own, findings: range(12).map((i) => node(i)) }, {}, [spec('a', 'approved')], baselineOf(range(12)));
    expect(report.pages[0]?.capped).toEqual(['color-contrast', 'security']);
  });

  it('keeps what the pass wrote when nothing was cut here', () => {
    const report = build({ pages: [page({ capped: ['overflow'] })] });
    expect(report.pages[0]?.capped).toEqual(['overflow']);
    expect(StrictPage.safeParse(report).success).toBe(true);
  });
});

describe('a report of 0.3', () => {
  it('parses with none of the new keys, and writes none of them back', () => {
    const old = JSON.parse(JSON.stringify(build({ pages: [page()] })));
    for (const key of ['config', 'looked']) expect(old.run).not.toHaveProperty(key);
    expect(old.pages[0]).not.toHaveProperty('unfinished');
    expect(old.pages[0]).not.toHaveProperty('capped');
    const parsed = ReportSchema.parse(old);
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(old);
  });
});
