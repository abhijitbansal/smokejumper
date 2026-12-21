import { chmod, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { specFingerprint, type Spec } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import { commitSpecsYaml, type SpecsYamlSnapshot } from '../src/commands/plan-write';
import { writeSpecRefresh } from '../src/commands/spec-refresh-write';
import { STAMP, MARK, LEGEND, patchOfFields, project, load, pick, text, SPECS_YAML, ABOUT_MD, withMode } from './spec-refresh-write-shared';

/** `specs.yaml` after the first test writes `home` and `cart` into it. */
const REFRESHED_SPECS_YAML = `${LEGEND}

home:
  route: /
  purpose: New home # the landing page # from: ai (claude-code, 2026-12-19)
  summary: The home page. ${MARK}
  status: draft
  reviewed:
    at: 2026-12-19
    model: claude-test
    harness: claude-code
cart:
  route: /cart
  purpose: Old cart # from: ai (claude-code, 2026-01-01)
  criticality: high ${MARK}
  invariants:
    # from: ai (claude-code, 2026-12-19)
    - New fact
  status: draft
  reviewed:
    at: 2026-12-19
    model: claude-test
    harness: claude-code
`;

/** `about.md` after the first test writes its purpose. */
const REFRESHED_ABOUT_MD = `---
${LEGEND}
route: /about
purpose: New about ${MARK}
status: draft
reviewed:
  at: 2026-12-19
  model: claude-test
  harness: claude-code
---
Body text of the about page.
`;

describe('writeSpecRefresh: what is written', () => {
  it('rewrites two entries of specs.yaml in one write and a .md spec beside them, one legend per file and a mark on each field set', async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML, 'about.md': ABOUT_MD });
    const specs = await load(p);
    const committed: string[] = [];
    const io = {
      commit: async (snapshot: SpecsYamlSnapshot, next: string): Promise<void> => {
        committed.push(snapshot.file);
        await commitSpecsYaml(snapshot, next);
      },
    };

    const results = await writeSpecRefresh(
      [
        { spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New home', summary: 'The home page.' }) },
        { spec: pick(specs, 'cart'), patch: patchOfFields({ invariants: ['New fact'], criticality: 'high' }) },
        { spec: pick(specs, 'about'), patch: patchOfFields({ purpose: 'New about' }) },
      ],
      withMode('refresh'),
      io,
    );

    expect(results).toEqual([
      { specId: 'home', written: true },
      { specId: 'cart', written: true },
      { specId: 'about', written: true },
    ]);
    expect(committed).toEqual([join(p.specsDir, 'specs.yaml'), join(p.specsDir, 'about.md')]);
    expect(await text(p, 'specs.yaml')).toBe(REFRESHED_SPECS_YAML);
    expect(await text(p, 'about.md')).toBe(REFRESHED_ABOUT_MD);
  });

  it('a second write of the same patch changes no byte (the legend and the marks are not doubled)', async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML, 'about.md': ABOUT_MD });
    const patches = (specs: Spec[]) => [
      { spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New home', summary: 'The home page.' }) },
      { spec: pick(specs, 'about'), patch: patchOfFields({ purpose: 'New about' }) },
    ];
    await writeSpecRefresh(patches(await load(p)), withMode('refresh'));
    const first = [await text(p, 'specs.yaml'), await text(p, 'about.md')];

    const results = await writeSpecRefresh(patches(await load(p)), withMode('refresh'));

    expect(results.map((r) => r.written)).toEqual([true, true]);
    expect([await text(p, 'specs.yaml'), await text(p, 'about.md')]).toEqual(first);
  });

  it('a regular spec file beside a linked one is written (control)', async () => {
    const p = await project({ 'home.md': ABOUT_MD.replace('/about', '/'), 'cart.md': ABOUT_MD.replace('/about', '/cart') });
    const specs = await load(p);
    await unlink(join(p.specsDir, 'home.md'));
    await writeFile(join(p.root, 'elsewhere.md'), ABOUT_MD.replace('/about', '/elsewhere'));
    await symlink(join(p.root, 'elsewhere.md'), join(p.specsDir, 'home.md'));

    const results = await writeSpecRefresh(
      [
        { spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) },
        { spec: pick(specs, 'cart'), patch: patchOfFields({ purpose: 'New' }) },
      ],
      withMode('refresh'),
    );

    expect(results.map((r) => [r.specId, r.written])).toEqual([
      ['home', false],
      ['cart', true],
    ]);
    expect(await text(p, 'cart.md')).toContain(`purpose: New ${MARK}`);
  });

  it('the rewritten file keeps the mode of the old one', async () => {
    const p = await project({ 'about.md': ABOUT_MD });
    const specs = await load(p);
    await chmod(join(p.specsDir, 'about.md'), 0o640);

    await writeSpecRefresh([{ spec: pick(specs, 'about'), patch: patchOfFields({ purpose: 'New about' }) }], withMode('refresh'));

    expect((await stat(join(p.specsDir, 'about.md'))).mode & 0o777).toBe(0o640);
    expect(await text(p, 'about.md')).toContain('purpose: New about');
  });
});

