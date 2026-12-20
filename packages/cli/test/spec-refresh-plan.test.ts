import type { Flow, Spec, SpecMarks } from '@smokejumper/spec';
import { specFingerprint } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import type { OfferedSpec, SpecUpdate } from '../src/commands/spec-refresh-answer';
import { planRefresh, reviewDay, type RefreshStamp } from '../src/commands/spec-refresh-plan';

// What each update does (Task 3): one update is written whole or proposed whole, and a flow change is always a proposal.

const STAMP: RefreshStamp = { at: '2026-12-19', model: 'claude-test', harness: 'claude-code' };
const flow = (id: string, step = 'Click "Buy"'): Flow => ({ id, steps: [step] });

function spec(id: string, over: Record<string, unknown> = {}): Spec {
  return {
    id,
    file: `/p/specs/${id}.md`,
    relFile: `specs/${id}.md`,
    frontmatter: { route: `/${id}`, purpose: 'Home page.', sources: [], flows: [], invariants: [], checks: {}, status: 'draft', ...over } as Spec['frontmatter'],
    body: 'Body text.\n',
    lines: {},
  };
}
/** What `plan --pack` stored for `s` when the pack was built. */
const offeredOf = (s: Spec): OfferedSpec => {
  const f = s.frontmatter;
  return {
    specId: s.id,
    relFile: s.relFile,
    route: f.route,
    status: f.status,
    fingerprint: specFingerprint(s),
    fields: {
      purpose: f.purpose,
      flows: f.flows,
      invariants: f.invariants,
      ...(f.summary === undefined ? {} : { summary: f.summary }),
      ...(f.criticality === undefined ? {} : { criticality: f.criticality }),
      ...(f.tags === undefined ? {} : { tags: f.tags }),
    },
  };
};
/** The marks of a draft a refresh may write: every refreshable field it has is from the AI (criticality is absent: the drafts have none). */
const aiMarks: SpecMarks = { purpose: { source: 'ai' }, flows: { source: 'ai' }, invariants: { source: 'ai' } };
/** `aiMarks` and a mark from the AI on a summary and tags too, for a draft that has them (a field with a value and no mark is the user's). */
const aiMarksWithExtras: SpecMarks = { ...aiMarks, summary: { source: 'ai' }, tags: { source: 'ai' } };

/** The spec as the pack saw it, the spec as it is now (default: the same), one update, and the marks of its file. */
function plan(before: Spec, update: Omit<SpecUpdate, 'specId'>, opts: { now?: Spec | null; marks?: SpecMarks; signedIn?: boolean } = {}) {
  const now = opts.now === undefined ? before : opts.now;
  const marks = new Map<string, SpecMarks>(opts.marks === undefined ? [] : [[before.id, opts.marks]]);
  const [item, ...rest] = planRefresh([offeredOf(before)], now === null ? [] : [now], [{ specId: before.id, ...update }], STAMP, marks, opts.signedIn);
  expect(rest).toEqual([]);
  if (item === undefined) throw new Error('no item');
  return item;
}

const REVIEWED = { at: '2026-12-19', model: 'claude-test', harness: 'claude-code' };

