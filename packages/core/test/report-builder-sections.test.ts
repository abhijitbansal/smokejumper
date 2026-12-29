import { describe, expect, it } from 'vitest';
import { buildReport, ReportSchema, type ReportMeta, type RunOutcome } from '../src/index';
import { build, meta, outcome, pageOf, spec } from './report-builder-helpers';

describe('impact escalation rules in the report schema', () => {
  const withRule = (rule: string) =>
    buildReport(outcome([]), {
      ...meta,
      impact: {
        affected: ['a'],
        reason: { a: ['app/about/page.tsx'] },
        escalated: true,
        escalations: [{ file: 'app/about/page.tsx', rule: rule as 'global', detail: 'why' }],
        changedFiles: [{ path: 'app/about/page.tsx', status: 'M' }],
        ignoredFiles: [],
        newRoutes: [],
        warnings: [],
      },
    }, { baseline: null, specs: [spec('a', 'approved')] });

  // buildReport validates the report it builds, so a rule the schema does not list throws.
  it('accepts basepath-unknown', () => {
    const report = withRule('basepath-unknown');
    expect(report.impact?.escalations.map((e) => e.rule)).toEqual(['basepath-unknown']);
    expect(ReportSchema.safeParse(report).success).toBe(true);
  });

  it('still rejects a rule it does not know (control)', () => {
    expect(() => withRule('no-such-rule')).toThrow(/Invalid option/);
  });
});

describe('impact warnings in report.warnings (Task 3.4)', () => {
  const impact = (warnings: string[]) => ({
    affected: ['a'],
    reason: { a: ['lib/orphan.ts'] },
    escalated: true,
    escalations: [{ file: 'lib/orphan.ts', rule: 'unmapped' as const, detail: 'reaches no route' }],
    changedFiles: [{ path: 'lib/orphan.ts', status: 'M' as const }],
    ignoredFiles: [],
    newRoutes: [],
    warnings,
  });
  const withImpact = (warnings: string[], over: Partial<ReportMeta> = {}, run: string[] = []) =>
    buildReport(outcome([], { warnings: run }), { ...meta, impact: impact(warnings), ...over }, { baseline: null, specs: [spec('a', 'approved')] });

  it('appends the impact warnings after the run warnings', () => {
    const r = withImpact(['unmapped change: lib/orphan.ts (reaches no route); running all specs'], {}, ['a run warning']);
    expect(r.warnings).toEqual(['a run warning', 'unmapped change: lib/orphan.ts (reaches no route); running all specs']);
    expect(ReportSchema.safeParse(r).success).toBe(true);
  });

  it('keeps the crash line last', () => {
    const r = withImpact(['impact warning'], { crash: 'browser closed' }, ['a run warning']);
    expect(r.warnings).toEqual(['a run warning', 'impact warning', 'run stopped early: browser closed']);
  });

  it('adds nothing when the impact has no warnings or the run has no impact (positive control)', () => {
    expect(withImpact([], {}, ['a run warning']).warnings).toEqual(['a run warning']);
    expect(build([]).warnings).toEqual([]);
  });
});

describe('the page a flows pass ended on', () => {
  it('is kept in the report, redacted as the address of the page is', () => {
    const address = 'http://ci:hunter2secret@localhost:3100/done?token=s3cretvalue';
    const report = build([], [spec('a', 'approved')], null, { pages: [pageOf({ kind: 'flows', specId: 'a', url: address, endedOn: address })] });
    const masked = 'http://REDACTED@localhost:3100/done?token=REDACTED';
    expect([report.pages[0]?.url, report.pages[0]?.endedOn]).toEqual([masked, masked]);
  });
});

