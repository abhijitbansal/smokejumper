/**
 * Small findings in one line: what is true and only looks less tidy, as the reviewer sorted it with `small` of the answer
 * (D650), and what is small by its own fields (`isSmallByItself`, D672). Those of one kind become one finding that holds each of them whole, so nothing is lost and nothing small stands
 * beside what costs a visitor something. Pure.
 */
import type { MergedReviewFinding, ReviewFinding, StoredReviewKnown } from '@smokejumper/core';
import { otherPages } from './review-join';
import { keptSeverity } from './review-known';
import { sentence, SEVERITY_RANK } from './review-repeats';

export interface MergedList {
  findings: MergedReviewFinding[];
  /** for each finding, those it was made of, as the caller gave them */
  members: ReviewFinding[][];
}

/** Categories whose low findings are about looks only: hardly one of them is worth a card (measured, D672). */
const OF_LOOKS: ReadonlySet<ReviewFinding['category']> = new Set(['layout', 'visual', 'consistency']);

/** Whether a finding shares a line without being sorted. */
export const isSmallByItself = ({ severity, category }: ReviewFinding): boolean => severity === 'low' && OF_LOOKS.has(category);

/** A finding that keeps its own line whatever the answer says: it rests on the owner's instruction, or is or was rated above low. */
const standsAlone = (f: ReviewFinding, known: readonly StoredReviewKnown[]): boolean => f.severity !== 'low' || f.instruction !== undefined || keptSeverity([f], known).raised.length > 0;

const told = (members: readonly ReviewFinding[], say: (f: ReviewFinding) => string): string => members.map((f) => `${f.route}: ${sentence(say(f))}`).join(' ');

/** The line for several small findings of one kind: a reader that knows nothing of `small` still reads each of them in the detail. */
function lineOf(members: readonly ReviewFinding[]): MergedReviewFinding {
  const [{ route, category }] = members as [ReviewFinding];
  const alsoOn = otherPages(members);
  return {
    route,
    ...(alsoOn.length === 0 ? {} : { alsoOn }),
    category,
    severity: 'low',
    confidence: members.map((f) => f.confidence).reduce((least, c) => (SEVERITY_RANK[c] < SEVERITY_RANK[least] ? c : least)),
    title: `${members.length} small ${category} points`,
    detail: told(members, (f) => f.title),
    evidence: told(members, (f) => f.evidence),
    small: [...members],
  };
}

/** The findings with the small ones of each kind in one line, behind all others; a kind with one keeps it as it is. `isSmall`: what the answer sorted. */
export function joinSmall({ findings, members }: { findings: readonly ReviewFinding[]; members: readonly ReviewFinding[][] }, isSmall: (at: number) => boolean, known: readonly StoredReviewKnown[]): MergedList {
  const kinds = new Map<string, number[]>();
  for (const [at, finding] of findings.entries()) if ((isSmall(at) || isSmallByItself(finding)) && !standsAlone(finding, known)) kinds.set(finding.category, [...(kinds.get(finding.category) ?? []), at]);
  const groups = [...kinds.values()].filter((group) => group.length > 1);
  const joined = new Set(groups.flat());
  const rest = [...findings.keys()].filter((at) => !joined.has(at));
  return {
    findings: [...rest.map((at) => findings[at] as ReviewFinding), ...groups.map((group) => lineOf(group.map((at) => findings[at] as ReviewFinding)))],
    members: [...rest.map((at) => members[at] as ReviewFinding[]), ...groups.map((group) => group.flatMap((at) => members[at] as ReviewFinding[]))],
  };
}
