import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { FLOWS_NOT_KEPT } from '../src/commands/plan';
import { proposeFlows } from '../src/commands/plan-ingest-flows';
import { MAX_SPEC_UPDATES } from '../src/commands/spec-refresh-answer';
import { fakeIo } from './fake-io';

// R13: what `plan` tells the user about the flows of drafts that do not fit in spec-proposals.json. A plain `plan` has no answer file
// to point at (`plan --ingest` does), so its advice is how to get a draft's flows again. The words below are typed here, not taken from
// the source, so that a change of the advice shows in this test.

const ADVICE = 'not kept (plan skips a route that a draft covers: delete that draft and plan its route again, or run plan --refresh <route> for it)';
const FLOW = { id: 'buy', steps: ['Click "Buy"'], expect: 'shows "Thanks"' };

async function runWithDrafts(count: number) {
  const root = await makeTempDir('sj-left-out-');
  const specsDir = join(root, 'specs');
  const runDir = join(root, 'run');
  await mkdir(specsDir, { recursive: true });
  await mkdir(runDir, { recursive: true });
  const names = Array.from({ length: count }, (_, i) => `s${String(i).padStart(3, '0')}`);
  for (const name of names) await writeFile(join(specsDir, `${name}.md`), `---\nroute: /${name}\npurpose: A draft.\nstatus: draft\n---\n`);
  const f = fakeIo(root);
  const code = await proposeFlows({
    specsDir,
    root,
    todo: names.map(() => ({ flows: [FLOW] })),
    written: names.map((id) => ({ file: `specs/${id}.md`, route: `/${id}`, id, format: 'md' as const })),
    stamp: { at: '2026-12-21', model: 'claude-sonnet-5-5' },
    target: { ok: true, runDir, earlier: null },
    left: FLOWS_NOT_KEPT,
    io: f.io,
  });
  const stored = JSON.parse(await readFile(join(runDir, 'spec-proposals.json'), 'utf8')) as { proposals: Array<{ specId: string }> };
  return { code, stderr: f.stderr(), stored: stored.proposals.map((p) => p.specId) };
}

describe('the advice of plan for the flows that do not fit in spec-proposals.json (R13)', () => {
  it('says the left-out flows are not kept, and how to get them back', async () => {
    const r = await runWithDrafts(MAX_SPEC_UPDATES + 2);
    expect(r.code).toBe(0);
    expect(r.stderr.split('\n').filter((line) => line.startsWith('warning:'))).toEqual([
      `warning: spec-proposals.json holds at most 200 proposals; the flows of 2 drafts were left out (spec s200, s201): they are ${ADVICE}`,
    ]);
    expect(r.stored).toHaveLength(MAX_SPEC_UPDATES);
    expect(r.stored).not.toContain('s200');
  });

  it('is the text plan passes (the constant of plan.ts)', () => {
    expect(FLOWS_NOT_KEPT).toBe(ADVICE);
  });

  it('prints no such line when every draft fits (control)', async () => {
    const r = await runWithDrafts(3);
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain('left out');
    expect(r.stored).toEqual(['s000', 's001', 's002']);
  });
});
