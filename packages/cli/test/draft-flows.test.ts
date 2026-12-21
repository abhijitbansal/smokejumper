import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { draftFromPlannerOutput } from '@smokejumper/ai';
import type { Flow } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { proposeDraftFlows, runDraftText } from '../src/commands/drafts';
import { shellQuote } from '../src/commands/review-pack';

const DAY = '2026-12-20';
const FLOW: Flow = { id: 'open-home', steps: ['Click Home'], expect: 'shows "home"' };
const RUN_REF = 'pr-7/20261220-101500-a1b2';

const textOf = (route: string): string => runDraftText('https://shop.test', route, draftFromPlannerOutput({ route, url: `https://shop.test${route}` }, { purpose: 'A page.', flows: [], invariants: [] }, 'note'), DAY);

async function setup(): Promise<{ runDir: string; specsDir: string }> {
  const base = await makeTempDir('sj-draft-flows-');
  return { runDir: base, specsDir: join(base, 'specs') };
}

/**
 * The flows of the drafts of `run --changed` are a proposal in the run folder (D372). A fault in keeping them is a warning of the report,
 * never a throw that loses the whole report (N2), and a warning never holds the absolute path of the run folder (N1).
 */
describe('proposeDraftFlows', () => {
  it('writes one proposal per draft with flows and names the run by its reference, never by the path of the run folder', async () => {
    const { runDir, specsDir } = await setup();
    const warnings = await proposeDraftFlows({
      runDir,
      runRef: RUN_REF,
      specsDir,
      day: DAY,
      model: 'claude-haiku-4-5',
      drafted: [{ name: 'brand-new.md', text: textOf('/brand-new'), flows: [FLOW] }],
    });
    const stored = JSON.parse(await readFile(join(runDir, 'spec-proposals.json'), 'utf8')) as { proposals: Array<{ specId: string }> };
    expect(stored.proposals.map((p) => p.specId)).toEqual(['brand-new']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('drafts/brand-new.md: the flows the model drafted are a proposal and not in the draft');
    expect(warnings[0]).toContain(`smokejumper spec proposals ${shellQuote(RUN_REF)}`);
    expect(warnings.join('\n')).not.toContain(runDir);
  });

  it('a draft that has no flow makes no proposal and no warning (control)', async () => {
    const { runDir, specsDir } = await setup();
    const warnings = await proposeDraftFlows({ runDir, runRef: RUN_REF, specsDir, day: DAY, model: 'm', drafted: [{ name: 'a.md', text: textOf('/a'), flows: [] }] });
    expect(warnings).toEqual([]);
  });

  it('a draft that does not parse is a warning that names it, and the other drafts keep their proposals (N2)', async () => {
    const { runDir, specsDir } = await setup();
    const warnings = await proposeDraftFlows({
      runDir,
      runRef: RUN_REF,
      specsDir,
      day: DAY,
      model: 'm',
      drafted: [
        { name: 'broken.md', text: '---\nroute: [unclosed\n---\n', flows: [FLOW] },
        { name: 'good.md', text: textOf('/good'), flows: [FLOW] },
      ],
    });
    const stored = JSON.parse(await readFile(join(runDir, 'spec-proposals.json'), 'utf8')) as { proposals: Array<{ specId: string }> };
    expect(stored.proposals.map((p) => p.specId)).toEqual(['good']);
    expect(warnings.some((w) => w.startsWith('drafts/broken.md: the flows the model drafted could not be kept'))).toBe(true);
    expect(warnings.some((w) => w.startsWith('drafts/good.md: the flows the model drafted are a proposal'))).toBe(true);
    expect(warnings.join('\n')).not.toContain(runDir);
  });

  it('a run folder that cannot be written is a warning with the error code, not a throw and not a path (N2)', async () => {
    const { runDir, specsDir } = await setup();
    const gone = join(runDir, 'no-such-run');
    const warnings = await proposeDraftFlows({ runDir: gone, runRef: RUN_REF, specsDir, day: DAY, model: 'm', drafted: [{ name: 'a.md', text: textOf('/a'), flows: [FLOW] }] });
    expect(warnings).toEqual(['the flows the model drafted for the new routes could not be kept: the run folder could not be written (ENOENT)']);
  });
});
