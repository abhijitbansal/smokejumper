// `runSetupOf`: what `makeReport` hands to `buildReport` of the setup of a run (v0.4 design, section 3): the config snapshot, the git
// state with the known secrets taken out, and the order of the three steps (known secrets, then redaction by shape, then the cut).
// The whole run, with a secret in every place, is `run-setup-leak.test.ts`.
import { describe, expect, it } from 'vitest';
import { buildReport, ReportSchema, type ImpactSummary, type RunGit, type RunOutcome } from '@smokejumper/core';
import { resolveConfig } from '@smokejumper/spec';
import { FLAG_REFERENCE } from '../src/flag-reference';
import type { GitRead } from '../src/provenance/git';
import { runSetupOf, scopeOf } from '../src/provenance/run-setup';

const PLAIN = 'hunter2-like-secret';
const TOKEN = `ghp_${'Zq8Wx3Lm9Rt2Vb7Nc5Hd1Ks4Jf6Gp0YyUuIiOoEeAa'.slice(0, 40)}`;
const COMMIT = 'a'.repeat(40);

const configWith = (input: object = {}) => resolveConfig({ baseURL: 'http://localhost:3000', http: { headers: { 'x-bypass': PLAIN } }, ...input }, '/work/project', '/work/project/smokejumper.config.yaml');
const read = (git: RunGit | null, reason?: GitRead['reason']): GitRead => (git === null ? { git: null, reason: reason ?? 'not-a-repo' } : { git });
const dirty = (extra: Partial<RunGit> = {}): RunGit => ({ commit: COMMIT, branch: 'main', dirty: true, changedFiles: 1, files: [{ status: '??', path: 'a.txt' }], ...extra });

