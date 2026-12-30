import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';
import { configYaml } from './helpers';
import { withoutMissing } from './attached-line';

// The spec files are written before the page is rendered and the run's files are written (D332), so the page shows what the
// refresh changed. A render that throws then leaves refreshed specs and no stored review: the command says so, and the same
// ingest run again stores the review. The failure is made on purpose: a render that throws is not reachable from a fixture.

const hook = vi.hoisted(() => ({ renderFails: false, writeRefused: false }));

// a write that is refused (not thrown): writeRunFiles answers { ok: false } the way it does for a link or a folder in the run
vi.mock('../src/commands/run-files', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/commands/run-files')>();
  return {
    ...real,
    writeRunFiles: (...args: Parameters<typeof real.writeRunFiles>) =>
      hook.writeRefused ? Promise.resolve({ ok: false as const, message: 'the run folder refused the write' }) : real.writeRunFiles(...args),
  };
});

vi.mock('@smokejumper/report', async (importOriginal) => {
  const real = await importOriginal<typeof import('@smokejumper/report')>();
  return {
    ...real,
    renderHtml: (...args: Parameters<typeof real.renderHtml>) => {
      if (hook.renderFails) throw new Error('the page could not be rendered');
      return real.renderHtml(...args);
    },
  };
});

const RUN_ID = '20261206-090000-abcd';
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const SPEC = `home:
  route: /home
  purpose: Old home # from: ai (claude-code, 2026-01-01)
  status: draft
`;

async function project(): Promise<{ cwd: string; dir: string; specFile: string; answer: string }> {
  const cwd = await makeTempDir('sj-review-failure-');
  const dir = join(cwd, '.smokejumper', 'runs', RUN_ID);
  const base = richReport();
  const page = { route: '/home', url: 'http://localhost:3100/home', viewport: 375, kind: 'page' as const, status: 200, durationMs: 1, metrics: {}, screenshot: 'screenshots/home@375.png', snapshot: 'snapshots/home@375.yml' };
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify({ ...base, run: { ...base.run, id: RUN_ID }, pages: [page], findings: [] }));
  await writeFile(join(dir, page.screenshot), TINY_PNG);
  await writeFile(join(dir, page.snapshot), '- heading "Home"\n');
  await writeFile(join(cwd, '.smokejumper', 'runs', 'latest.txt'), `${RUN_ID}\n`);
  await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' }));
  await mkdir(join(cwd, 'smokejumper', 'specs'), { recursive: true });
  const specFile = join(cwd, 'smokejumper', 'specs', 'specs.yaml');
  await writeFile(specFile, SPEC);
  expect(await runCli(['review', dir], fakeIo(cwd).io)).toBe(0);
  const answer = join(dir, 'review', 'answer.json');
  await writeFile(answer, JSON.stringify({ reviewer: { model: 'm', harness: 'h' }, findings: [], specUpdates: [{ specId: 'home', purpose: 'New home' }] }));
  return { cwd, dir, specFile, answer };
}

describe('review --ingest when the page cannot be rendered after the spec refresh', () => {
  it('says that the specs changed and the review was not stored, and the same ingest run again stores the review', async () => {
    const { cwd, dir, specFile, answer } = await project();

    hook.renderFails = true;
    const failed = fakeIo(cwd);
    const code = await runCli(['review', dir, '--ingest', answer], failed.io);
    hook.renderFails = false;

    expect(code).toBe(2);
    expect(await readFile(specFile, 'utf8')).toContain('purpose: New home');
    expect(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'))).not.toHaveProperty('review');
    expect(failed.stderr()).toContain('1 spec file changed in your repository: smokejumper/specs/specs.yaml\n');
    expect(failed.stderr()).toContain(
      'error: the review was not stored, but 1 spec file already changed in your repository: smokejumper/specs/specs.yaml; run the same command again to store it (its specs then say "already up to date")\n',
    );
    expect(failed.stderr()).toContain('error: unexpected failure: the page could not be rendered\n');

    const again = fakeIo(cwd);
    expect(await runCli(['review', dir, '--ingest', answer], again.io)).toBe(0);
    expect(withoutMissing(again.stderr())).toBe('spec home: already up to date\nattached 0 findings\n');
    expect(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'))).toHaveProperty('review');
  });

  it('says the same when the write of the run files is refused after the spec refresh', async () => {
    const { cwd, dir, specFile, answer } = await project();

    hook.writeRefused = true;
    const refused = fakeIo(cwd);
    const code = await runCli(['review', dir, '--ingest', answer], refused.io);
    hook.writeRefused = false;

    expect(code).toBe(2);
    expect(await readFile(specFile, 'utf8')).toContain('purpose: New home');
    expect(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'))).not.toHaveProperty('review');
    expect(refused.stderr()).toContain(
      'error: the review was not stored, but 1 spec file already changed in your repository: smokejumper/specs/specs.yaml; run the same command again to store it (its specs then say "already up to date")\n',
    );
    expect(refused.stderr()).toContain('error: the run folder refused the write\n');

    const again = fakeIo(cwd);
    expect(await runCli(['review', dir, '--ingest', answer], again.io)).toBe(0);
    expect(JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'))).toHaveProperty('review');
  });

  it('adds no such line when no spec file changed', async () => {
    const { cwd, dir, answer } = await project();
    await writeFile(answer, JSON.stringify({ reviewer: {}, findings: [] }));

    hook.renderFails = true;
    const failed = fakeIo(cwd);
    const code = await runCli(['review', dir, '--ingest', answer], failed.io);
    hook.renderFails = false;

    expect(code).toBe(2);
    expect(failed.stderr()).toBe('error: unexpected failure: the page could not be rendered\n');
  });
});
