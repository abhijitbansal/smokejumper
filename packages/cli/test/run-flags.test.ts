import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { prepareRun, type RunOptions } from '../src/commands/run';
import { planPerf } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { commitAll, git, scrubGitEnv, writeFiles } from './git-repo';
import { tempProject } from './helpers';

scrubGitEnv();

const project = () =>
  tempProject({
    'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:3000', framework: 'generic' };\n",
    'smokejumper/specs/page.md': '---\nroute: /page\npurpose: test\nstatus: approved\n---\n',
  });

const projectWithPerf = (perf: object) =>
  tempProject({
    'smokejumper.config.mjs': `export default ${JSON.stringify({ baseURL: 'http://localhost:3000', framework: 'generic', perf })};\n`,
    'smokejumper/specs/page.md': '---\nroute: /page\npurpose: test\nstatus: approved\n---\n',
  });

describe('perf.longRequests reaches the run plan', () => {
  it('a run keeps the list in the plan, apart from the thresholds', async () => {
    const f = fakeIo(await projectWithPerf({ longRequests: ['/api/poll/**'], slowFailMs: 20000 }));
    const args = await prepareRun({}, f.io);
    if (typeof args === 'number') throw new Error(`prepareRun exited ${args}: ${f.stderr()}`);
    const plan = planPerf(args.config.perf);
    expect(plan).toMatchObject({ longRequests: ['/api/poll/**'] });
    expect(plan.thresholds).not.toHaveProperty('longRequests');
    expect(plan.thresholds).not.toHaveProperty('gateBudgets');
    expect(plan.thresholds).toMatchObject({ slowWarnMs: 5000, slowFailMs: 20000 });
  });

  it('a run with no perf.longRequests hands an empty list', async () => {
    const f = fakeIo(await projectWithPerf({}));
    const args = await prepareRun({}, f.io);
    if (typeof args === 'number') throw new Error(`prepareRun exited ${args}: ${f.stderr()}`);
    expect(planPerf(args.config.perf).longRequests).toEqual([]);
  });
});

