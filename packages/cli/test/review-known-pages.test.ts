import { describe, expect, it } from 'vitest';
import type { StoredReviewKnown } from '@smokejumper/core';
import { alreadyKnown, keptSeverity, notReportedAgain } from '../src/commands/review-known';

// A fault an earlier review reported is the same one on whatever page a new review names it.

const TITLE = 'Footer logo has no text for readers';

const known = (over: Partial<StoredReviewKnown> = {}): StoredReviewKnown => ({
  route: '/a',
  url: 'http://localhost:3100/a',
  category: 'accessibility',
  severity: 'medium',
  title: TITLE,
  run: '20261201-080000-aaaa',
  ...over,
});

const said = (over: Record<string, unknown> = {}) => ({ route: '/b', category: 'accessibility' as const, severity: 'low' as const, title: TITLE, ...over });

describe('a known finding and a finding that names its page in alsoOn', () => {
  const finding = said({ alsoOn: ['/a'], title: 'Short title' });
  const entry = known({ title: 'Short title' });

  it('leaves the known list', () => {
    expect(notReportedAgain([entry], [finding])).toEqual([]);
  });

  it('takes the higher severity of the entry', () => {
    expect(keptSeverity([finding], [entry]).findings).toEqual([{ ...finding, severity: 'medium' }]);
  });

  it('counts as already reported', () => {
    expect(alreadyKnown([finding], [entry])).toBe(1);
  });
});

describe('a known finding of another page than the finding names', () => {
  it('stays in the known list: that page was not checked', () => {
    expect(notReportedAgain([known()], [said()])).toEqual([known()]);
  });

  it('is the same fault by a title that says what it is about: the finding is already reported and takes its severity', () => {
    expect(alreadyKnown([said()], [known()])).toBe(1);
    expect(keptSeverity([said()], [known()]).findings).toEqual([said({ severity: 'medium' })]);
  });

  it.each<[string, Partial<StoredReviewKnown>, Record<string, unknown>]>([
    ['a short title', { title: 'Broken logo' }, { title: 'Broken logo' }],
    ['another category', { category: 'layout' }, {}],
    ['a category whose fault is the words, which the entry does not keep', { category: 'wording' }, { category: 'wording' }],
  ])('is not taken for the same one with %s', (_name, entry, finding) => {
    expect(alreadyKnown([said(finding)], [known(entry)])).toBe(0);
    expect(keptSeverity([said(finding)], [known(entry)]).findings).toEqual([said(finding)]);
  });
});

it('counts a finding once, however many entries it says again', () => {
  expect(alreadyKnown([said({ route: '/a' }), said({ route: '/c', title: 'Another fault of the page' })], [known(), known({ route: '/b' })])).toBe(1);
});
