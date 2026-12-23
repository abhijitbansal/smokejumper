import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { agentJudgeReason, JUDGE_CALL_FAILED, JUDGE_NO_VERDICT, type Judgment } from '../src/index';
import { narrowFailure, saveJudgeNarrow } from '../src/judge-input';

/** A page at `http://app.test/shop` that is at `after` once it was pictured: the seam is the screenshot. */
const pageThatEndsAt = (after: string): Page => {
  let at = 'http://app.test/shop';
  return { url: () => at, screenshot: async () => ((at = after), Buffer.from('png')) } as unknown as Page;
};

describe('saveJudgeNarrow, the narrow picture of the judge input', () => {
  it('writes the picture of a page that stayed on the origin (positive control)', async () => {
    const runDir = await makeTempDir('sj-narrow-');
    expect(await saveJudgeNarrow(pageThatEndsAt('http://app.test/shop'), 'shop', runDir, 'http://app.test')).toBe('screenshots/shop-judge-narrow.png');
    expect(await readFile(join(runDir, 'screenshots/shop-judge-narrow.png'), 'utf8')).toBe('png');
  });

  it('writes nothing when the page moved to another origin while it was pictured', async () => {
    const runDir = await makeTempDir('sj-narrow-');
    expect(await saveJudgeNarrow(pageThatEndsAt('http://elsewhere.test/shop'), 'shop', runDir, 'http://app.test')).toBeNull();
    expect(existsSync(join(runDir, 'screenshots/shop-judge-narrow.png'))).toBe(false);
  });
});

describe('narrowFailure, the warning of a narrow picture that failed', () => {
  const token = 'a1b2c3d4'.repeat(4);

  it('keeps the first line and masks a token in the path of an address in it', () => {
    const error = new Error(`page.screenshot: Timeout at http://app.test/reset/${token} while waiting\nCall log:\n  - more`);
    expect(narrowFailure(error)).toBe('page.screenshot: Timeout at http://app.test/reset/REDACTED while waiting');
  });

  it('keeps an error with no address as it is', () => {
    expect(narrowFailure(new Error('page.setViewportSize: Target closed'))).toBe('page.setViewportSize: Target closed');
  });
});

const j = (verdict: Judgment['verdict'], reason: string): Judgment => ({ specId: 's', route: '/s', invariant: 'i', verdict, reason, evidence: {} });

describe('agentJudgeReason: why a judge left an invariant for the agent', () => {
  it.each([
    { name: 'no judgments at all', judgments: [], expected: null },
    { name: 'a model pass', judgments: [j('pass', 'ok')], expected: null },
    { name: 'a model fail', judgments: [j('fail', 'no')], expected: null },
    { name: 'an unsure the model gave itself', judgments: [j('unsure', 'cannot tell from the page')], expected: null },
    { name: 'an unsure for a page on another origin (nothing was sent, and the agent is not asked either)', judgments: [j('unsure', 'the page is on http://x, not http://y; nothing was sent to the model')], expected: null },
    { name: 'a skipped-budget', judgments: [j('skipped-budget', 'the model budget was used up before this judgment')], expected: 'budget' },
    { name: 'a failed call', judgments: [j('unsure', `${JUDGE_CALL_FAILED} (http: 500)`)], expected: 'call failed' },
    { name: 'the bare failed-call text', judgments: [j('unsure', JUDGE_CALL_FAILED)], expected: 'call failed' },
    { name: 'no verdict for an invariant', judgments: [j('unsure', JUDGE_NO_VERDICT)], expected: 'no verdict' },
    { name: 'a no-verdict reason with extra text is a model unsure, not the missing verdict', judgments: [j('unsure', `${JUDGE_NO_VERDICT}, maybe`)], expected: null },
    { name: 'a failed-call text on a verdict that is not unsure', judgments: [j('pass', JUDGE_CALL_FAILED)], expected: null },
    { name: 'a pass next to a missing verdict', judgments: [j('pass', 'ok'), j('unsure', JUDGE_NO_VERDICT)], expected: 'no verdict' },
    { name: 'budget outranks a failed call', judgments: [j('unsure', JUDGE_CALL_FAILED), j('skipped-budget', 'b')], expected: 'budget' },
    { name: 'a failed call outranks a missing verdict', judgments: [j('unsure', JUDGE_NO_VERDICT), j('unsure', JUDGE_CALL_FAILED)], expected: 'call failed' },
  ])('$name gives $expected', ({ judgments, expected }) => {
    expect(agentJudgeReason(judgments)).toBe(expected);
  });

  it('uses the texts the CLI judge writes', () => {
    expect(JUDGE_CALL_FAILED).toBe('the judge call failed');
    expect(JUDGE_NO_VERDICT).toBe('the judge gave no verdict for this invariant');
  });
});
