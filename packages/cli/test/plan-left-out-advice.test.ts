import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { draftFromPlannerOutput, MODEL_NOTE } from '@smokejumper/ai';
import { makeTempDir } from '../../../test/helpers/tmp';
import { FLOWS_NOT_KEPT, writeAndReport } from '../src/commands/plan';
import { proposeFlows } from '../src/commands/plan-ingest-flows';
import { planSetup } from '../src/commands/plan-pages';
import { MAX_SPEC_UPDATES } from '../src/commands/spec-refresh-answer';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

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

  // `plan` itself: the drafts of 202 crawled pages, each with a flow from the model, go through the step that writes them
  it('is what plan says when more than 200 of its drafts have a flow, and 200 proposals are kept', async () => {
    const cwd = await makeTempDir('sj-left-out-plan-');
    await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://shop.test' }));
    const llmLogDir = join(cwd, 'run');
    await mkdir(llmLogDir);
    const f = fakeIo(cwd);
    const setup = await planSetup(f.io, { all: true }, false);
    if ('error' in setup) throw new Error(setup.error);
    // the home page and 201 more, so the 2 whose ids sort last do not fit in the 200 places
    const routes = ['/', ...Array.from({ length: 201 }, (_, i) => `/p${String(i).padStart(3, '0')}`)];
    const drafts = routes.map((route) => ({
      route,
      draft: draftFromPlannerOutput({ route, url: `http://shop.test${route}` }, { purpose: 'A page.', flows: [FLOW], invariants: [] }, MODEL_NOTE),
      queryLeftOut: [],
    }));

    const code = await writeAndReport(f.io, setup, { all: true }, drafts, 0, null, llmLogDir);

    expect(code).toBe(0);
    expect(f.stderr()).toContain(`the flows of 2 drafts were left out (spec p199, p200): they are ${ADVICE}`);
    const stored = JSON.parse(await readFile(join(llmLogDir, 'spec-proposals.json'), 'utf8')) as { proposals: unknown[] };
    expect(stored.proposals).toHaveLength(200);
  });

  it('prints no such line when every draft fits (control)', async () => {
    const r = await runWithDrafts(3);
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain('left out');
    expect(r.stored).toEqual(['s000', 's001', 's002']);
  });
});