describe('planRefresh: a draft whose changed fields are the tool\'s', () => {
  const draft = spec('home', { summary: 'Old.', flows: [flow('buy')], invariants: ['Prices in dollars'], tags: ['shop'] });

  it('refreshes it: the changed fields and the stamp are the patch, and an unchanged field of the update is no change', () => {
    const item = plan(draft, { summary: 'New.', purpose: 'Home page.', tags: ['shop', 'home'] }, { marks: aiMarksWithExtras });
    expect(item).toMatchObject({ specId: 'home', relFile: 'specs/home.md', status: 'draft', outcome: 'refresh', base: specFingerprint(draft) });
    expect(item.changes).toEqual([
      { field: 'summary', before: 'Old.', after: 'New.' },
      { field: 'tags', before: ['shop'], after: ['shop', 'home'] },
    ]);
    expect(item.patch).toEqual({ summary: 'New.', tags: ['shop', 'home'], reviewed: REVIEWED });
    expect(item.why).toBeUndefined();
    expect(item.reason).toBeUndefined();
  });

  it('a summary-only update of a draft with flows and invariants has no flows or invariants in its patch', () => {
    const noSummary = spec('home', { flows: [flow('buy')], invariants: ['Prices in dollars'] }); // a key the draft does not have is nobody's
    const item = plan(noSummary, { summary: 'New.' }, { marks: aiMarks });
    expect(item.outcome).toBe('refresh');
    expect(Object.keys(item.patch)).toEqual(['summary', 'reviewed']);
  });

  it('a stamp with no model or harness has only its date', () => {
    const [item] = planRefresh([offeredOf(draft)], [draft], [{ specId: 'home', summary: 'New.' }], { at: '2026-12-20' }, new Map([['home', aiMarksWithExtras]]));
    expect(item?.patch).toEqual({ summary: 'New.', reviewed: { at: '2026-12-20' } });
  });

  it('the patch holds its own copy of the update, not the update object', () => {
    const tags = ['shop', 'home'];
    const [item] = planRefresh([offeredOf(draft)], [draft], [{ specId: 'home', tags }], STAMP, new Map([['home', aiMarksWithExtras]]));
    tags.push('mutated');
    expect(item?.patch.tags).toEqual(['shop', 'home']);
  });

  it('refreshes a draft whose flows the update leaves as they are (control for the flows rule)', () => {
    const item = plan(draft, { summary: 'New.', flows: [flow('buy')] }, { marks: aiMarksWithExtras });
    expect(item.outcome).toBe('refresh');
    expect(item.changes.map((c) => c.field)).toEqual(['summary']);
  });
});

describe('planRefresh: an approved spec', () => {
  const approved = spec('home', { status: 'approved', summary: 'Old.' });

  it('is proposed to and nothing is planned to be written: why approved', () => {
    const item = plan(approved, { summary: 'New.' }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'approved', status: 'approved' });
    expect(item.changes).toEqual([{ field: 'summary', before: 'Old.', after: 'New.' }]);
    expect(item.yours).toBeUndefined();
  });

  it('a spec approved after the pack was built is not written: it is skipped, since status is part of the fingerprint', () => {
    const before = spec('home', { summary: 'Old.' });
    const now = spec('home', { summary: 'Old.', status: 'approved' });
    const item = plan(before, { summary: 'New.' }, { now, marks: aiMarksWithExtras });
    expect(item).toMatchObject({ outcome: 'skipped', reason: 'changed-since-pack', status: 'approved', patch: {} });
  });

  // With real files this row cannot happen: approving a spec changes its fingerprint, so step 3 skips it first. It pins
  // that `status` is the spec's now and never the pack's: a pack that offers a draft cannot let a write through for a
  // spec that reads approved, whatever fingerprint the pack holds.
  it('a spec that reads approved now gets a proposal, whatever status the pack offered it with', () => {
    const now = spec('home', { summary: 'Old.', status: 'approved' });
    const offered: OfferedSpec = { ...offeredOf(spec('home', { summary: 'Old.' })), fingerprint: specFingerprint(now) };
    const [item] = planRefresh([offered], [now], [{ specId: 'home', summary: 'New.' }], STAMP, new Map([['home', aiMarksWithExtras]]));
    expect(offered.status).toBe('draft');
    expect(item).toMatchObject({ outcome: 'propose', why: 'approved', status: 'approved' });
  });
});