describe('what the run skipped (D304)', () => {
  const withSkips = (over: Partial<RunOutcome>, m: Partial<ReportMeta> = {}) =>
    buildReport(outcome([], over), { ...meta, ...m }, { baseline: null, specs: [spec('a', 'approved')] });

  it('writes run.safety with sorted paths and a count of the rest', () => {
    const paths = Array.from({ length: 53 }, (_, i) => `/delete/${String(i).padStart(2, '0')}`);
    const report = withSkips({ skippedPaths: paths });
    expect(report.run.safety).toEqual({ skippedPaths: paths.slice(0, 50), more: 3 });
    expect(report.warnings).toContain(`signed-in safety: 53 path(s) were not requested: ${paths.slice(0, 10).join(', ')} and 43 more`);
    expect(ReportSchema.safeParse(report).success).toBe(true);
  });

  it('names every path in the warning, without "and N more", when there are 10 or fewer', () => {
    const report = withSkips({ skippedPaths: ['/logout', '/users/sign_out'] });
    expect(report.run.safety).toEqual({ skippedPaths: ['/logout', '/users/sign_out'], more: 0 });
    expect(report.warnings).toEqual(['signed-in safety: 2 path(s) were not requested: /logout, /users/sign_out']);
  });

  it('writes no run.safety and no warning when nothing was skipped', () => {
    expect(withSkips({ skippedPaths: [] }).run.safety).toBeUndefined();
    const none = withSkips({});
    expect(none.run.safety).toBeUndefined();
    expect(none.warnings).toEqual([]);
  });

  it('puts the safety warning, then the excluded warning, after every warning the run already had, a stall included', () => {
    const stall = 'the page did not answer a read within 20 s (links); it was closed and its other reads were skipped';
    const report = withSkips({ warnings: [stall, 'first'], skippedPaths: ['/logout'], excludedPaths: ['/admin'] }, { crash: 'browser closed' });
    expect(report.warnings).toEqual([
      stall,
      'first',
      'signed-in safety: 1 path(s) were not requested: /logout',
      'excluded: 1 path(s) matched an exclude glob and were not visited: /admin',
      'run stopped early: browser closed',
    ]);
  });

  it('names the paths an exclude glob kept the crawl from visiting, and writes no report field for them', () => {
    const report = withSkips({ excludedPaths: ['/Admin/users', '/admin'] });
    expect(report.warnings).toEqual(['excluded: 2 path(s) matched an exclude glob and were not visited: /Admin/users, /admin']);
    expect(report.run.safety).toBeUndefined();
  });

  it('cuts the excluded warning at 10 paths and counts the rest', () => {
    const paths = Array.from({ length: 12 }, (_, i) => `/admin/${String(i).padStart(2, '0')}`);
    expect(withSkips({ excludedPaths: paths }).warnings).toEqual([
      `excluded: 12 path(s) matched an exclude glob and were not visited: ${paths.slice(0, 10).join(', ')} and 2 more`,
    ]);
  });
});

describe('the sign-in a crawl used (D322)', () => {
  const build = (over: Partial<RunOutcome>) => buildReport(outcome([], over), meta, { baseline: null, specs: [spec('a', 'approved')] });

  it('writes run.crawlAuth with the name the outcome carries, and the schema keeps it', () => {
    const report = build({ crawlAuth: 'user' });
    expect(report.run.crawlAuth).toBe('user');
    const parsed = ReportSchema.safeParse(report);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.run.crawlAuth).toBe('user');
  });

  it('writes no run.crawlAuth when the outcome has none', () => {
    expect('crawlAuth' in build({}).run).toBe(false);
  });
});

describe('the http access a run sent (D357)', () => {
  const build = (over: Partial<ReportMeta>) => buildReport(outcome([], {}), { ...meta, ...over }, { baseline: null, specs: [spec('a', 'approved')] });

  it('writes run.httpAccess true when the run sent a header or basic auth, and the schema keeps it', () => {
    const report = build({ httpAccess: true });
    expect(report.run.httpAccess).toBe(true);
    const parsed = ReportSchema.safeParse(report);
    expect(parsed.success && parsed.data.run.httpAccess).toBe(true);
  });

  it('writes no run.httpAccess when the run sent none (positive control)', () => {
    expect('httpAccess' in build({}).run).toBe(false);
  });

  it('the schema refuses a run.httpAccess that is not true', () => {
    const report = build({ httpAccess: true });
    expect(ReportSchema.safeParse({ ...report, run: { ...report.run, httpAccess: false } }).success).toBe(false);
  });
});

