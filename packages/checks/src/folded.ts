import type { RawFinding } from '@smokejumper/core';

/**
 * One raw finding for the distinct texts of one target, each given as a finding of its own: the first as it is, the others
 * in `alsoSeen`. `more`: texts were left out, which the finding then says (`details.moreTexts`). A suppression of a spec
 * covers what it suppresses whatever was left out, so only an open finding says it.
 */
export function asOneFinding(texts: readonly RawFinding[], more: boolean): RawFinding {
  const marked = texts.map((f) => (more && f.suppressedBy === undefined ? { ...f, details: { ...f.details, moreTexts: true } } : f));
  const [first, ...others] = marked as [RawFinding, ...RawFinding[]];
  if (others.length === 0) return first;
  return { ...first, alsoSeen: others.map(({ checkId, target, ...own }) => own) };
}
