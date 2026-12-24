import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { captureAriaSnapshot } from './aria';
import { maskPath } from './destructive-paths';
import { savedPageText } from './page-text';
import { SNAPSHOT_MAX_CHARS, SNAPSHOT_TIMEOUT_MS } from './page-pass';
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
export async function saveJudgeInput(page: Page, specId: string, runDir: string, scrub?: (text: string) => string): Promise<Pick<JudgeInput, 'screenshot' | 'snapshot'>> {
  const screenshot = `screenshots/${specId}-judge.png`;
  const snapshot = `snapshots/${specId}-judge.yml`;
  const png = await page.screenshot({ type: 'png' });
  const text = savedPageText(await captureAriaSnapshot(page, Infinity, SNAPSHOT_TIMEOUT_MS), SNAPSHOT_MAX_CHARS, scrub);
  await Promise.all(['screenshots', 'snapshots'].map((d) => mkdir(join(runDir, d), { recursive: true })));
  await writeFile(join(runDir, screenshot), png);
  await writeFile(join(runDir, snapshot), text);
  return { screenshot, snapshot };
}

/** The flow pass's picture of the judged page at the narrowest width of the run (D444), relative to the run directory. */
export const judgeNarrowPath = (specId: string): string => `screenshots/${specId}-judge-narrow.png`;

/**
 * Saves the first screen of `page`, already at its narrow width, at `judgeNarrowPath` and returns that path. The origin is
 * read after the picture: a timer may have moved the page on while it was taken, and then nothing is written and the answer
 * is null.
 */
export async function saveJudgeNarrow(page: Page, specId: string, runDir: string, origin: string): Promise<string | null> {
  const screenshot = judgeNarrowPath(specId);
  const png = await page.screenshot({ type: 'png', timeout: 10_000 });
  if (new URL(page.url()).origin !== origin) return null;
  await mkdir(join(runDir, 'screenshots'), { recursive: true });
  await writeFile(join(runDir, screenshot), png);
  return screenshot;
}

/** The first line of the error of a narrow picture, with the path of each address in it masked: a report may be shared. */
export const narrowFailure = (error: unknown): string =>
  ((error as Error).message.split('\n')[0] as string).replace(/(https?:\/\/[^/\s"'`)]+)(\/[^\s"'`)?#]*)/g, (_all, origin: string, path: string) => origin + maskPath(path));