describe('writeSpecRefresh: whose field it is', () => {
  const YOURS = `home:
  route: /
  purpose: Home # from: you
  status: draft
`;

  it("a field marked as the user's between the plan and the write is not overwritten", async () => {
    const p = await project({ 'specs.yaml': YOURS.replace(' # from: you', ' # from: ai (claude-code, 2026-01-01)') });
    const specs = await load(p); // planned from a file whose purpose was still the tool's
    await writeFile(join(p.specsDir, 'specs.yaml'), YOURS); // the user marked it afterwards

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'));

    expect(results).toEqual([
      { specId: 'home', written: false, reason: 'marked-yours', detail: 'purpose is marked as yours, or has no mark; a refresh does not change it' },
    ]);
    expect(await text(p, 'specs.yaml')).toBe(YOURS);
  });

  it("a value the user added with no mark after the plan is the user's, though the spec the caller holds has no such key", async () => {
    const p = await project({ 'specs.yaml': 'home:\n  route: /\n  purpose: Home # from: ai (claude-code, 2026-01-01)\n  status: draft\n' });
    const specs = await load(p);
    expect(pick(specs, 'home').frontmatter.summary).toBeUndefined();
    const edited = 'home:\n  route: /\n  purpose: Home # from: ai (claude-code, 2026-01-01)\n  summary: Mine\n  status: draft\n';
    await writeFile(join(p.specsDir, 'specs.yaml'), edited);

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ summary: 'Theirs' }) }], withMode('refresh'));

    expect(results.map((r) => (r.written ? 'written' : r.reason))).toEqual(['marked-yours']);
    expect(await text(p, 'specs.yaml')).toBe(edited);
  });

  it('a key the spec does not have is nobody\'s, so a refresh adds it', async () => {
    const p = await project({ 'specs.yaml': YOURS });
    const specs = await load(p);

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ summary: 'New' }) }], withMode('refresh'));

    expect(results).toEqual([{ specId: 'home', written: true }]);
    expect(await text(p, 'specs.yaml')).toContain(`summary: New ${MARK}`);
  });

  it("the same patch in mode accept is written, and the field stays marked as the user's", async () => {
    const p = await project({ 'specs.yaml': YOURS });
    const specs = await load(p);

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('accept'));

    expect(results).toEqual([{ specId: 'home', written: true }]);
    expect(await text(p, 'specs.yaml')).toContain('purpose: New # from: you (accepted an AI proposal, 2026-12-19)');
  });

  it('an accepted change of a field with no mark is marked from: ai with the word accepted', async () => {
    const p = await project({ 'specs.yaml': 'home:\n  route: /\n  purpose: Home\n  status: draft\n' });
    const specs = await load(p);

    await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New', tags: ['shop'] }) }], withMode('accept'));

    const written = await text(p, 'specs.yaml');
    expect(written).toContain('purpose: New # from: ai (claude-code, 2026-12-19, accepted)');
    expect(written).toContain('tags:\n    # from: ai (claude-code, 2026-12-19, accepted)\n    - shop');
  });

  it('a comment of the user on a rewritten line stays in front of the mark', async () => {
    const p = await project({ 'specs.yaml': 'home:\n  route: /\n  purpose: Home # the landing page\n  status: draft\n' });
    const specs = await load(p);

    await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('accept'));

    expect(await text(p, 'specs.yaml')).toBe(`${LEGEND}

home:
  route: /
  purpose: New # the landing page # from: ai (claude-code, 2026-12-19, accepted)
  status: draft
  reviewed:
    at: 2026-12-19
    model: claude-test
    harness: claude-code
`);
  });

  it.each([
    ['refresh', 'purpose: New # from: ai (' + 'h'.repeat(50) + ', 2026-12-19)'],
    ['accept', 'purpose: New # from: ai (' + 'h'.repeat(50) + ', 2026-12-19, accepted)'],
  ] as const)('a 100-character harness name keeps the date (and the word accepted) in the mark in mode %s', async (mode, line) => {
    const p = await project({ 'specs.yaml': 'home:\n  route: /\n  purpose: Home # from: ai (claude-code, 2026-01-01)\n  status: draft\n' });
    const specs = await load(p);
    const harness = 'h'.repeat(100);

    const results = await writeSpecRefresh(
      [{ spec: pick(specs, 'home'), patch: { purpose: 'New', reviewed: { at: '2026-12-19', harness } } }],
      { mode, stamp: { at: '2026-12-19', harness } },
    );

    expect(results).toEqual([{ specId: 'home', written: true }]);
    expect(await text(p, 'specs.yaml')).toContain(line);
  });

  it('a removed key (an empty list) gets no mark and does not fail the write', async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML });
    const specs = await load(p);

    const results = await writeSpecRefresh([{ spec: pick(specs, 'cart'), patch: patchOfFields({ invariants: [] }) }], withMode('refresh'));

    expect(results).toEqual([{ specId: 'cart', written: true }]);
    const reloaded = pick(await load(p), 'cart');
    expect(reloaded.frontmatter.invariants).toEqual([]);
  });
});

