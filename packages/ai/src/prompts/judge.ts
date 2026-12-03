import { DEFAULT_SNAPSHOT_CHARS, JSON_ONLY, SCREENSHOT_NOTE, truncate, untrustedBlock, UNTRUSTED_RULES, type Prompt } from './shared';

export interface JudgePromptInput {
  purpose: string;
  invariants: string[];
  /** the spec's markdown body */
  notes: string;
  ariaSnapshot: string;
  hasScreenshot: boolean;
  /** snapshot limit, default 12000 characters */
  maxChars?: number;
}

const MAX_NOTES_CHARS = 4_000;

const SYSTEM = [
  "You are the judge of smokejumper, a QA tool for web apps. After a page's test flows ran, you check the page against " +
    'the invariants in its spec, using its accessibility snapshot and, when attached, a screenshot. Your verdicts are ' +
    'advisory: they are reported to people and never fail a build on their own.',
  UNTRUSTED_RULES,
  JSON_ONLY,
  [
    'The object is {"verdicts": [...]} with exactly one entry per invariant. Each entry is an object with:',
    '- "index": the invariant\'s number as listed (0-based)',
    '- "verdict": "pass" when the page clearly shows the invariant holds, "fail" when it clearly shows it does not, and ' +
      '"unsure" otherwise, including when the page does not show enough to decide',
    '- "reason": one or two sentences, at most 500 characters',
    '- "evidence": the snapshot text or screenshot detail the verdict rests on, at most 500 characters ("" when there is none)',
  ].join('\n'),
  'Never guess: "unsure" is better than a wrong "pass" or "fail". Judge only what the invariants state.',
].join('\n\n');

export function buildJudgePrompt(input: JudgePromptInput): Prompt {
  const invariants =
    input.invariants.length === 0 ? 'Invariants: (none)' : `Invariants:\n${input.invariants.map((inv, i) => `${i}. ${inv}`).join('\n')}`;
  const notes = input.notes.trim();
  const intro = [
    `Purpose: ${input.purpose}`,
    '',
    invariants,
    '',
    notes ? `Notes from the spec:\n${truncate(notes, MAX_NOTES_CHARS)}` : 'Notes from the spec: (none)',
    ...(input.hasScreenshot ? [SCREENSHOT_NOTE] : []),
  ].join('\n');
  const page = `Accessibility snapshot:\n${truncate(input.ariaSnapshot, input.maxChars ?? DEFAULT_SNAPSHOT_CHARS)}`;
  return { system: SYSTEM, user: [{ type: 'text', text: `${intro}\n\n${untrustedBlock(page)}` }] };
}
