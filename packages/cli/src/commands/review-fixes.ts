/**
 * What to do, written by the one who joins (D672). A picture job says what is wrong and never what to do, and its words
 * may not change (D665); so `fixes` of `answer.json` gives a finding of any file the `suggestion` it lacks. It is given
 * last, to what the review holds after every join and drop: a fix never takes the place of what a repeat of the finding
 * says to do, and never keeps two findings apart. Pure.
 */
import type { ReviewAnswer, ReviewFinding } from '@smokejumper/core';
import { resolver, type Merging } from './review-summary';

/** The names of the findings that got a fix, and a line for each fix that was not taken. */
export interface Fixed {
  given: string[];
  unused: string[];
}

const saysWhatToDo = ({ suggestion }: ReviewFinding): boolean => (suggestion ?? '').trim() !== '';

/** Whether a finding that costs a visitor something does not say what to do. */
export const lacksFix = (finding: ReviewFinding): boolean => finding.severity !== 'low' && !saysWhatToDo(finding);

/** The findings of `merging` with the fixes of the answers, or every name that is no finding or stands twice. */
export function settleFixes(files: ReadonlyArray<{ file: string; answer: ReviewAnswer }>, merging: Merging): { ok: true; findings: ReviewFinding[]; fixed: Fixed } | { ok: false; errors: string[] } {
  const resolve = resolver(files, merging, []);
  const errors: string[] = [];
  const fixed: Fixed = { given: [], unused: [] };
  const findings = [...merging.findings];
  const named = new Set<string>();
  // the name that gave each finding its fix
  const givenBy = new Map<number, string>();
  for (const { file, answer } of files) {
    for (const [i, { finding: ref, suggestion }] of (answer.fixes ?? []).entries()) {
      const say = (text: string): void => void errors.push(`${file}: fixes[${i}]: ${JSON.stringify(ref)} ${text}`);
      if (named.has(ref)) { say('is named a second time; name a finding once'); continue; }
      named.add(ref);
      const to = ref.includes('#') ? resolve(ref) : { problem: 'is no finding of these files; name one as `--check` does, such as "visual-answer-1.json#0"', unknown: true };
      if ('problem' in to && to.unknown === true) { say(to.problem); continue; }
      const at = 'review' in to ? to.review : -1;
      const finding = findings[at];
      const first = givenBy.get(at);
      if (finding === undefined) fixed.unused.push(`${ref} ${'problem' in to ? to.problem : 'repeats what an earlier review reported'}`);
      else if (first !== undefined) fixed.unused.push(`${ref} is one finding with ${first}, which has one`);
      else if (saysWhatToDo(finding)) fixed.unused.push(`${ref} says what to do already`);
      else {
        findings[at] = { ...finding, suggestion };
        givenBy.set(at, ref);
        fixed.given.push(ref);
      }
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, findings, fixed };
}