describe('planRefresh: an update that would change a field of the user\'s', () => {
  const draft = spec('home', { flows: [], invariants: [] });

  it.each([
    ['marked from: you', { purpose: { source: 'you' } }],
    ['with no mark (a draft older than 0.3, or a deleted mark)', {}],
  ] as const)('is proposed whole, also for a draft: purpose %s', (_what, marks) => {
    const item = plan(draft, { purpose: 'Rewritten purpose.', summary: 'Shows the grid.' }, { marks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'yours', yours: ['purpose'] });
    expect(item.changes).toEqual([
      { field: 'purpose', before: 'Home page.', after: 'Rewritten purpose.' },
      { field: 'summary', before: undefined, after: 'Shows the grid.' },
    ]);
    expect(item.patch).toEqual({ purpose: 'Rewritten purpose.', summary: 'Shows the grid.', reviewed: REVIEWED });
    expect(item.base).toBe(specFingerprint(draft));
  });

  it('names every field of the user\'s, in the order of the update\'s fields', () => {
    const owned = spec('home', { summary: 'Mine.', criticality: 'high', tags: ['a'] });
    const marks: SpecMarks = { summary: { source: 'you' }, criticality: { source: 'you' }, tags: { source: 'you' } };
    const item = plan(owned, { tags: ['b'], summary: 'Theirs.', criticality: 'low' }, { marks: { ...aiMarks, ...marks } });
    expect(item).toMatchObject({ outcome: 'propose', why: 'yours' });
    expect([...(item.yours ?? [])].sort()).toEqual(['criticality', 'summary', 'tags']);
  });

  it('a key the draft does not have is nobody\'s and is written in place with no mark at all', () => {
    const item = plan(draft, { summary: 'Shows the grid.', tags: ['shop'], criticality: 'high' }, { marks: { purpose: { source: 'ai' } } });
    expect(item.outcome).toBe('refresh');
    expect(item.patch).toEqual({ summary: 'Shows the grid.', tags: ['shop'], criticality: 'high', reviewed: REVIEWED });
  });

  it('a field marked from: you that the update does not change does not make a proposal', () => {
    const item = plan(draft, { summary: 'Shows the grid.' }, { marks: { purpose: { source: 'you' } } });
    expect(item.outcome).toBe('refresh');
    expect(item.yours).toBeUndefined();
  });

  it('a field marked from: you that the update sets to what it already is does not make a proposal', () => {
    const item = plan(draft, { purpose: 'Home page.', summary: 'Shows the grid.' }, { marks: { purpose: { source: 'you' } } });
    expect(item.outcome).toBe('refresh');
    expect(item.changes.map((c) => c.field)).toEqual(['summary']);
  });

  it('a field with a mark that the tool wrote (plan, plan skeleton) is the tool\'s', () => {
    const item = plan(draft, { purpose: 'Better.' }, { marks: { purpose: { source: 'plan skeleton' } } });
    expect(item.outcome).toBe('refresh');
  });

  it('a spec with flows of its own and no mark has them as the user\'s: a flow change is yours before it is flows', () => {
    const withFlows = spec('home', { flows: [flow('buy')] });
    const item = plan(withFlows, { flows: [flow('buy', 'Click "Pay"')] }, { marks: {} });
    expect(item).toMatchObject({ outcome: 'propose', why: 'yours', yours: ['flows'] });
  });
});

describe('planRefresh: flows are never written in place (owner ruling, 2026-12-19)', () => {
  const draft = spec('home', { flows: [flow('buy')] });

  it('a refresh that changes the flows of a draft is a proposal, why flows, and nothing is written', () => {
    const item = plan(draft, { flows: [flow('buy'), flow('delete-account', 'Click "Delete account"')] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'flows' });
    expect(item.yours).toBeUndefined();
    expect(item.patch.flows).toEqual([flow('buy'), flow('delete-account', 'Click "Delete account"')]);
  });

  it('a refresh that changes purpose and flows of a draft is one proposal with both', () => {
    const item = plan(draft, { purpose: 'Buy things.', flows: [flow('buy', 'Click "Pay"')] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'flows' });
    expect(item.changes.map((c) => c.field)).toEqual(['purpose', 'flows']);
    expect(Object.keys(item.patch)).toEqual(['purpose', 'flows', 'reviewed']);
  });

  it('a draft with no flows that gets its first flow is a proposal too', () => {
    const none = spec('home');
    const item = plan(none, { flows: [flow('buy')] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'flows' });
  });
});

