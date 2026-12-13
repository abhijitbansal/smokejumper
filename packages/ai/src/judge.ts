import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { captureAriaSnapshot, JUDGE_CALL_FAILED, JUDGE_NO_VERDICT, type Judge, type Judgment } from '@smokejumper/core';
import type { ModelClient } from './model-client';
import { buildJudgePrompt } from './prompts/judge';
import { JudgeOutputSchema } from './schemas';

export interface JudgeOptions {
  client: ModelClient;
  model: string;
}

/** Haiku 5.5 thinks by default and thinking counts toward max_tokens, so the cap leaves room for both (D231). */
const JUDGE_MAX_TOKENS = 4000;
const short = (e: string): string => e.split('\n')[0] as string;

/**
 * One model call per spec state (D36). The page's accessibility snapshot, a screenshot and the spec's
 * purpose, invariants and notes go in; one verdict per invariant comes out, matched by index. The
 * result is advisory: nothing here can fail a run.
 */
export function createJudge(opts: JudgeOptions): Judge {
  return {
    async judge(page, { spec, runDir, baseURL }): Promise<Judgment[]> {
      const invariants = spec.frontmatter.invariants;
      if (invariants.length === 0) return [];
      const base = { specId: spec.id, route: spec.frontmatter.route };

      // a page on another origin is not the app: no snapshot, no screenshot, no call
      const landed = new URL(page.url()).origin;
      const appOrigin = new URL(baseURL).origin;
      if (landed !== appOrigin) {
        const reason = `the page is on ${landed}, not ${appOrigin}; nothing was sent to the model`;
        return invariants.map((invariant) => ({ ...base, invariant, verdict: 'unsure' as const, reason, evidence: {} }));
      }

      const screenshotRel = `screenshots/${spec.id}-judge.png`;
      const png = await page.screenshot({ type: 'png' });
      await mkdir(join(runDir, 'screenshots'), { recursive: true });
      await writeFile(join(runDir, screenshotRel), png);

      const prompt = buildJudgePrompt({
        purpose: spec.frontmatter.purpose,
        invariants,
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
        return invariants.map((invariant) => ({ ...base, invariant, verdict, reason, evidence: {} }));
      }
      const byIndex = new Map<number, (typeof res.value.verdicts)[number]>();
      for (const v of res.value.verdicts) if (v.index < invariants.length && !byIndex.has(v.index)) byIndex.set(v.index, v);
      return invariants.map((invariant, i): Judgment => {
        const v = byIndex.get(i);
        if (!v) return { ...base, invariant, verdict: 'unsure', reason: JUDGE_NO_VERDICT, evidence: { screenshot: screenshotRel } };
        return {
          ...base,
          invariant,
          verdict: v.verdict,
          reason: v.evidence ? `${v.reason} (evidence: ${v.evidence})` : v.reason,
          evidence: { screenshot: screenshotRel },
        };
      });
    },
  };
}
