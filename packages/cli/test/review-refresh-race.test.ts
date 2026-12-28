import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';
import { configYaml } from './helpers';

// A field becomes the user's between the moment the ingest planned an update and the moment it writes it (D332): the write
// refuses it with `marked-yours`, and the update is then a proposal against the file as it is, not a lost update. The race is
// made on purpose: the only way to put a hand edit between two steps of one command is to do it from the step before.

const hook = vi.hoisted(() => ({ afterPlan: undefined as undefined | (() => Promise<void>) }));

vi.mock('../src/commands/spec-refresh-write', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/commands/spec-refresh-write')>();
  return {
    ...real,
    readSpecMarks: async (...args: Parameters<typeof real.readSpecMarks>) => {
      const marks = await real.readSpecMarks(...args);
      const run = hook.afterPlan;
      hook.afterPlan = undefined; // only the read of the plan is followed by the hand edit; the read after a refusal sees the file as it is
      await run?.();
      return marks;
    },
  };
});

const RUN_ID = '20261206-090000-abcd';
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const SPEC = `home:
  route: /home
  purpose: Old home # from: ai (claude-code, 2026-01-01)
  summary: Old summary # from: ai (claude-code, 2026-01-01)
  status: draft
`;

describe('review --ingest when a field becomes the user\'s after the plan', () => {
  it('proposes the whole update, and writes none of it', async () => {
    const cwd = await makeTempDir('sj-review-race-');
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
    const packRun = fakeIo(cwd);
    expect(await runCli(['review', dir], packRun.io)).toBe(0);

    const edited = SPEC.replace('Old home # from: ai (claude-code, 2026-01-01)', 'Old home # from: you');
    hook.afterPlan = () => writeFile(specFile, edited);
    const answer = join(dir, 'review', 'answer.json');
    await writeFile(answer, JSON.stringify({ reviewer: { model: 'm', harness: 'h' }, findings: [], specUpdates: [{ specId: 'home', purpose: 'New home', summary: 'New summary' }] }));
    const io = fakeIo(cwd);
    const code = await runCli(['review', dir, '--ingest', answer], io.io);

    expect(code).toBe(0);
    expect(io.stderr()).toMatch(/^spec home: proposal \(purpose, summary\): purpose is marked as yours \(# from: you, or no mark\); show it with: npx smokejumper spec proposals /);
    // the file keeps the bytes the user left, so the summary that the tool could have written is proposed with the purpose
    expect(await readFile(specFile, 'utf8')).toBe(edited);
    const proposals = JSON.parse(await readFile(join(dir, 'spec-proposals.json'), 'utf8')) as { proposals: Array<{ specId: string; why: string; yours: string[]; changes: Array<{ field: string }> }> };
    expect(proposals.proposals.map((p) => [p.specId, p.why, p.yours, p.changes.map((c) => c.field)])).toEqual([['home', 'yours', ['purpose'], ['purpose', 'summary']]]);
  });
});