describe('planRefresh: an update that changes nothing', () => {
  it.each<[string, 'draft' | 'approved', Omit<SpecUpdate, 'specId'>]>([
    ['criticality normal for a draft with none', 'draft', { criticality: 'normal' }],
    ['criticality normal for an approved spec with none', 'approved', { criticality: 'normal' }],
    ['tags none for a draft with no tags', 'draft', { tags: [] }],
    ['tags none for an approved spec with no tags', 'approved', { tags: [] }],
    ['invariants none for a draft with none', 'draft', { invariants: [] }],
    ['invariants none for an approved spec with none', 'approved', { invariants: [] }],
    ['flows none for a draft with none', 'draft', { flows: [] }],
    ['flows none for an approved spec with none', 'approved', { flows: [] }],
  ])('%s is unchanged: nothing is written, proposed or stamped', (_what, status, update) => {
    const item = plan(spec('home', { status }), update, { marks: {} });
    expect(item).toMatchObject({ outcome: 'unchanged', changes: [], patch: {}, status });
  });

  it('a key that the draft holds as an empty list is nobody\'s: a first tag is written in place even with no mark', () => {
    const item = plan(spec('home', { tags: [] }), { tags: ['shop'] }, { marks: {} });
    expect(item).toMatchObject({ outcome: 'refresh' });
    expect(item.patch).toEqual({ tags: ['shop'], reviewed: REVIEWED });
  });

  it('an update equal to the spec on every field it names is unchanged', () => {
    const s = spec('home', { summary: 'Same.', criticality: 'high', tags: ['a'], invariants: ['i'], flows: [{ id: 'f', steps: ['s'], expect: 'e' }] });
    const item = plan(s, { purpose: 'Home page.', summary: 'Same.', criticality: 'high', tags: ['a'], invariants: ['i'], flows: [{ id: 'f', steps: ['s'], expect: 'e' }] }, { marks: {} });
    expect(item.outcome).toBe('unchanged');
  });

  it('criticality normal for a spec that has high is a change', () => {
    const item = plan(spec('home', { criticality: 'high' }), { criticality: 'normal' }, { marks: { criticality: { source: 'ai' } } });
    expect(item).toMatchObject({ outcome: 'refresh' });
    expect(item.changes).toEqual([{ field: 'criticality', before: 'high', after: 'normal' }]);
  });

  it('tags none for a spec that has tags is a change (the tags are removed)', () => {
    const item = plan(spec('home', { tags: ['a'] }), { tags: [] }, { marks: { tags: { source: 'ai' } } });
    expect(item).toMatchObject({ outcome: 'refresh' });
    expect(item.patch).toEqual({ tags: [], reviewed: REVIEWED });
  });

  it('an update equal to the spec is unchanged even when the fingerprint differs (the second ingest of one answer)', () => {
    const before = spec('home', { summary: 'Old.' });
    const written = spec('home', { summary: 'New.' }); // the first ingest wrote it
    const item = plan(before, { summary: 'New.' }, { now: written, marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'unchanged', changes: [], patch: {} });
  });
});

describe('planRefresh: a model that repeats what the pack showed it, with a secret masked', () => {
  // built from parts at run time (D283): no committed file holds a secret-shaped string
  const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
  const masked = 'AKIA…REDACTED';
  const leaky = spec('home', {
    purpose: `Sign in with ${awsKey}`,
    flows: [{ id: 'login', steps: [`Fill the key field with ${awsKey}`] }],
    invariants: [`Never print ${awsKey}`],
  });
  const maskedFlows = [{ id: 'login', steps: [`Fill the key field with ${masked}`] }];

  it('an update that repeats the masked purpose, flows and invariants is unchanged: nothing is written or proposed', () => {
    const item = plan(leaky, { purpose: `Sign in with ${masked}`, flows: maskedFlows, invariants: [`Never print ${masked}`] }, { marks: aiMarks });

    expect(item).toMatchObject({ outcome: 'unchanged', changes: [], patch: {} });
  });

  it('the masked fields of an update are no change, and a real change beside them is the only change', () => {
    const item = plan(leaky, { purpose: `Sign in with ${masked}`, summary: 'Sign-in page.' }, { marks: aiMarks });

    expect(item).toMatchObject({ outcome: 'refresh' });
    expect(item.changes).toEqual([{ field: 'summary', before: undefined, after: 'Sign-in page.' }]);
    expect(item.patch).toEqual({ summary: 'Sign-in page.', reviewed: REVIEWED });
  });

  it('a purpose that is not the masked text is still a change (control)', () => {
    const item = plan(leaky, { purpose: 'Sign in page.' }, { marks: aiMarks });

    expect(item).toMatchObject({ outcome: 'refresh' });
    expect(item.patch).toEqual({ purpose: 'Sign in page.', reviewed: REVIEWED });
  });

  it('the raw text of the secret in an update is no change either (a model that was shown it by another way)', () => {
    const item = plan(leaky, { purpose: `Sign in with ${awsKey}` }, { marks: aiMarks });

    expect(item.outcome).toBe('unchanged');
  });
});