describe('the git state of the working tree a run read (D346)', () => {
  const COMMIT = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
  const build = (over: Partial<ReportMeta>) => buildReport(outcome([], {}), { ...meta, ...over }, { baseline: null, specs: [spec('a', 'approved')] });
  // a reader that refuses a key this version does not know: a key the schema silently strips would pass the default schema
  const StrictSchema = ReportSchema.extend({ run: ReportSchema.shape.run.strict() });
  const dirtyGit = { commit: COMMIT, branch: 'main', dirty: true, changedFiles: 3 };

  it('writes run.git and run.gitReason from the meta, and the strict schema keeps both', () => {
    const report = build({ git: { commit: COMMIT, branch: 'main', dirty: null, changedFiles: null }, gitReason: 'timeout' });
    expect(report.run.git).toEqual({ commit: COMMIT, branch: 'main', dirty: null, changedFiles: null });
    expect(report.run.gitReason).toBe('timeout');
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('writes the reason index-flags for a commit whose uncommitted state the index hides, and the strict schema keeps it', () => {
    const report = build({ git: { commit: COMMIT, branch: 'main', dirty: null, changedFiles: null }, gitReason: 'index-flags' });
    expect(report.run.gitReason).toBe('index-flags');
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('writes the reason filters for a commit whose only modified files use a git filter and were not compared, and the strict schema keeps it', () => {
    const report = build({ git: { commit: COMMIT, branch: 'main', dirty: null, changedFiles: null }, gitReason: 'filters' });
    expect(report.run.gitReason).toBe('filters');
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  // R4-B3: the files git-lfs covers that were not compared reach report.json, not only the terminal line (`--quiet` drops that)
  it.each([
    ['a dirty count', { ...dirtyGit, changedFiles: 1, notCompared: 2 }, undefined],
    ['dirty null with the reason filters', { commit: COMMIT, branch: 'main', dirty: null, changedFiles: null, notCompared: 2 }, 'filters' as const],
  ])('writes run.git.notCompared with %s, and the schema keeps it in what it parses', (_name, git, gitReason) => {
    const report = build({ git, ...(gitReason ? { gitReason } : {}) });
    expect(report.run.git).toEqual(git);
    const parsed = StrictSchema.safeParse(JSON.parse(JSON.stringify(report)));
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.run.git).toEqual(git);
  });

  it.each([0, -1, 1.5, '2'])('refuses run.git.notCompared %j: it is a count of at least one, or absent', (notCompared) => {
    const report = build({ git: { ...dirtyGit, notCompared: 1 } });
    const bad = { ...report, run: { ...report.run, git: { ...dirtyGit, notCompared } } };
    expect(ReportSchema.safeParse(bad).success).toBe(false);
  });

  it('writes a dirty count with no reason', () => {
    const report = build({ git: dirtyGit });
    expect(report.run.git).toEqual(dirtyGit);
    expect('gitReason' in report.run).toBe(false);
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('writes git: null with its reason, and the strict schema keeps it', () => {
    const report = build({ git: null, gitReason: 'not-a-repo' });
    expect(report.run.git).toBeNull();
    expect(report.run.gitReason).toBe('not-a-repo');
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('writes neither key when the meta has none, as a report of 0.2 has none', () => {
    const report = build({});
    expect('git' in report.run).toBe(false);
    expect('gitReason' in report.run).toBe(false);
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('keeps a commit as it is through the redaction of the whole report', () => {
    expect(build({ git: dirtyGit }).run.git?.commit).toBe(COMMIT);
  });

  it.each([
    ['a 64-character commit (SHA-256 object format)', 'f'.repeat(64)],
    ['a 40-character commit', '0'.repeat(40)],
  ])('the schema accepts %s', (_name, commit) => {
    expect(StrictSchema.safeParse(build({ git: { ...dirtyGit, commit } })).success).toBe(true);
  });

  describe('a report on disk that holds a value the schema must refuse', () => {
    const good = (): Record<string, any> => JSON.parse(JSON.stringify(build({ git: dirtyGit })));
    it('parses the unchanged copy (control)', () => {
      expect(ReportSchema.safeParse(good()).success).toBe(true);
    });
    it.each([
      ['a gitReason outside the list', (r: Record<string, any>) => (r.run.gitReason = 'because')],
      ['a commit that is not a string', (r: Record<string, any>) => (r.run.git.commit = 42)],
      ['a commit of 39 hex characters', (r: Record<string, any>) => (r.run.git.commit = COMMIT.slice(1))],
      ['a commit of 41 hex characters', (r: Record<string, any>) => (r.run.git.commit = `${COMMIT}0`)],
      ['a commit in capital letters', (r: Record<string, any>) => (r.run.git.commit = COMMIT.toUpperCase())],
      ['a commit of 40 characters with a backtick in it', (r: Record<string, any>) => (r.run.git.commit = `${COMMIT.slice(1)}\``)],
      ['a commit with a newline after 40 hex characters', (r: Record<string, any>) => (r.run.git.commit = `${COMMIT}\n`)],
      ['a negative count of changed files', (r: Record<string, any>) => (r.run.git.changedFiles = -1)],
      ['a fractional count of changed files', (r: Record<string, any>) => (r.run.git.changedFiles = 1.5)],
      ['a dirty flag that is not a boolean', (r: Record<string, any>) => (r.run.git.dirty = 'yes')],
    ])('does not parse %s', (_name, damage) => {
      const report = good();
      damage(report);
      expect(ReportSchema.safeParse(report).success).toBe(false);
    });
  });

  it('stores a branch of 500 characters cut, with the note capText adds, and the stored report parses', () => {
    const report = build({ git: { ...dirtyGit, branch: `feature/${'b'.repeat(492)}` } });
    const stored = report.run.git?.branch ?? '';
    expect(stored.startsWith(`feature/${'b'.repeat(292)}…[+200 characters #`)).toBe(true);
    expect(stored).toMatch(/…\[\+200 characters #[0-9a-f]{8}\]$/);
    expect(ReportSchema.safeParse(report).success).toBe(true);
  });

  it('leaves a branch that readRunGit already cut as it is, with one note only', () => {
    const cut = `${'b'.repeat(200)}…[+30 characters #0123abcd]`;
    expect(build({ git: { ...dirtyGit, branch: cut } }).run.git?.branch).toBe(cut);
  });

  it('masks a secret in a branch name, as it does in every string of the report', () => {
    expect(build({ git: { ...dirtyGit, branch: 'feature?token=abc123456' } }).run.git?.branch).toBe('feature?token=REDACTED');
  });
});

describe('the version of the app under test (D347)', () => {
  const build = (over: Partial<ReportMeta>) => buildReport(outcome([], {}), { ...meta, ...over }, { baseline: null, specs: [spec('a', 'approved')] });
  // a reader that refuses a key this version does not know: a key the schema silently strips would pass the default schema
  const StrictSchema = ReportSchema.extend({ run: ReportSchema.shape.run.strict() });
  const app = { version: '1.4.2', source: 'config' } as const;

  it('writes run.app from the meta, and the strict schema keeps it', () => {
    const report = build({ app });
    expect(report.run.app).toEqual({ version: '1.4.2', source: 'config' });
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it('writes no run.app when the meta has none', () => {
    const report = build({});
    expect('app' in report.run).toBe(false);
    expect(StrictSchema.safeParse(report).success).toBe(true);
  });

  it.each(['env', 'config', 'package.json', 'meta', 'next-data', 'header', 'ai'] as const)('the schema accepts the source %s', (source) => {
    expect(StrictSchema.safeParse(build({ app: { version: '1.4.2', source } })).success).toBe(true);
  });

  describe('a report on disk that holds an app the schema must refuse', () => {
    const good = (): Record<string, any> => JSON.parse(JSON.stringify(build({ app })));
    it('parses the unchanged copy (control)', () => {
      expect(ReportSchema.safeParse(good()).success).toBe(true);
    });
    it.each([
      ['markdown, a link and a mention in the version', (r: Record<string, any>) => (r.run.app.version = 'x` [l](http://evil) @team')],
      ['a version of 65 characters', (r: Record<string, any>) => (r.run.app.version = 'x'.repeat(65))],
      ['a version with a newline after a valid start', (r: Record<string, any>) => (r.run.app.version = '1.0\n::error::x')],
      ['an empty version', (r: Record<string, any>) => (r.run.app.version = '')],
      ['a version that is not a string', (r: Record<string, any>) => (r.run.app.version = 1)],
      ['a source that is not one of the seven', (r: Record<string, any>) => (r.run.app.source = 'page')],
      ['no source', (r: Record<string, any>) => delete r.run.app.source],
    ])('does not parse %s', (_name, damage) => {
      const report = good();
      damage(report);
      expect(ReportSchema.safeParse(report).success).toBe(false);
    });
  });

  it('keeps a version through the redaction of the whole report', () => {
    expect(build({ app: { version: 'a1b2c3d', source: 'meta' } }).run.app).toEqual({ version: 'a1b2c3d', source: 'meta' });
  });
});

describe('the page limit a crawl met (D309)', () => {
  const build = (over: Partial<RunOutcome>) => buildReport(outcome([], over), meta, { baseline: null, specs: [spec('a', 'approved')] });

  it('writes run.crawl with the limit and the count the outcome carries, and the schema keeps both', () => {
    const report = build({ crawl: { maxPages: 2, moreFound: 4 } });
    expect(report.run.crawl).toEqual({ maxPages: 2, moreFound: 4 });
    const parsed = ReportSchema.safeParse(report);
    expect(parsed.success && parsed.data.run.crawl).toEqual({ maxPages: 2, moreFound: 4 });
  });

  it('writes no run.crawl when the outcome has none', () => {
    expect('crawl' in build({}).run).toBe(false);
  });

  it.each([
    ['a limit of 0', { maxPages: 0, moreFound: 0 }],
    ['a negative count', { maxPages: 2, moreFound: -1 }],
    ['a fractional count', { maxPages: 2, moreFound: 1.5 }],
  ])('the report schema refuses %s', (_name, crawl) => {
    expect(() => build({ crawl })).toThrow(/crawl/); // buildReport parses its own output
  });

  it('writes run.site when the outcome holds what the site says of itself, and none otherwise', () => {
    const site = { title: 'Acme Shop', tagline: 'Tools.', icon: 'screenshots/site-icon.png' };
    const parsed = ReportSchema.safeParse(build({ site }));
    expect(parsed.success && parsed.data.run.site).toEqual(site);
    expect('site' in build({}).run).toBe(false);
  });

  it('writes run.startRoute when the outcome names the start page, and none otherwise', () => {
    const parsed = ReportSchema.safeParse(build({ startRoute: '/docs' }));
    expect(parsed.success && parsed.data.run.startRoute).toBe('/docs');
    expect('startRoute' in build({}).run).toBe(false);
  });
});
