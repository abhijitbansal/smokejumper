import { lstat, mkdir, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { fc, it } from '@fast-check/vitest';
import type { Finding } from '../src/index';
import { carryOverEntries, createRunDir, InfraError, newRunId, pageKey, readBaseline, routeSlug, RUN_ID_PATTERN, RUN_NAME_RULE, runNameProblem, userSlug, writeBaseline } from '../src/index';
import { makeTempDir } from '../../../test/helpers/tmp';

describe('userSlug', () => {
  it.each([
    ['Pat.Tester', 20, 'pat-tester'], // the whole name, not the part before the first dot
    ['CORP\\Pat.Tester', 20, 'pat-tester'], // a Windows account name: the user part only
    ['CORP\\', 20, null],
    ['BUILD_USER 7', 20, 'build-user-7'],
    ['_svc.ci_', 20, 'svc-ci'],
    ['a'.repeat(19) + '-' + 'b'.repeat(20), 20, 'a'.repeat(19)], // cut at 20 leaves a trailing "-", which is trimmed
    ['a'.repeat(21), 20, 'a'.repeat(20)],
    ['---', 20, null],
    ['', 20, null],
    ['ноутбук', 20, null], // no ASCII letter or digit is left
    ['café-01', 20, 'caf-01'],
  ] as const)('userSlug(%j, %i) is %j', (name, max, want) => expect(userSlug(name, max)).toBe(want));

  // weighted to what a cut, a trim or the `DOMAIN\` rule can go wrong on, next to any text at all: short words with one
  // separator between them, long enough that a separator often falls where a cut is made
  const words = fc.array(fc.string({ unit: fc.constantFrom('a', 'B', '7'), minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 30, size: 'max' });
  const userName = fc.oneof(
    fc.string(),
    fc.tuple(words, fc.constantFrom('.', '-', '_', ' ', '\\', 'é')).map(([parts, separator]) => parts.join(separator)),
  );

  it.prop([userName])('any name gives a run id and a name part of a shareable copy that the patterns accept', (name) => {
    expect(RUN_ID_PATTERN.test(newRunId(new Date('2026-12-19T22:15:00Z'), name))).toBe(true);
    expect(userSlug(name, 63) ?? 'no-name').toMatch(/^[a-z0-9-]{1,63}$/); // what `shareCopies` matches
  });
});

describe('RUN_ID_PATTERN and the group-name rule', () => {
  it.each([
    ['20261213-101500-a1b2', true],
    ['20261219-221500-dev-mbp-a1b2', true],
    ['20261219-221500-a-a1b2', true],
    ['20261219-221500-' + 'a'.repeat(20) + '-a1b2', true],
    ['20261219-221500-' + 'a'.repeat(21) + '-a1b2', false],
    ['20261219-221500--a1b2', false],
    ['20261219-221500-Dev-a1b2', false],
    ['20261219-221500-dev--a1b2', false],
    ['20261219-221500-dev-a1b', false],
  ] as const)('RUN_ID_PATTERN.test(%j) is %j', (id, ok) => expect(RUN_ID_PATTERN.test(id)).toBe(ok));

  it('a group name shaped like either kind of run id is refused, and the rule names both shapes', () => {
    expect(runNameProblem('20261219-221500-dev-mbp-a1b2')).toBe(RUN_NAME_RULE);
    expect(runNameProblem('20261219-221500-a1b2')).toBe(RUN_NAME_RULE);
    expect(runNameProblem('pr-42')).toBeNull();
    expect(RUN_NAME_RULE).toContain('YYYYMMDD-HHMMSS-xxxx');
    expect(RUN_NAME_RULE).toContain('YYYYMMDD-HHMMSS-<user>-xxxx');
  });
});

describe('runNameProblem', () => {
  it.each(['a', '0', 'pr-42', 'v1.2_rc-3', 'latest2', '2026-12-13', 'a'.repeat(64)])('accepts %j', (name) => {
    expect(runNameProblem(name)).toBeNull();
  });
  it.each(['', 'a'.repeat(65), 'PR-42', '-a', '.a', '_a', '.', '..', 'a/b', 'a\\b', 'a b', 'é', 'a\n', 'latest', 'latest.txt', '20261213-101500-a1b2'])(
    'refuses %j with the rule', (name) => {
      expect(runNameProblem(name)).toBe(RUN_NAME_RULE);
    });
});

describe('newRunId', () => {
  it('is the UTC time as YYYYMMDD-HHMMSS and 4 random hex characters', () => {
    const id = newRunId(new Date('2026-12-19T22:15:00Z'));
    expect(id).toMatch(/^20261219-221500-[0-9a-f]{4}$/);
    expect(RUN_ID_PATTERN.test(id)).toBe(true);
  });

  it('reads the time in UTC, pads every field and rolls the year over', () => {
    expect(newRunId(new Date('2027-01-02T03:04:05Z'))).toMatch(/^20270102-030405-[0-9a-f]{4}$/);
  });

  it('puts the user name between the time and the random part, and leaves it out with none', () => {
    const now = new Date('2026-12-19T22:15:00Z');
    const named = newRunId(now, 'Pat.Tester');
    expect(named).toMatch(/^20261219-221500-pat-tester-[0-9a-f]{4}$/);
    expect(RUN_ID_PATTERN.test(named)).toBe(true);
    expect(newRunId(now)).toMatch(/^20261219-221500-[0-9a-f]{4}$/);
    expect(newRunId(now, null)).toMatch(/^20261219-221500-[0-9a-f]{4}$/);
    expect(newRunId(now, '---')).toMatch(/^20261219-221500-[0-9a-f]{4}$/);
  });

  it('cuts the name part of the id at 20 characters', () => {
    expect(newRunId(new Date('2026-12-19T22:15:00Z'), 'a'.repeat(30))).toMatch(/^20261219-221500-a{20}-[0-9a-f]{4}$/);
  });
});

describe('createRunDir', () => {
  it('files a named run under <runsDir>/<name>/ and points both latest.txt files at it', async () => {
    const runsDir = await makeTempDir('sj-runs-');
    const run = await createRunDir(runsDir, 'pr-42');
    expect(run).toEqual({ runId: expect.stringMatching(/^\d{8}-\d{6}-[0-9a-f]{4}$/), runName: 'pr-42', runRef: `pr-42/${run.runId}`, runDir: join(runsDir, 'pr-42', run.runId) });
    expect((await stat(run.runDir)).isDirectory()).toBe(true);
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`pr-42/${run.runId}\n`);
    expect(await readFile(join(runsDir, 'pr-42', 'latest.txt'), 'utf8')).toBe(`${run.runId}\n`);
  });

  it('keeps the earlier run of a group when the name is used again', async () => {
    const runsDir = await makeTempDir('sj-runs-');
    const first = await createRunDir(runsDir, 'pr-42');
    let second = await createRunDir(runsDir, 'pr-42');
    // same second and same 4 hex characters would reuse one directory: draw again (bounded arrange step)
    for (let attempt = 0; attempt < 5 && second.runId === first.runId; attempt += 1) second = await createRunDir(runsDir, 'pr-42');
    expect(second.runId).not.toBe(first.runId);
    expect((await readdir(join(runsDir, 'pr-42'))).sort()).toEqual([first.runId, second.runId, 'latest.txt'].sort());
    expect(await readFile(join(runsDir, 'pr-42', 'latest.txt'), 'utf8')).toBe(`${second.runId}\n`);
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`pr-42/${second.runId}\n`);
  });

  it('an unnamed run after a named one keeps the 0.1.0 layout and leaves the group pointer alone', async () => {
    const runsDir = await makeTempDir('sj-runs-');
    const named = await createRunDir(runsDir, 'pr-42');
    const unnamed = await createRunDir(runsDir);
    expect(unnamed).toEqual({ runId: expect.stringMatching(/^\d{8}-\d{6}-[0-9a-f]{4}$/), runName: null, runRef: unnamed.runId, runDir: join(runsDir, unnamed.runId) });
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`${unnamed.runId}\n`);
    expect(await readFile(join(runsDir, 'pr-42', 'latest.txt'), 'utf8')).toBe(`${named.runId}\n`);
  });

  it.each(['latest', 'latest.txt', '..', 'a/b', 'PR', '20261213-101500-a1b2'])('refuses the name %j and creates nothing', async (name) => {
    const runsDir = await makeTempDir('sj-runs-');
    const failure = await createRunDir(runsDir, name).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(InfraError);
    expect((failure as Error).message).toBe(RUN_NAME_RULE);
    expect(await readdir(runsDir)).toEqual([]);
  });

  it('puts the user name between the time and the random part', async () => {
    const runsDir = await makeTempDir('sj-runs-');
    const run = await createRunDir(runsDir, undefined, { user: 'Pat.Tester', now: new Date('2026-12-19T22:15:00Z') });
    expect(run.runId).toMatch(/^20261219-221500-pat-tester-[0-9a-f]{4}$/);
    expect(run.runDir).toBe(join(runsDir, run.runId));
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`${run.runId}\n`);
  });

  it.each([[null], [undefined], ['---']] as const)('with user %j it makes an id with no name (control)', async (user) => {
    const runsDir = await makeTempDir('sj-runs-');
    const run = await createRunDir(runsDir, undefined, { user, now: new Date('2026-12-19T22:15:00Z') });
    expect(run.runId).toMatch(/^20261219-221500-[0-9a-f]{4}$/);
  });

  it('creates a dated directory and records it in latest.txt', async () => {
    const runsDir = await makeTempDir('sj-runs-');
    const { runId, runDir } = await createRunDir(runsDir);
    expect(runId).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
    expect(runDir).toBe(join(runsDir, runId));
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`${runId}\n`);
    const second = await createRunDir(runsDir);
    expect(second.runId).not.toBe(runId);
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`${second.runId}\n`);
  });

  // F16: a folder that holds no report (the model log of a plain `plan`) must not become what `report` and `review` take as the latest run
  it('with pointer: false it makes the folder and leaves latest.txt as it was', async () => {
    const runsDir = await makeTempDir('sj-runs-');
    const first = await createRunDir(runsDir);
    const quiet = await createRunDir(runsDir, undefined, { pointer: false });
    expect(quiet.runId).not.toBe(first.runId);
    expect((await stat(quiet.runDir)).isDirectory()).toBe(true);
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`${first.runId}\n`);
  });

  it('with pointer: false and no run before it writes no latest.txt at all', async () => {
    const runsDir = await makeTempDir('sj-runs-');
    const quiet = await createRunDir(runsDir, undefined, { pointer: false });
    expect(await readdir(runsDir)).toEqual([quiet.runId]);
  });

  it('with pointer: false a named run leaves both latest.txt files as they were', async () => {
    const runsDir = await makeTempDir('sj-runs-');
    const first = await createRunDir(runsDir, 'pr-42');
    await createRunDir(runsDir, 'pr-42', { pointer: false });
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`pr-42/${first.runId}\n`);
    expect(await readFile(join(runsDir, 'pr-42', 'latest.txt'), 'utf8')).toBe(`${first.runId}\n`);
  });
});

