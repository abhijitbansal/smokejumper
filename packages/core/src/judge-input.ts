import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { captureAriaSnapshot } from './aria';
import { SNAPSHOT_MAX_CHARS, SNAPSHOT_TIMEOUT_MS } from './page-pass';
import { redactText } from './redact';
import type { JudgeInput, Judgment } from './types';

/** The reason prefix the CLI judge writes when its model call failed (an `unsure` verdict); `agentJudgeReason` reads it back. */
export const JUDGE_CALL_FAILED = 'the judge call failed';
/** The reason the CLI judge writes for an invariant the model gave no verdict for. */
export const JUDGE_NO_VERDICT = 'the judge gave no verdict for this invariant';

/**
 * Why a judge's judgments are not model verdicts an agent can rely on, or null when the model judged. Budget first,
 * then a failed call, then a missing verdict.
 */
export function agentJudgeReason(judgments: Judgment[]): JudgeInput['reason'] | null {
  if (judgments.some((j) => j.verdict === 'skipped-budget')) return 'budget';
  if (judgments.some((j) => j.verdict === 'unsure' && j.reason.startsWith(JUDGE_CALL_FAILED))) return 'call failed';
  if (judgments.some((j) => j.verdict === 'unsure' && j.reason === JUDGE_NO_VERDICT)) return 'no verdict';
  return null;
}

/**
 * Saves what the judge would see on `page`: the screenshot (as `createJudge` takes it) and the redacted accessibility
 * snapshot (as the page pass saves it, D232), under the run directory. Returns the two paths relative to it.
 */
export async function saveJudgeInput(page: Page, specId: string, runDir: string): Promise<Pick<JudgeInput, 'screenshot' | 'snapshot'>> {
  const screenshot = `screenshots/${specId}-judge.png`;
  const snapshot = `snapshots/${specId}-judge.yml`;
  const png = await page.screenshot({ type: 'png' });
  // Redact the whole text, then cut: a cut first could split user info before its "@" (D232).
  const redacted = redactText(await captureAriaSnapshot(page, Infinity, SNAPSHOT_TIMEOUT_MS));
  const text = redacted.length > SNAPSHOT_MAX_CHARS ? `${redacted.slice(0, SNAPSHOT_MAX_CHARS)}\n[truncated]` : redacted;
  await Promise.all(['screenshots', 'snapshots'].map((d) => mkdir(join(runDir, d), { recursive: true })));
  await writeFile(join(runDir, screenshot), png);
  await writeFile(join(runDir, snapshot), text);
  return { screenshot, snapshot };
}