// B1 (security review after Task 7A): the writer redacts every patch and the proposal file redacts every value, so a mask the
// model kept inside a list or a sentence it also changed would be written in place of the real secret. Such an update is never
// written in place: it is a proposal that says so (why `masked`), whatever the spec's status or owner.
describe('planRefresh: a mask the model kept beside a change', () => {
  const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
  const masked = 'AKIA…REDACTED';
  const leaky = spec('home', {
    purpose: `Sign in with ${awsKey}`,
    flows: [{ id: 'login', steps: [`Fill the key field with ${awsKey}`] }],
    invariants: [`Never print ${awsKey}`, 'Total equals the sum'],
  });
  const plainDraft = spec('home', { invariants: ['Never print the key', 'Total equals the sum'] });

  it('a masked list item kept beside a new item is a proposal, why masked, and nothing is written in place', () => {
    const item = plan(leaky, { invariants: [`Never print ${masked}`, 'Total equals the sum', 'Prices are in dollars'] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'masked', status: 'draft' });
    expect(item.changes.map((c) => c.field)).toEqual(['invariants']);
  });

  it('a masked sentence the model edited is a proposal, why masked', () => {
    const item = plan(leaky, { purpose: `Sign in with ${masked} on the login page` }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'masked' });
  });

  it('a masked flow step kept beside a new flow is a proposal, why masked and not why flows', () => {
    const item = plan(leaky, { flows: [{ id: 'login', steps: [`Fill the key field with ${masked}`] }, flow('buy')] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'masked' });
  });

  it('an approved spec with a kept mask is why masked, so the proposal says what accepting writes', () => {
    const approved = spec('home', { status: 'approved', invariants: [`Never print ${awsKey}`] });
    const item = plan(approved, { invariants: [`Never print ${masked}`, 'New rule'] });
    expect(item).toMatchObject({ outcome: 'propose', why: 'masked', status: 'approved' });
  });

  it('a draft of the user\'s with a kept mask is why masked too', () => {
    const item = plan(leaky, { invariants: [`Never print ${masked}`, 'New rule'] }, { marks: {} });
    expect(item).toMatchObject({ outcome: 'propose', why: 'masked' });
  });

  it('a kept mask in a field that did not change is no reason to propose (control: the changed field has no mask)', () => {
    const item = plan(leaky, { purpose: `Sign in with ${masked}`, summary: 'Sign-in page.' }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'refresh' });
  });

  it('a list with the masked item dropped and no mask left is written in place (control)', () => {
    const item = plan(leaky, { invariants: ['Total equals the sum', 'New rule'] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'refresh' });
    expect(item.patch.invariants).toEqual(['Total equals the sum', 'New rule']);
  });

  it('text with the word REDACTED in a spec that holds no secret is written in place (control: nothing was masked)', () => {
    const item = plan(plainDraft, { invariants: ['Never print the key', 'Hidden values show REDACTED'] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'refresh' });
  });

  it('a spec of the user\'s that says REDACTED by itself and keeps it is not a lost mask', () => {
    // the secret item is dropped, so nothing is masked in its place: the word the user wrote stays and is no mask of a secret
    const own = spec('home', { invariants: ['Hidden values show REDACTED', `Never print ${awsKey}`] });
    const item = plan(own, { invariants: ['Hidden values show REDACTED', 'New rule'] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'refresh' });
  });

  // D357 (N3): a held text that is the mask is safe only while no real secret shows as that mask
  it('a mask text the spec holds beside the real secret does not hide a lost secret: both items read the same to the model, so keeping both is a proposal', () => {
    const both = spec('home', { invariants: [`Never print ${masked}`, `Never print ${awsKey}`, 'Total equals the sum'] });
    const item = plan(both, { invariants: [`Never print ${masked}`, `Never print ${masked}`, 'Total equals the sum', 'New rule'] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'masked' });
  });

  it('a mask text the spec holds with no secret behind it is kept in place (control: nothing real is masked)', () => {
    const own = spec('home', { invariants: [`Never print ${masked}`, 'Total equals the sum'] });
    const item = plan(own, { invariants: [`Never print ${masked}`, 'Total equals the sum', 'New rule'] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'refresh' });
  });

  // D357 (N4): the writer redacts after the plan, so the plan judges the text as it will be written
  it('a cut mask the model wrote (the key prefix and an ellipsis) is a proposal: the writer would turn it into a mask', () => {
    const item = plan(leaky, { invariants: ['Never print AKIA…', 'Total equals the sum', 'New rule'] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'masked' });
  });

  it('the same cut prefix in a spec that holds no secret is written in place (control: no secret to lose)', () => {
    const item = plan(plainDraft, { invariants: ['Never print AKIA…', 'Total equals the sum'] }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'refresh' });
  });
});

