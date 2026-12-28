/**
 * What an ingest keeps of the two parts of an answer that are not findings: what became of each instruction of the pack
 * (D595), so that one nobody answered is never read as passed, and the usability ideas (D596). Pure.
 */
import { eachReviewFinding, type Report, type ReviewAnswer, type ReviewFinding, type ReviewInstructionResult, type StoredReviewIdea, type StoredReviewInstruction } from '@smokejumper/core';
import { keptIdeas } from './review-ideas';

/** Where two files answer one id, the worse result counts. */
const RANK: Record<ReviewInstructionResult['result'], number> = { holds: 0, unsure: 1, broken: 2 };

/** One result for each id, in the order the ids first come. */
export function combinedResults(results: readonly ReviewInstructionResult[]): ReviewInstructionResult[] {
  const byId = new Map<string, ReviewInstructionResult>();
  for (const entry of results) {
    const earlier = byId.get(entry.id);
    if (earlier === undefined || RANK[entry.result] > RANK[earlier.result]) byId.set(entry.id, entry);
  }
  return [...byId.values()];
}

type Asked = Pick<StoredReviewInstruction, 'id' | 'text' | 'route'>;

/** Each instruction of the pack with what became of it: a finding that names it makes it broken, whatever a result says. */
function outcomes(asked: readonly Asked[], results: readonly ReviewInstructionResult[], naming: ReadonlySet<string>): { stored: StoredReviewInstruction[]; warnings: string[] } {
  const byId = new Map(combinedResults(results).map((entry) => [entry.id, entry]));
  const warnings: string[] = [];
  const unanswered: string[] = [];
  const stored = asked.map((instruction): StoredReviewInstruction => {
    const given = byId.get(instruction.id);
    const named = naming.has(instruction.id);
    if (named && given?.result === 'holds') warnings.push(`instruction ${instruction.id}: an answer says it holds and a finding names it; listed as broken`);
    if (!named && given?.result === 'broken') warnings.push(`instruction ${instruction.id}: the answer says it is broken and no finding names it`);
    const result = named ? 'broken' : (given?.result ?? 'unanswered');
    if (result === 'unanswered') unanswered.push(instruction.id);
    return { ...instruction, result, ...(given?.note === undefined || given.result !== result ? {} : { note: given.note }) };
  });
  if (unanswered.length > 0) warnings.push(`no result for ${unanswered.length === 1 ? 'instruction' : 'instructions'} ${unanswered.join(', ')}: listed as not checked`);
  return { stored, warnings };
}

export interface Own {
  instructions?: StoredReviewInstruction[];
  ideas?: StoredReviewIdea[];
  /** what was dropped or cut of the ideas, one line each */
  lines: string[];
  warnings: string[];
}

/**
 * `asked` is what the pack gave; `repeats` are the findings an ingest dropped because they are reported elsewhere, which
 * still say that their instruction is broken.
 */
export function settledOwn(asked: readonly Asked[], answer: Pick<ReviewAnswer, 'findings' | 'ideas' | 'instructions'>, repeats: readonly ReviewFinding[], code: Report['findings']): Own {
  const naming = new Set([...answer.findings, ...repeats].flatMap((f) => (f.instruction === undefined ? [] : [f.instruction])));
  const judged = asked.length === 0 ? undefined : outcomes(asked, answer.instructions ?? [], naming);
  const ideas = answer.ideas === undefined ? undefined : keptIdeas(answer.ideas, eachReviewFinding(answer.findings), code);
  return {
    ...(judged === undefined ? {} : { instructions: judged.stored }),
    ...(ideas === undefined ? {} : { ideas: ideas.ideas }),
    lines: ideas?.lines ?? [],
    warnings: judged?.warnings ?? [],
  };
}