describe('createRunDir and symbolic links (a folder that may be a clone of somebody else\'s)', () => {
  it('a plain writeFile through a planted latest.txt link changes the marker file (control for the rows below)', async () => {
    const outside = await makeTempDir('sj-outside-');
    const marker = join(outside, 'marker.txt');
    await writeFile(marker, 'precious\n');
    const runsDir = await makeTempDir('sj-runs-');
    await symlink(marker, join(runsDir, 'latest.txt'));
    await writeFile(join(runsDir, 'latest.txt'), 'overwritten\n');
    expect(await readFile(marker, 'utf8')).toBe('overwritten\n');
  });

  it('replaces a planted <runsDir>/latest.txt link and leaves the file it pointed at unchanged', async () => {
    const outside = await makeTempDir('sj-outside-');
    const marker = join(outside, 'marker.txt');
    await writeFile(marker, 'precious\n');
    const runsDir = await makeTempDir('sj-runs-');
    await symlink(marker, join(runsDir, 'latest.txt'));
    const run = await createRunDir(runsDir);
    expect(await readFile(marker, 'utf8')).toBe('precious\n');
    expect((await lstat(join(runsDir, 'latest.txt'))).isSymbolicLink()).toBe(false);
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`${run.runId}\n`);
    expect((await readdir(runsDir)).sort()).toEqual([run.runId, 'latest.txt'].sort());
  });

  it('replaces a planted <runsDir>/<name>/latest.txt link and leaves the file it pointed at unchanged', async () => {
    const outside = await makeTempDir('sj-outside-');
    const marker = join(outside, 'marker.txt');
    await writeFile(marker, 'precious\n');
    const runsDir = await makeTempDir('sj-runs-');
    await mkdir(join(runsDir, 'pr-42'));
    await symlink(marker, join(runsDir, 'pr-42', 'latest.txt'));
    const run = await createRunDir(runsDir, 'pr-42');
    expect(await readFile(marker, 'utf8')).toBe('precious\n');
    expect(await readFile(join(runsDir, 'pr-42', 'latest.txt'), 'utf8')).toBe(`${run.runId}\n`);
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`pr-42/${run.runId}\n`);
  });

  it('leaves no temporary file behind in the runs folder', async () => {
    const runsDir = await makeTempDir('sj-runs-');
    const run = await createRunDir(runsDir, 'pr-42');
    expect((await readdir(runsDir)).sort()).toEqual(['latest.txt', 'pr-42']);
    expect((await readdir(join(runsDir, 'pr-42'))).sort()).toEqual([run.runId, 'latest.txt'].sort());
  });

  it('accepts real folders between the root and the runs folder (control)', async () => {
    const root = await makeTempDir('sj-root-');
    const runsDir = join(root, '.smokejumper', 'runs');
    const run = await createRunDir(runsDir, 'pr-42', { root });
    expect(await readFile(join(runsDir, 'latest.txt'), 'utf8')).toBe(`pr-42/${run.runId}\n`);
  });

  it.each([
    ['the runs folder itself', ['.smokejumper', 'runs'], 'runs'],
    ['a folder between the root and the runs folder', ['.smokejumper', 'runs'], '.smokejumper'],
  ] as const)('refuses, and writes nothing outside, when %s is a link', async (_label, parts, linked) => {
    const root = await makeTempDir('sj-root-');
    const outside = await makeTempDir('sj-outside-');
    const runsDir = join(root, ...parts);
    if (linked === '.smokejumper') await symlink(outside, join(root, '.smokejumper'));
    else {
      await mkdir(join(root, '.smokejumper'));
      await symlink(outside, runsDir);
    }
    const failure = await createRunDir(runsDir, undefined, { root }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(InfraError);
    expect((failure as Error).message).toContain(`${linked === 'runs' ? runsDir : join(root, '.smokejumper')} is a symbolic link`);
    expect((failure as Error).message).toContain('smokejumper does not write through a link');
    expect(await readdir(outside)).toEqual([]);
  });

  it('refuses a run group folder that is a link and writes nothing outside', async () => {
    const root = await makeTempDir('sj-root-');
    const outside = await makeTempDir('sj-outside-');
    const runsDir = join(root, '.smokejumper', 'runs');
    await mkdir(runsDir, { recursive: true });
    await symlink(outside, join(runsDir, 'pr-42'));
    const failure = await createRunDir(runsDir, 'pr-42', { root }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(InfraError);
    expect((failure as Error).message).toContain(`${join(runsDir, 'pr-42')} is a symbolic link`);
    expect(await readdir(outside)).toEqual([]);
  });
});

