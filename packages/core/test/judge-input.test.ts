import { describe, expect, it } from 'vitest';
import { agentJudgeReason, JUDGE_CALL_FAILED, JUDGE_NO_VERDICT, type Judgment } from '../src/index';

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