describe('run --allow-empty only means something together with --spec', () => {
  it('--changed --allow-empty without --spec exits 2 before the diff is read', async () => {
    const f = fakeIo(await project());
    expect(await prepareRun({ changed: true, base: 'main', allowEmpty: true }, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: --allow-empty only applies together with --spec, --tag or an exclude\n');
  });

  it('without --changed it still exits 2 with the older message', async () => {
    const f = fakeIo(await project());
    expect(await prepareRun({ allowEmpty: true }, f.io)).toBe(2);
    expect(f.stderr()).toBe('error: --allow-empty only applies together with --changed\n');
  });

  it('with --spec the new check does not fire: a --spec that matches nothing still exits 2 for its own reason (control)', async () => {
    const f = fakeIo(await project());
    expect(await prepareRun({ changed: true, base: 'main', allowEmpty: true, spec: 'nomatch' }, f.io)).toBe(2);
    expect(f.stderr()).toContain('error: --spec "nomatch" matches no spec. Spec ids: page');
    expect(f.stderr()).not.toContain('--allow-empty only applies');
  });
});

// `--tag` (D334): specs a{checkout,payments} b{checkout} c{} d{admin}, each with its own `sources` file, committed on main.
// For a --changed row a second commit, on a branch, changes the sources files of the specs the row says the diff affects.
const TAGS: Record<string, string> = { a: '[checkout, payments]', b: '[checkout]', c: '[]', d: '[admin]' };

async function tagProject(affected: string[] | null): Promise<string> {
  const cwd = await makeTempDir('sj-run-tag-');
  const files: Record<string, string> = { 'smokejumper.config.mjs': "export default { baseURL: 'http://localhost:3000', framework: 'generic' };\n" };
  for (const [id, tags] of Object.entries(TAGS)) {
    files[`smokejumper/specs/${id}.md`] = `---\nroute: /${id}\npurpose: Show ${id}.\nstatus: approved\ntags: ${tags}\nsources:\n  - src/${id}.txt\n---\n`;
    files[`src/${id}.txt`] = `${id} v1\n`;
  }
  writeFiles(cwd, files);
  git(cwd, 'init', '-q', '-b', 'main');
  commitAll(cwd, 'base');
  if (affected !== null) {
    git(cwd, 'checkout', '-q', '-b', 'feature');
    writeFiles(cwd, Object.fromEntries(affected.map((id) => [`src/${id}.txt`, `${id} v2\n`])));
    commitAll(cwd, 'change');
  }
  return cwd;
}

describe('run --tag selects specs', () => {
  const CHANGED = { changed: true, base: 'main' } as const;
  const rows: Array<[name: string, options: RunOptions, affected: string[] | null, selected: string[] | number, stderr?: string]> = [
    ['--tag checkout', { tag: ['checkout'] }, null, ['a', 'b']],
    ['--tag checkout --tag admin (a union)', { tag: ['checkout', 'admin'] }, null, ['a', 'b', 'd']],
    ['--tag checkout --spec a (an intersection)', { tag: ['checkout'], spec: 'a' }, null, ['a']],
    ['--tag checkout --spec b (the spec is narrower than the tag)', { tag: ['checkout'], spec: 'b' }, null, ['b']],
    ['--tag checkout --spec "*" (the tag is narrower than the spec)', { tag: ['checkout'], spec: '*' }, null, ['a', 'b']],
    ['--tag admin --spec a (each matches a spec, together none)', { tag: ['admin'], spec: 'a' }, null, 2, 'error: --spec "a" and --tag "admin" select no spec together\n'],
    ['--tag nope (no spec carries it)', { tag: ['nope'] }, null, 2, 'error: --tag "nope" matches no spec. Tags in use: admin, checkout, payments\n'],
    ['--tag Checkout (not a tag)', { tag: ['Checkout'] }, null, 2, 'error: --tag "Checkout": a tag is lowercase letters, digits and "-", at most 32 characters\n'],
    ['--tag checkout --changed (cut to the affected specs)', { tag: ['checkout'], ...CHANGED }, ['b', 'c'], ['b']],
    ['--tag admin --changed (affected specs, none selected)', { tag: ['admin'], ...CHANGED }, ['b'], 2, 'impact: 1 spec affected, none selected by --tag admin\n'],
    ['--tag admin --changed --allow-empty', { tag: ['admin'], ...CHANGED, allowEmpty: true }, ['b'], 0, 'impact: 1 spec affected, none selected by --tag admin\n'],
    ['--allow-empty --changed (still needs --spec or --tag)', { allowEmpty: true, ...CHANGED }, ['b'], 2, 'error: --allow-empty only applies together with --spec, --tag or an exclude\n'],
  ];

  it.each(rows)('run %s', async (_name, options, affected, selected, stderr) => {
    const f = fakeIo(await tagProject(affected));
    const args = await prepareRun(options, f.io);

    if (typeof selected === 'number') {
      expect(args).toBe(selected);
      expect(f.stderr()).toContain(stderr ?? '');
      return;
    }
    if (typeof args === 'number') throw new Error(`prepareRun exited ${args}: ${f.stderr()}`);
    expect(args.targets.map((t) => t.spec.id)).toEqual(selected);
  });

  it('a --tag with --changed and --spec that excludes every affected spec names both flags in the refusal', async () => {
    const f = fakeIo(await tagProject(['b']));

    expect(await prepareRun({ tag: ['checkout'], spec: 'a', ...CHANGED }, f.io)).toBe(2);
    expect(f.stderr()).toContain('impact: 1 spec affected, none selected by --spec a --tag checkout\n');
    expect(f.stderr()).toContain('error: nothing to run. Pass --allow-empty to exit 0 when the diff affects specs that --spec and --tag leave out, or change --spec or --tag\n');
  });
});