// B2 (security review after Task 7A): a spec with `auth` is read signed in, so its text may quote the account's personal data.
describe('planRefresh: a spec that signs in', () => {
  const signedIn = spec('home', { auth: 'member', summary: 'Old.' });

  it('a draft update is a proposal, why auth, and nothing is written in place', () => {
    const item = plan(signedIn, { summary: 'Shows the orders of the test account.' }, { marks: aiMarksWithExtras });
    expect(item).toMatchObject({ outcome: 'propose', why: 'auth', status: 'draft' });
    expect(item.changes).toEqual([{ field: 'summary', before: 'Old.', after: 'Shows the orders of the test account.' }]);
    expect(item.patch).toEqual({ summary: 'Shows the orders of the test account.', reviewed: REVIEWED });
  });

  it('the same draft without auth is written in place (control)', () => {
    const item = plan(spec('home', { summary: 'Old.' }), { summary: 'Shows the orders.' }, { marks: aiMarksWithExtras });
    expect(item.outcome).toBe('refresh');
  });

  it('an approved spec that signs in is still why approved', () => {
    const item = plan(spec('home', { auth: 'member', status: 'approved' }), { summary: 'New.' }, { marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'propose', why: 'approved' });
  });

  it('an update of a signed-in spec that changes nothing is unchanged, not a proposal', () => {
    const item = plan(signedIn, { summary: 'Old.' }, { marks: aiMarksWithExtras });
    expect(item.outcome).toBe('unchanged');
  });
});

// Security review after T9 (B2, D356): a run that signs in (a header, basic auth, a safety entry) read every page signed in, whatever the spec says.
describe('planRefresh: pages read by a run that signs in', () => {
  const draft = spec('home', { summary: 'Old.' });

  it('a draft update with no auth of its own is a proposal, why auth, and nothing is written in place', () => {
    const item = plan(draft, { summary: 'Shows the orders of the test account.' }, { marks: aiMarksWithExtras, signedIn: true });
    expect(item).toMatchObject({ outcome: 'propose', why: 'auth', status: 'draft' });
    expect(item.patch).toEqual({ summary: 'Shows the orders of the test account.', reviewed: REVIEWED });
  });

  it('the same update is written in place when the run did not sign in, whether the flag is false or absent (control)', () => {
    expect(plan(draft, { summary: 'Shows the orders.' }, { marks: aiMarksWithExtras, signedIn: false }).outcome).toBe('refresh');
    expect(plan(draft, { summary: 'Shows the orders.' }, { marks: aiMarksWithExtras }).outcome).toBe('refresh');
  });

  it('an approved spec is still why approved', () => {
    expect(plan(spec('home', { status: 'approved' }), { summary: 'New.' }, { marks: aiMarks, signedIn: true })).toMatchObject({ outcome: 'propose', why: 'approved' });
  });

  it('an update that changes nothing is unchanged, not a proposal', () => {
    expect(plan(draft, { summary: 'Old.' }, { marks: aiMarksWithExtras, signedIn: true }).outcome).toBe('unchanged');
  });
});