describe('page keys', () => {
  it('uses the route slug and width, with a query suffix when the URL has one', () => {
    expect(routeSlug('/')).toBe('index');
    expect(routeSlug('/products/[id]')).toBe('products-id');
    expect(pageKey('/', 'http://x/', 375)).toBe('index@375');
    expect(pageKey('/products/[id]', 'http://x/products/1', 1440)).toBe('products-id@1440');
    expect(pageKey('/x', 'http://x/x?a=1', 375)).not.toBe(pageKey('/x', 'http://x/x?a=2', 375));
    expect(pageKey('/x', 'http://x/x?a=1', 375)).toMatch(/^x-q[0-9a-f]{6}@375$/);
  });
});

describe('baseline files', () => {
  const finding = (fingerprint: string, route: string): Finding => ({
    id: fingerprint.slice(0, 12), fingerprint, source: 'overflow', severity: 'high', status: 'new', gating: true,
    route, url: 'u', viewports: [375], message: `m ${fingerprint}`, evidence: {},
  });

  it('returns null when missing, and writes sorted, de-duplicated, stable JSON', async () => {
    const dir = await makeTempDir('sj-base-');
    const file = join(dir, 'smokejumper', 'baseline.json');
    expect(await readBaseline(file)).toBeNull();
    const written = await writeBaseline(file, [finding('bbb', '/b'), finding('aaa', '/a'), finding('bbb', '/b')]);
    expect(written.entries.map((e) => e.fingerprint)).toEqual(['aaa', 'bbb']);
    const text = await readFile(file, 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    expect(await readBaseline(file)).toEqual(written);
  });

  describe('merging a run into an existing baseline', () => {
    const entry = (fingerprint: string, route: string) => ({ fingerprint, source: 'overflow' as const, route, message: `m ${fingerprint}` });
    const existing = { version: 1 as const, createdAt: '2026-12-01T00:00:00.000Z', entries: [entry('a1', '/a'), entry('a2', '/a'), entry('b1', '/b'), entry('c1', '/c')] };

    it('keeps the entries of routes the run did not visit and drops those of routes it did', () => {
      expect(carryOverEntries(existing, new Set(['/a', '/c']), false)).toEqual({ kept: [entry('b1', '/b')], pruned: 0 });
    });

    it('keeps nothing with prune, and counts the entries it dropped from routes the run did not visit', () => {
      expect(carryOverEntries(existing, new Set(['/a']), true)).toEqual({ kept: [], pruned: 2 });
    });

    it('keeps every entry when the run visited no route in it, and none are pruned when every route was visited', () => {
      expect(carryOverEntries(existing, new Set(['/x']), false).kept).toEqual(existing.entries);
      expect(carryOverEntries(existing, new Set(['/a', '/b', '/c']), true)).toEqual({ kept: [], pruned: 0 });
    });

    it('has nothing to carry over without a baseline file', () => {
      expect(carryOverEntries(null, new Set(['/a']), false)).toEqual({ kept: [], pruned: 0 });
      expect(carryOverEntries(null, new Set(['/a']), true)).toEqual({ kept: [], pruned: 0 });
    });

    it('writeBaseline writes the new findings together with the kept entries, sorted by fingerprint, the new finding winning a shared fingerprint', async () => {
      const dir = await makeTempDir('sj-base-');
      const file = join(dir, 'b.json');
      const written = await writeBaseline(file, [finding('b2', '/b'), finding('a0', '/a')], [entry('c1', '/c'), entry('b2', '/stale')]);
      expect(written.entries).toEqual([
        { fingerprint: 'a0', source: 'overflow', route: '/a', message: 'm a0' },
        { fingerprint: 'b2', source: 'overflow', route: '/b', message: 'm b2' },
        { fingerprint: 'c1', source: 'overflow', route: '/c', message: 'm c1' },
      ]);
      expect(await readBaseline(file)).toEqual(written);
    });
  });

  describe('entries of what the run did not look for (D621)', () => {
    type Source = Finding['source'];
    const entry = (source: Source, over: { colorSchemes?: Array<'dark'> } = {}) => ({ fingerprint: `f-${source}`, source, route: '/a', message: 'm', ...over });
    const inDark = { colorSchemes: ['dark' as const] };
    const passOf = (scheme: 'light' | 'dark') => ({
      route: '/a', url: 'http://localhost:3100/a', viewport: 375, kind: 'page' as const, status: 200, durationMs: 1, metrics: {},
      ...(scheme === 'dark' ? { colorScheme: scheme } : {}),
    });
    /** What a run that visited `/a` leaves of a baseline with this one entry. */
    const left = (e: ReturnType<typeof entry>, checks: string[], schemes: Array<'light' | 'dark'>, prune = false) => {
      const existing = { version: 1 as const, createdAt: '2026-12-01T00:00:00.000Z', entries: [e] };
      return carryOverEntries(existing, new Set(['/a']), prune, () => false, { run: { looked: { checks, rulesOff: [] } }, pages: schemes.map(passOf) });
    };

    it.each<[string, ReturnType<typeof entry>, string[], Array<'light' | 'dark'>]>([
      ['a finding of a check that is switched off', entry('console'), ['overflow'], ['light']],
      ['a dark-only finding in a run of light alone', entry('overflow', inDark), ['overflow'], ['light']],
      ['a finding of light in a run of dark alone', entry('overflow'), ['overflow'], ['dark']],
      ['a finding of a flow in a run of dark alone', entry('flow'), [], ['dark']],
    ])('keeps %s, with and without prune', (_name, e, checks, schemes) => {
      expect([left(e, checks, schemes), left(e, checks, schemes, true)]).toEqual([{ kept: [e], pruned: 0 }, { kept: [e], pruned: 0 }]);
    });

    it.each<[string, ReturnType<typeof entry>, string[], Array<'light' | 'dark'>]>([
      ['a finding of a check that ran', entry('console'), ['console'], ['light']],
      ['a dark-only finding in a run that checked dark', entry('overflow', inDark), ['overflow'], ['light', 'dark']],
      ['a finding of light in a run that checked light', entry('overflow'), ['overflow'], ['light', 'dark']],
      ['a finding of a flow, which is no check', entry('flow'), [], ['light']],
    ])('drops %s when it is gone', (_name, e, checks, schemes) => {
      expect(left(e, checks, schemes)).toEqual({ kept: [], pruned: 0 });
    });

    it('records that a finding is of dark alone, and nothing new for any other', async () => {
      const dir = await makeTempDir('sj-base-');
      const written = await writeBaseline(join(dir, 'b.json'), [{ ...finding('aaa', '/a'), ...inDark }, finding('bbb', '/a')]);
      expect(written.entries).toEqual([
        { fingerprint: 'aaa', source: 'overflow', route: '/a', message: 'm aaa', colorSchemes: ['dark'] },
        { fingerprint: 'bbb', source: 'overflow', route: '/a', message: 'm bbb' },
      ]);
    });
  });

  it('rejects a file that is not a baseline', async () => {
    const dir = await makeTempDir('sj-base-');
    const file = join(dir, 'b.json');
    await writeFile(file, '{"version":2}');
    await expect(readBaseline(file)).rejects.toThrow(/baseline/);
  });

  it('rejects a file with entries missing even when the version is 1, and one with the wrong version but entries', async () => {
    const dir = await makeTempDir('sj-base-');
    await writeFile(join(dir, 'a.json'), '{"version":1}');
    await expect(readBaseline(join(dir, 'a.json'))).rejects.toThrow(/baseline/);
    await writeFile(join(dir, 'b.json'), '{"version":2,"entries":[]}');
    await expect(readBaseline(join(dir, 'b.json'))).rejects.toThrow(/baseline/);
  });

  it('rethrows a read error other than a missing file', async () => {
    const dir = await makeTempDir('sj-base-');
    await expect(readBaseline(dir)).rejects.toThrow();
  });

  it('orders entries by fingerprint text, ascending', async () => {
    const dir = await makeTempDir('sj-base-');
    const f = (fp: string): Finding => ({ id: fp.slice(0, 12), fingerprint: fp, source: 'overflow', severity: 'high', status: 'new', gating: true, route: '/', url: 'u', viewports: [375], message: 'm', evidence: {} });
    const written = await writeBaseline(join(dir, 'b.json'), [f('b2'), f('a9'), f('c1'), f('a10')]);
    expect(written.entries.map((e) => e.fingerprint)).toEqual(['a10', 'a9', 'b2', 'c1']);
  });

  it('reports a file that is not a baseline, or not JSON, as a ConfigError naming the file (Lane G item 16)', async () => {
    const dir = await makeTempDir('sj-base-');
    await writeFile(join(dir, 'bad.json'), '{"version":3}');
    await writeFile(join(dir, 'junk.json'), 'not json');
    for (const f of ['bad.json', 'junk.json']) {
      await expect(readBaseline(join(dir, f))).rejects.toMatchObject({ name: 'ConfigError', message: expect.stringContaining(f) });
    }
  });
});
