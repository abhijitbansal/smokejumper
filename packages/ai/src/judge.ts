import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { captureAriaSnapshot, JUDGE_CALL_FAILED, JUDGE_NO_VERDICT, numberedInstructions, type Instruction, type Judge, type Judgment } from '@smokejumper/core';
import type { ModelClient } from './model-client';
import { buildJudgePrompt } from './prompts/judge';
import { JudgeOutputSchema, type JudgeOutput } from './schemas';

export interface JudgeOptions {
  client: ModelClient;
  model: string;
  /** the config's `review.instructions` (D595), judged with each spec that is judged, beside the spec's own `review` */
  instructions?: readonly string[];
}

/** Haiku 5.5 thinks by default and thinking counts toward max_tokens, so the cap leaves room for both (D231). */
const JUDGE_MAX_TOKENS = 4000;
const short = (e: string): string => e.split('\n')[0] as string;

type JudgmentBase = { specId: string; route: string };
type Verdicts = JudgeOutput['verdicts'];
/** One thing the model is asked about: an invariant of the spec, or an instruction of the user with its id. */
type Asked = Pick<Judgment, 'invariant' | 'instruction'>;

/** The same judgment for every one asked: the page was not sent, or the model gave nothing to match. */
function unsureAll(base: JudgmentBase, asked: Asked[], verdict: Judgment['verdict'], reason: string): Judgment[] {
  return asked.map((item) => ({ ...base, ...item, verdict, reason, evidence: {} }));
}

/** One judgment per thing asked, matched to the model's verdicts by index; the first verdict of an index wins. */
function judgmentsFromVerdicts(base: JudgmentBase, asked: Asked[], verdicts: Verdicts, screenshotRel: string): Judgment[] {
  const byIndex = new Map<number, Verdicts[number]>();
  for (const v of verdicts) if (v.index < asked.length && !byIndex.has(v.index)) byIndex.set(v.index, v);
  return asked.map((item, i): Judgment => {
    const v = byIndex.get(i);
    if (!v) return { ...base, ...item, verdict: 'unsure', reason: JUDGE_NO_VERDICT, evidence: { screenshot: screenshotRel } };
    return {
      ...base,
      ...item,
      verdict: v.verdict,
      reason: v.evidence ? `${v.reason} (evidence: ${v.evidence})` : v.reason,
      evidence: { screenshot: screenshotRel },
    };
  });
}

const asAsked = (instruction: Instruction): Asked => ({ invariant: instruction.text, instruction: instruction.id });

/**
 * One model call per spec state (D36). The page's accessibility snapshot, a screenshot and the spec's
 * purpose, invariants and notes go in, with the user's instructions where there are any; one verdict per
 * invariant and per instruction comes out, matched by index. A spec without invariants makes no call.
 * The result is advisory: nothing here can fail a run.
 */
export function createJudge(opts: JudgeOptions): Judge {
  return {
    async judge(page, { spec, runDir, baseURL }): Promise<Judgment[]> {
      const invariants = spec.frontmatter.invariants;
      if (invariants.length === 0) return [];
      const instructions = numberedInstructions(opts.instructions ?? [], [spec]);
      const asked: Asked[] = [...invariants.map((invariant) => ({ invariant })), ...instructions.map(asAsked)];
      const base = { specId: spec.id, route: spec.frontmatter.route };

      // a page on another origin is not the app: no snapshot, no screenshot, no call
      const landed = new URL(page.url()).origin;
      const appOrigin = new URL(baseURL).origin;
      if (landed !== appOrigin) return unsureAll(base, asked, 'unsure', `the page is on ${landed}, not ${appOrigin}; nothing was sent to the model`);

      const screenshotRel = `screenshots/${spec.id}-judge.png`;
      const png = await page.screenshot({ type: 'png' });
      await mkdir(join(runDir, 'screenshots'), { recursive: true });
      await writeFile(join(runDir, screenshotRel), png);

      const prompt = buildJudgePrompt({
        purpose: spec.frontmatter.purpose,
        invariants,
        instructions,
        notes: spec.body,
        ariaSnapshot: await captureAriaSnapshot(page),
        hasScreenshot: true,
      });
      const res = await opts.client.call('judge', {
        model: opts.model,
        system: prompt.system,
        user: [...prompt.user, { type: 'image', mediaType: 'image/png', base64: png.toString('base64'), ref: screenshotRel }],
        schema: JudgeOutputSchema,
        maxTokens: JUDGE_MAX_TOKENS,
      });
      if (!res.ok) {
        const verdict = res.reason === 'budget' ? ('skipped-budget' as const) : ('unsure' as const);
        const reason = res.reason === 'budget' ? 'the model budget was used up before this judgment' : `${JUDGE_CALL_FAILED} (${res.reason}${res.error ? `: ${short(res.error)}` : ''})`;
        return unsureAll(base, asked, verdict, reason);
      }
      return judgmentsFromVerdicts(base, asked, res.value.verdicts, screenshotRel);
    },
  };
}