describe('writeSpecRefresh: what a refresh may write at all (the choke point holds the rules of planRefresh)', () => {
  const DRAFT = 'home:\n  route: /\n  purpose: Home # from: ai (claude-code, 2026-01-01)\n  status: draft\n';
  const FLOWS = [{ id: 'delete', steps: ['Click "Delete account"'] }];

  it('a patch that sets flows is refused in mode refresh and writes no byte, and the same patch in mode accept is written (control)', async () => {
    const p = await project({ 'specs.yaml': DRAFT });
    const specs = await load(p);

    const refused = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New', flows: FLOWS }) }], withMode('refresh'));

    expect(refused.map((r) => (r.written ? 'written' : r.reason))).toEqual(['needs-yes']);
    expect(await text(p, 'specs.yaml')).toBe(DRAFT);

    const accepted = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New', flows: FLOWS }) }], withMode('accept'));

    expect(accepted).toEqual([{ specId: 'home', written: true }]);
    expect(pick(await load(p), 'home').frontmatter.flows).toEqual(FLOWS);
  });

  it('an empty flows list is a set of flows too: it is refused in mode refresh', async () => {
    const p = await project({ 'specs.yaml': DRAFT });
    const specs = await load(p);

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ flows: [] }) }], withMode('refresh'));

    expect(results.map((r) => (r.written ? 'written' : r.reason))).toEqual(['needs-yes']);
    expect(await text(p, 'specs.yaml')).toBe(DRAFT);
  });

  it('a spec approved between the plan and the write is not refreshed, though its mark still says ai; in mode accept it is written (control)', async () => {
    const p = await project({ 'specs.yaml': DRAFT });
    const specs = await load(p); // planned while it was a draft
    const approved = DRAFT.replace('status: draft', 'status: approved');
    await writeFile(join(p.specsDir, 'specs.yaml'), approved);

    const refused = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'));

    expect(refused.map((r) => (r.written ? 'written' : r.reason))).toEqual(['needs-yes']);
    expect(await text(p, 'specs.yaml')).toBe(approved);

    const [approvedSpec] = (await load(p)).filter((s) => s.id === 'home');
    const accepted = await writeSpecRefresh(
      [{ spec: approvedSpec as Spec, patch: patchOfFields({ purpose: 'New' }) }],
      withMode('accept'),
    );

    expect(accepted).toEqual([{ specId: 'home', written: true }]);
    expect(await text(p, 'specs.yaml')).toContain('purpose: New # from: ai (claude-code, 2026-12-19, accepted)');
    expect(pick(await load(p), 'home').frontmatter.status).toBe('approved');
  });

  it('a spec approved in a .md file between the plan and the write is not refreshed', async () => {
    const p = await project({ 'about.md': ABOUT_MD });
    const specs = await load(p);
    const approved = ABOUT_MD.replace('status: draft', 'status: approved');
    await writeFile(join(p.specsDir, 'about.md'), approved);

    const results = await writeSpecRefresh([{ spec: pick(specs, 'about'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'));

    expect(results.map((r) => (r.written ? 'written' : r.reason))).toEqual(['needs-yes']);
    expect(await text(p, 'about.md')).toBe(approved);
  });

  // D357 (N5, N2): the plan sends a signed-in page and a kept mask to the proposals; the writer holds both rules too, as it holds flows, status and marks
  describe('a page read signed in, and a kept mask (D357)', () => {
    const AWS_KEY = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const MASKED = 'AKIA…REDACTED';
    const WITH_AUTH = DRAFT.replace('  status: draft', '  auth: user\n  status: draft');
    const LEAKY = `home:\n  route: /\n  purpose: Home # from: ai (claude-code, 2026-01-01)\n  invariants:\n    # from: ai (claude-code, 2026-01-01)\n    - Never print ${AWS_KEY}\n    - Total equals the sum\n  status: draft\n`;
    const outcome = (results: Awaited<ReturnType<typeof writeSpecRefresh>>) => results.map((r) => (r.written ? 'written' : r.reason));

    it('a spec with auth is refused in mode refresh and keeps its bytes, and the same patch in mode accept is written (control)', async () => {
      const p = await project({ 'specs.yaml': WITH_AUTH });
      const specs = await load(p);

      const refused = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'The orders of Ada' }) }], withMode('refresh'));

      expect(outcome(refused)).toEqual(['needs-yes']);
      expect(refused[0]).toMatchObject({ detail: expect.stringContaining('read signed in') });
      expect(await text(p, 'specs.yaml')).toBe(WITH_AUTH);

      const accepted = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'The orders of Ada' }) }], withMode('accept'));

      expect(accepted).toEqual([{ specId: 'home', written: true }]);
      expect(pick(await load(p), 'home').frontmatter.purpose).toBe('The orders of Ada');
    });

    it('a spec that got auth between the plan and the write is refused as a spec that signs in, whatever the spec the caller holds', async () => {
      const p = await project({ 'specs.yaml': DRAFT });
      const specs = await load(p); // planned with no auth
      await writeFile(join(p.specsDir, 'specs.yaml'), WITH_AUTH);

      const refused = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'));

      expect(outcome(refused)).toEqual(['needs-yes']);
      expect(await text(p, 'specs.yaml')).toBe(WITH_AUTH);
    });

    it('a draft with no auth is refused when the caller says the page was read signed in, and written when it does not (control)', async () => {
      const p = await project({ 'specs.yaml': DRAFT });
      const specs = await load(p);
      const patch = patchOfFields({ purpose: 'The orders of Ada' });

      const refused = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch }], { mode: 'refresh', stamp: STAMP, signedIn: true });

      expect(outcome(refused)).toEqual(['needs-yes']);
      expect(refused[0]).toMatchObject({ detail: expect.stringContaining('signed in') });
      expect(await text(p, 'specs.yaml')).toBe(DRAFT);

      const written = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch }], { mode: 'refresh', stamp: STAMP, signedIn: false });

      expect(written).toEqual([{ specId: 'home', written: true }]);
      expect(pick(await load(p), 'home').frontmatter.purpose).toBe('The orders of Ada');
    });

    it('a signed-in page does not stop the write of a yes: mode accept writes with signedIn set', async () => {
      const p = await project({ 'specs.yaml': DRAFT });
      const specs = await load(p);

      const accepted = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'The orders of Ada' }) }], { mode: 'accept', stamp: STAMP, signedIn: true });

      expect(accepted).toEqual([{ specId: 'home', written: true }]);
    });

    it('a patch that keeps a mask beside a change is refused in mode refresh, and written in mode accept (control)', async () => {
      const p = await project({ 'specs.yaml': LEAKY });
      const specs = await load(p);
      const patch = patchOfFields({ invariants: [`Never print ${MASKED}`, 'Total equals the sum', 'New rule'] });

      const refused = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch }], withMode('refresh'));

      expect(outcome(refused)).toEqual(['needs-yes']);
      expect(refused[0]).toMatchObject({ detail: expect.stringContaining('mask') });
      expect(await text(p, 'specs.yaml')).toBe(LEAKY);

      expect(await writeSpecRefresh([{ spec: pick(specs, 'home'), patch }], withMode('accept'))).toEqual([{ specId: 'home', written: true }]);
    });

    it('the mask is judged on the redacted patch: a real key in the patch would be written as a mask, so it is refused too', async () => {
      const p = await project({ 'specs.yaml': LEAKY });
      const specs = await load(p);

      const refused = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ invariants: [`Never print ${AWS_KEY}`, 'New rule'] }) }], withMode('refresh'));

      expect(outcome(refused)).toEqual(['needs-yes']);
      expect(await text(p, 'specs.yaml')).toBe(LEAKY);
    });

    it('a patch of a spec that holds a secret and keeps no mask is written (control)', async () => {
      const p = await project({ 'specs.yaml': LEAKY });
      const specs = await load(p);

      const written = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ invariants: ['Total equals the sum', 'New rule'] }) }], withMode('refresh'));

      expect(written).toEqual([{ specId: 'home', written: true }]);
      expect(pick(await load(p), 'home').frontmatter.invariants).toEqual(['Total equals the sum', 'New rule']);
    });
  });

  it.each(['refresh', 'accept'] as const)('a spec whose fields changed since the plan is a write-conflict in mode %s', async (mode) => {
    const p = await project({ 'specs.yaml': DRAFT });
    const specs = await load(p);
    const edited = DRAFT.replace('  status: draft', '  tags:\n    - mine\n  status: draft');
    await writeFile(join(p.specsDir, 'specs.yaml'), edited); // a field the patch does not set, so the marks do not see it

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode(mode));

    expect(results.map((r) => (r.written ? 'written' : r.reason))).toEqual(['write-conflict']);
    expect(await text(p, 'specs.yaml')).toBe(edited);
  });

  it('an edit of a comment only, since the plan, is not a conflict (the fingerprint ignores comments; control)', async () => {
    const p = await project({ 'specs.yaml': DRAFT });
    const specs = await load(p);
    await writeFile(join(p.specsDir, 'specs.yaml'), DRAFT.replace('  route: /', '  route: / # the landing page'));

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'));

    expect(results).toEqual([{ specId: 'home', written: true }]);
  });

  it.each(['refresh', 'accept'] as const)('an item whose base is not the spec in the file is a write-conflict in mode %s, and one whose base is, is written', async (mode) => {
    const p = await project({ 'specs.yaml': DRAFT });
    const specs = await load(p);
    const home = pick(specs, 'home');

    const stale = await writeSpecRefresh([{ spec: home, patch: patchOfFields({ purpose: 'New' }), base: 'a'.repeat(64) }], withMode(mode));

    expect(stale.map((r) => (r.written ? 'written' : r.reason))).toEqual(['write-conflict']);
    expect(await text(p, 'specs.yaml')).toBe(DRAFT);

    const fresh = await writeSpecRefresh([{ spec: home, patch: patchOfFields({ purpose: 'New' }), base: specFingerprint(home) }], withMode(mode));

    expect(fresh).toEqual([{ specId: 'home', written: true }]);
  });

  it('a file that no longer parses is refused in mode refresh', async () => {
    const p = await project({ 'specs.yaml': DRAFT });
    const specs = await load(p);
    const broken = 'home:\n  route: /\n  purpose: [unclosed\n';
    await writeFile(join(p.specsDir, 'specs.yaml'), broken);

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'));

    expect(results.map((r) => (r.written ? 'written' : r.reason))).toEqual(['write-conflict']);
    expect(await text(p, 'specs.yaml')).toBe(broken);
  });
});
