import type { Spec, SpecMarks } from '@smokejumper/spec';
import { specFacts, type ProposeWhy, type SpecFacts } from './spec-refresh-plan';
import type { SpecProposal } from './spec-refresh-write';

/**
 * The labels of a proposal (`spec proposals`, `spec accept`): `spec-proposals.json` is a file of a run folder and its digest
 * covers what is written, not what is said about it, so status, reason and the user's fields are read from the spec on disk.
 * One thing the spec cannot show is that the run signed in (a header, basic auth, a saved session, D356): the file's `auth`
 * is taken for that, because it only makes the warning stronger.
 */
export const factsOf = (proposal: SpecProposal, spec: Spec, marks: SpecMarks | undefined): SpecFacts => specFacts(spec, proposal.changes, marks, proposal.why === 'auth');

const REASONS: Record<ProposeWhy, string> = {
  approved: 'an approved spec',
  yours: 'a field marked as yours',
  flows: 'a flow change',
  auth: 'a page read signed in',
  masked: 'a masked value',
};

export const naturalList = (items: readonly string[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

const sameFields = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((field) => b.includes(field));

/** What the file claims that the spec does not say, one text each; a proposal with any is not offered and not written. */
export function mismatches(proposal: SpecProposal, spec: Spec, facts: SpecFacts): string[] {
  const { status } = spec.frontmatter;
  // the flows of a first draft are proposed as `flows` also for a spec that signs in (`plan --ingest`, `run --changed`)
  const flowOfSignedIn = proposal.why === 'flows' && facts.why === 'auth' && facts.yours.length === 0 && proposal.changes.some((c) => c.field === 'flows');
  const reason = facts.why === undefined ? 'no reason' : REASONS[facts.why];
  const claimed = proposal.yours;
  return [
    ...(proposal.status === status ? [] : [`status: the file says ${proposal.status}, the spec is ${status}`]),
    ...(proposal.why === facts.why || flowOfSignedIn ? [] : [`reason: the file says "${REASONS[proposal.why]}", the spec says "${reason}"`]),
    ...(claimed === undefined || sameFields(claimed, facts.yours)
      ? []
      : [`fields marked as yours: the file says ${naturalList(claimed) || 'none'}, the spec has ${naturalList(facts.yours) || 'none'}`]),
  ];
}

export const notMatching = (problems: readonly string[]): string => `spec-proposals.json does not match the spec (${problems.join('; ')}). Review again.`;

/** The words between the brackets of a pending proposal. */
export function whyText(status: Spec['frontmatter']['status'], { why, yours }: SpecFacts): string {
  // every change of an approved spec needs a yes, so its fields are not told apart
  const alsoYours = status === 'draft' && yours.length > 0 ? `; ${naturalList(yours)} marked as yours` : '';
  if (why === 'approved') return 'approved spec';
  if (why === 'flows') return 'draft, a flow changes; every flow change needs your yes';
  if (why === 'auth') return `draft read signed in (the spec or the run signs in); its text may quote the account, so every change needs your yes${alsoYours}`;
  if (why === 'masked') return `${status} spec; a change keeps a masked value, and accepting it writes the mask (REDACTED) in place of the real value${alsoYours}`;
  if (why === 'yours') return `draft, ${naturalList(yours)} marked as yours`;
  return `${status} spec`;
}