const outcome = (): RunOutcome => ({ pages: [], findings: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-21T10:00:00.000Z', durationMs: 0, budgetExhausted: false });

describe('scopeOf', () => {
  it.each([
    [{}, 'project'],
    [{ anonymous: true }, 'elsewhere'],
    [{ noConfig: true }, 'none'],
    [{ anonymous: false, noConfig: false }, 'project'],
    [{ anonymous: true, noConfig: true }, 'elsewhere'],
  ])('%j is %s', (input, scope) => {
    expect(scopeOf(input)).toBe(scope);
  });
});

describe('runSetupOf', () => {
  it('takes the known secrets of the session out of the branch and out of the names of the files', () => {
    const git = dirty({ branch: `feature/${PLAIN}`, files: [{ status: '??', path: `${PLAIN}.txt` }, { status: ' M', path: 'src/ok.ts' }] });

    const out = runSetupOf({ config: configWith(), env: {}, gitRead: read(git) });

    expect(out.git).toEqual({ ...git, branch: 'feature/REDACTED', files: [{ status: '??', path: 'REDACTED.txt' }, { status: ' M', path: 'src/ok.ts' }] });
  });

  it('writes the home directory of HOME and USERPROFILE as ~ in the settings, the flags and the git strings (S7)', () => {
    const config = configWith({ crawl: { exclude: ['/Users/alice/private/**'] } });
    const flags = [{ flag: '--spec', value: 'C:\\Users\\Alice\\specs\\*' }];
    const env = { HOME: '/Users/alice', USERPROFILE: 'C:\\Users\\Alice' };
    const git = dirty({ branch: 'fix/Users-alice', files: [{ status: '??', path: '/Users/alice/notes.txt' }] });

    const out = runSetupOf({ config, flags, env, gitRead: read(git) });

    expect(out.config.settings.find((s) => s.key === 'crawl.exclude')?.value).toBe('["~/private/**"]');
    expect(out.config.flags).toEqual([{ name: '--spec', value: '~\\specs\\*' }]);
    expect(out.git).toEqual({ ...git, files: [{ status: '??', path: '~/notes.txt' }] });
    expect(out.scrub('/Users/alice/x and /Users/alicia/y')).toBe('~/x and /Users/alicia/y');
  });

  it('keeps the three cases of git apart: not read (no key), read with nothing known (null), read', () => {
    const base = { config: configWith(), env: {} };

    expect('git' in runSetupOf({ ...base, gitRead: null })).toBe(false);
    expect(runSetupOf({ ...base, gitRead: read(null) }).git).toBeNull();
    expect(runSetupOf({ ...base, gitRead: read(dirty()) }).git).toEqual(dirty());
  });

  it('does not touch a git that has no names (a clean tree, or a count only)', () => {
    const clean: RunGit = { commit: COMMIT, branch: null, dirty: false, changedFiles: 0 };

    expect(runSetupOf({ config: configWith(), env: {}, gitRead: read(clean) }).git).toEqual(clean);
  });

  it('takes the secrets of SMOKEJUMPER_HEADERS out too, though no config holds them', () => {
    const env = { SMOKEJUMPER_HEADERS: 'x-env: env-only-secret-value' };

    const out = runSetupOf({ config: configWith(), env, gitRead: read(dirty({ branch: 'fix-env-only-secret-value' })) });

    expect(out.git?.branch).toBe('fix-REDACTED');
  });

  it('takes the known secrets out of the file names of the diff, and leaves its ids, rules and routes alone', () => {
    const impact: ImpactSummary = {
      affected: ['cart'],
      reason: { cart: [`src/${PLAIN}.ts`] },
      escalated: true,
      escalations: [{ file: `${PLAIN}.json`, rule: 'unmapped', detail: `${PLAIN}.json is not mapped` }],
      changedFiles: [{ path: `${PLAIN}.txt`, status: 'A' }],
      ignoredFiles: [`docs/${PLAIN}.md`],
      newRoutes: ['/cart'],
      warnings: [`a warning about ${PLAIN}`],
    };

    const out = runSetupOf({ config: configWith(), env: {}, gitRead: null, impact }).impact;

    expect(out).toEqual({
      affected: ['cart'],
      reason: { cart: ['src/REDACTED.ts'] },
      escalated: true,
      escalations: [{ file: 'REDACTED.json', rule: 'unmapped', detail: 'REDACTED.json is not mapped' }],
      changedFiles: [{ path: 'REDACTED.txt', status: 'A' }],
      ignoredFiles: ['docs/REDACTED.md'],
      newRoutes: ['/cart'],
      warnings: ['a warning about REDACTED'],
    });
  });

  it('has no impact when the run had no diff', () => {
    expect('impact' in runSetupOf({ config: configWith(), env: {}, gitRead: null })).toBe(false);
  });

  it('stores for a crawl of another site no file name, no git and only the rows marked as behaviour', () => {
    const out = runSetupOf({ config: configWith(), anonymous: true, env: {}, gitRead: null, flags: [{ flag: '--spec', value: 'cart' }, { flag: '--max-pages', value: '5' }] });

    expect(out.config.file).toBeNull();
    expect(out.config.flags).toEqual([{ name: '--max-pages', value: '5' }]);
    expect(out.config.settings.map((s) => s.key)).not.toContain('baseURL');
    expect('git' in out).toBe(false);
  });

  it('stores for a crawl with no config the defaults and a file of null', () => {
    const config = resolveConfig({ baseURL: 'https://other.example.test' }, '/work', null);

    const out = runSetupOf({ config, noConfig: true, env: {}, gitRead: null });

    expect(out.config.file).toBeNull();
    expect(out.config.settings.some((s) => s.key === 'baseURL')).toBe(true);
  });
});

describe('the setup in buildReport: known secrets, then redaction by shape, then the cut', () => {
  const meta = (setup: ReturnType<typeof runSetupOf>) => ({
    toolVersion: '0.4.0', runId: '20261221-100000-abcd', mode: 'run' as const, baseURL: 'http://localhost:3000', devServer: false, judge: 'off' as const,
    modelCalls: 0, costUsd: 0, config: setup.config, ...(setup.git === undefined ? {} : { git: setup.git }),
  });
  const built = (setup: ReturnType<typeof runSetupOf>) => buildReport(outcome(), meta(setup), { baseline: null, specs: [] });

  it('writes a report that parses when a file name of 400 characters holds a token across the cut, and shows no part of the token', () => {
    const name = `${'d'.repeat(190)}${TOKEN}${'e'.repeat(190)}.txt`;
    const setup = runSetupOf({ config: configWith(), env: {}, gitRead: read(dirty({ files: [{ status: '??', path: name }] })) });

    const report = built(setup);

    expect(name.length).toBeGreaterThan(400);
    expect(() => ReportSchema.parse(JSON.parse(JSON.stringify(report)))).not.toThrow();
    const text = JSON.stringify(report);
    expect(text).not.toContain(TOKEN.slice(4));
    expect(text).not.toContain(TOKEN.slice(4, 14));
  });

  it('writes a report that parses when redaction makes a setting longer', () => {
    // each `?token=x` of a value is masked with a longer mark: a value of text that redaction lengthens, as D346 found for a branch
    const globs = Array.from({ length: 60 }, (_, i) => `/a${i}?token=x&k=${TOKEN}`);
    const setup = runSetupOf({ config: configWith({ impact: { ignore: globs } }), env: {}, gitRead: null });

    const report = built(setup);

    expect(() => ReportSchema.parse(JSON.parse(JSON.stringify(report)))).not.toThrow();
    expect(JSON.stringify(report)).not.toContain(TOKEN.slice(4));
  });

  it('cuts a text of a setting, a flag and a file name to the same bound, saying how much was left out', () => {
    const long = 'x'.repeat(500);
    const setup = runSetupOf({
      config: configWith({ model: { name: long } }),
      env: {},
      gitRead: read(dirty({ files: [{ status: '??', path: long }] })),
      flags: [{ flag: '--spec', value: long }],
    });

    const report = built(setup);

    const name = report.run.config?.settings.find((s) => s.key === 'model.name')?.value ?? '';
    for (const text of [name, report.run.config?.flags[0]?.value ?? '', report.run.git?.files?.[0]?.path ?? '']) {
      expect(text.length).toBeLessThan(260);
      expect(text).toMatch(/…\[\+\d+ characters #[0-9a-f]{8}\]$/);
    }
  });

  it.each(FLAG_REFERENCE.map((row) => [row.flag, row.report] as const))('keeps a token and a known secret out of the flag %s (%s)', (flag, _mode) => {
    const setup = runSetupOf({ config: configWith(), env: {}, gitRead: null, flags: [{ flag, value: `${TOKEN}-${PLAIN}` }] });

    const text = JSON.stringify(built(setup).run.config?.flags);

    expect(text).not.toContain(TOKEN.slice(4));
    expect(text).not.toContain(PLAIN);
  });
});