describe('planRefresh: a spec that is not what the pack saw', () => {
  it('is skipped when its fingerprint differs from the pack\'s: changed-since-pack', () => {
    const before = spec('home', { summary: 'Old.' });
    const now = spec('home', { summary: 'Edited by the user.' });
    const item = plan(before, { summary: 'New.' }, { now, marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'skipped', reason: 'changed-since-pack', patch: {}, changes: [], base: specFingerprint(now) });
  });

  it('is skipped when only its body changed: the fingerprint covers the body', () => {
    const before = spec('home');
    const now = { ...spec('home'), body: 'A new paragraph.\n' };
    const item = plan(before, { summary: 'New.' }, { now, marks: aiMarks });
    expect(item).toMatchObject({ outcome: 'skipped', reason: 'changed-since-pack' });
  });

  it('is skipped as missing when the spec is gone', () => {
    const before = spec('home');
    const item = plan(before, { summary: 'New.' }, { now: null });
    expect(item).toMatchObject({ specId: 'home', relFile: 'specs/home.md', outcome: 'skipped', reason: 'missing', patch: {}, changes: [] });
  });

  it('is skipped as missing when the pack no longer offers it, and its spec is not touched', () => {
    const home = spec('home');
    const [item] = planRefresh([], [home], [{ specId: 'home', summary: 'New.' }], STAMP, new Map());
    expect(item).toMatchObject({ specId: 'home', outcome: 'skipped', reason: 'missing' });
  });
});

describe('planRefresh: a list of updates', () => {
  it('gives one item per update, in answer order, each with its own outcome', () => {
    const a = spec('a', { summary: 'A.' });
    const b = spec('b', { status: 'approved' });
    const c = spec('c');
    const marks = new Map<string, SpecMarks>([['a', aiMarksWithExtras], ['c', aiMarks]]);
    const items = planRefresh(
      [offeredOf(a), offeredOf(b), offeredOf(c)],
      [a, b, c],
      [
        { specId: 'c', flows: [flow('x')] },
        { specId: 'a', summary: 'A2.' },
        { specId: 'b', summary: 'B2.' },
        { specId: 'gone', summary: 'G.' },
      ],
      STAMP,
      marks,
    );
    expect(items.map((i) => [i.specId, i.outcome, i.why ?? i.reason ?? null])).toEqual([
      ['c', 'propose', 'flows'],
      ['a', 'refresh', null],
      ['b', 'propose', 'approved'],
      ['gone', 'skipped', 'missing'],
    ]);
  });
});

// run.startedAt is only a string in the report schema, and a hand-edited report must not put a non-date into a spec (Task 5)
describe('reviewDay', () => {
  it.each([
    ['a UTC time', '2026-12-06T09:00:00.000Z', '2026-12-06'],
    ['the last millisecond of a UTC day', '2026-12-06T23:59:59.999Z', '2026-12-06'],
    ['a time with no seconds', '2026-12-06T00:00Z', '2026-12-06'],
    ['a time at a positive offset, which is the day before in UTC', '2026-12-06T01:30:00+02:00', '2026-12-05'],
    ['a time at a negative offset, which is the day after in UTC', '2026-12-06T23:30:00-05:00', '2026-12-07'],
    ['a leap day', '2028-02-29T12:00:00Z', '2028-02-29'],
  ])('gives the UTC day of %s', (_name, text, day) => {
    expect(reviewDay(text)).toBe(day);
  });

  it.each([
    ['an empty string', ''],
    ['words', 'yesterday'],
    ['a date with no time', '2026-12-06'],
    ['a day that does not exist', '2026-02-30T10:00:00Z'],
    ['a leap day of a year that is not one', '2027-02-29T10:00:00Z'],
    ['an hour of 24', '2026-12-06T24:00:00Z'],
    ['a time with no zone', '2026-12-06T09:00:00'],
    ['a date with text after it', '2026-12-06T09:00:00Z; status: approved'],
    ['a date with a line break in it', '2026-12-06T09:00:00Z\nstatus: approved'],
    ['a number', '1765000000000'],
  ])('gives null for %s', (_name, text) => {
    expect(reviewDay(text)).toBeNull();
  });
});
