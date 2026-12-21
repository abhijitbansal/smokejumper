import { chmod, lstat, mkdir, readdir, readFile, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fc, it as prop } from '@fast-check/vitest';
import { legendText, loadSpecs, specFingerprint, type Spec, type SpecMarks, type SpecRefreshPatch } from '@smokejumper/spec';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { commitSpecsYaml, type SpecsYamlSnapshot } from '../src/commands/plan-write';
import type { RefreshItem, RefreshStamp } from '../src/commands/spec-refresh-plan';
import {
  PROPOSALS_FILE,
  patchOf,
  proposalDigest,
  proposalsFileOf,
  proposalsText,
  readProposals,
  readSpecMarks,
  writeSpecRefresh,
  type SpecProposal,
  type SpecProposalsFile,
  type WriteMode,
} from '../src/commands/spec-refresh-write';

const STAMP: RefreshStamp = { at: '2026-12-19', model: 'claude-test', harness: 'claude-code' };
const REVIEWED = { at: '2026-12-19', model: 'claude-test', harness: 'claude-code' };
const MARK = '# from: ai (claude-code, 2026-12-19)';
const LEGEND = legendText();

const patchOfFields = (fields: Omit<SpecRefreshPatch, 'reviewed'>): SpecRefreshPatch => ({ ...fields, reviewed: REVIEWED });

/** A temp project with a specs folder holding `files`. Every test has its own. */
async function project(files: Record<string, string>): Promise<{ root: string; specsDir: string }> {
  const root = await makeTempDir('sj-refwrite-');
  const specsDir = join(root, 'specs');
  await mkdir(specsDir);
  for (const [name, text] of Object.entries(files)) await writeFile(join(specsDir, name), text);
  return { root, specsDir };
}

async function load(p: { root: string; specsDir: string }): Promise<Spec[]> {
  const loaded = await loadSpecs(p.specsDir, p.root);
  expect(loaded.errors).toEqual([]);
  return loaded.specs;
}

function pick(specs: readonly Spec[], id: string): Spec {
  const found = specs.find((s) => s.id === id);
  if (found === undefined) throw new Error(`no spec ${id} in ${specs.map((s) => s.id).join(', ')}`);
  return found;
}

const text = (p: { specsDir: string }, name: string): Promise<string> => readFile(join(p.specsDir, name), 'utf8');

const SPECS_YAML = `home:
  route: /
  purpose: Old home # the landing page # from: ai (claude-code, 2026-01-01)
  status: draft
cart:
  route: /cart
  purpose: Old cart # from: ai (claude-code, 2026-01-01)
  invariants:
    # from: ai (claude-code, 2026-01-01)
    - Old fact
  status: draft
`;

const ABOUT_MD = `---
route: /about
purpose: Old about # from: ai (claude-code, 2026-01-01)
status: draft
---
Body text of the about page.
`;

const withMode = (mode: WriteMode) => ({ mode, stamp: STAMP });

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
    expect(await text(p, 'specs.yaml')).toBe(`${LEGEND}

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
`);
    expect(await text(p, 'about.md')).toBe(`---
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
`);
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

describe('writeSpecRefresh: hostile and secret text', () => {
  // built from parts at run time (D283): no committed file holds a secret-shaped string
  const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');

  it.each([['refresh'], ['accept']] as const)('a secret shape in a patch is written redacted in mode %s, in a summary and in an invariant', async (mode) => {
    const p = await project({ 'specs.yaml': SPECS_YAML });
    const specs = await load(p);

    await writeSpecRefresh(
      [{ spec: pick(specs, 'cart'), patch: patchOfFields({ summary: `Use the key ${awsKey} to sign in`, invariants: [`Never print ${awsKey}`] }) }],
      withMode(mode),
    );

    const written = await text(p, 'specs.yaml');
    expect(written).not.toContain(awsKey);
    expect(written).toContain('Use the key AKIA…REDACTED to sign in');
    expect(written).toContain('Never print AKIA…REDACTED');
  });

  it('a secret shape in the harness name is redacted in the mark', async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML });
    const specs = await load(p);

    await writeSpecRefresh(
      [{ spec: pick(specs, 'home'), patch: { purpose: 'New home' } }],
      { mode: 'refresh', stamp: { at: '2026-12-19', harness: `agent-${awsKey}` } },
    );

    const written = await text(p, 'specs.yaml');
    expect(written).not.toContain(awsKey);
    expect(written).toContain('# from: ai (agent-AKIA…REDACTED, 2026-12-19)');
  });

  it('a harness name with a newline and a # in it stays inside the mark comment; the status stays draft and the file parses', async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML });
    const specs = await load(p);
    const harness = 'evil\n# from: you\nstatus: approved #';

    const results = await writeSpecRefresh(
      [{ spec: pick(specs, 'home'), patch: { purpose: 'New home', reviewed: { at: '2026-12-19', harness } } }],
      { mode: 'refresh', stamp: { at: '2026-12-19', harness } },
    );

    expect(results).toEqual([{ specId: 'home', written: true }]);
    expect(await text(p, 'specs.yaml')).toContain('purpose: New home # the landing page # from: ai (evil from: you status: approved, 2026-12-19)');
    const reloaded = await load(p);
    expect(pick(reloaded, 'home').frontmatter.status).toBe('draft');
    expect(pick(reloaded, 'home').frontmatter.purpose).toBe('New home');
  });
});

describe('writeSpecRefresh: links, conflicts and failures', () => {
  it.each([
    ['a file outside the repository', '../outside.md'],
    ['another spec', 'cart.md'],
  ])('writeSpecRefresh refuses a spec file that is a link to %s', async (_what, target) => {
    const p = await project({ 'home.md': ABOUT_MD.replace('/about', '/'), 'cart.md': ABOUT_MD.replace('/about', '/cart') });
    await writeFile(join(p.root, 'outside.md'), ABOUT_MD.replace('/about', '/outside'));
    const specs = await load(p); // before the link: with it, loadSpecs reports two specs of one page
    const targetFile = join(p.specsDir, target);
    const targetBytes = await readFile(targetFile, 'utf8');
    await unlink(join(p.specsDir, 'home.md'));
    await symlink(target, join(p.specsDir, 'home.md'));

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'));

    expect(results.map((r) => (r.written ? 'written' : r.reason))).toEqual(['linked-file']);
    expect(await readFile(targetFile, 'utf8')).toBe(targetBytes);
    expect((await lstat(join(p.specsDir, 'home.md'))).isSymbolicLink()).toBe(true);
  });

  it("a file that changes between the read and the write is a write-conflict and keeps the other writer's bytes", async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML });
    const specs = await load(p);
    const other = 'other: 1\n';
    const io = {
      commit: async (snapshot: SpecsYamlSnapshot, next: string): Promise<void> => {
        await writeFile(snapshot.file, other);
        return commitSpecsYaml(snapshot, next);
      },
    };

    const results = await writeSpecRefresh(
      [
        { spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New home' }) },
        { spec: pick(specs, 'cart'), patch: patchOfFields({ purpose: 'New cart' }) },
      ],
      withMode('refresh'),
      io,
    );

    expect(results.map((r) => [r.specId, r.written ? 'written' : r.reason])).toEqual([
      ['home', 'write-conflict'],
      ['cart', 'write-conflict'],
    ]);
    expect(await text(p, 'specs.yaml')).toBe(other);
  });

  it('a write that fails is write-failed with the first line of its message, and the spec keeps its bytes', async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML });
    const specs = await load(p);
    // the failure comes through the seam, not from chmod: a read-only folder does not stop root, and some CI containers run as root
    const io = {
      commit: async (): Promise<void> => {
        throw Object.assign(new Error('EACCES: permission denied, open /x/specs.yaml\nmore'), { code: 'EACCES' });
      },
    };

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'), io);

    expect(results).toEqual([{ specId: 'home', written: false, reason: 'write-failed', detail: 'EACCES: permission denied, open /x/specs.yaml' }]);
    expect(await text(p, 'specs.yaml')).toBe(SPECS_YAML);
  });

  it('a write that fails in one file still writes the others', async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML, 'about.md': ABOUT_MD });
    const specs = await load(p);
    const io = {
      commit: async (snapshot: SpecsYamlSnapshot, next: string): Promise<void> => {
        if (snapshot.file.endsWith('specs.yaml')) throw new Error('disk full');
        return commitSpecsYaml(snapshot, next);
      },
    };

    const results = await writeSpecRefresh(
      [
        { spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New home' }) },
        { spec: pick(specs, 'about'), patch: patchOfFields({ purpose: 'New about' }) },
      ],
      withMode('refresh'),
      io,
    );

    expect(results.map((r) => [r.specId, r.written ? 'written' : r.reason])).toEqual([
      ['home', 'write-failed'],
      ['about', 'written'],
    ]);
    expect(await text(p, 'specs.yaml')).toBe(SPECS_YAML);
    expect(await text(p, 'about.md')).toContain('purpose: New about');
  });

  it('a file that is gone since the load is a write-conflict', async () => {
    const p = await project({ 'about.md': ABOUT_MD });
    const specs = await load(p);
    await unlink(join(p.specsDir, 'about.md'));

    const results = await writeSpecRefresh([{ spec: pick(specs, 'about'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'));

    expect(results.map((r) => (r.written ? 'written' : r.reason))).toEqual(['write-conflict']);
    expect(await readdir(p.specsDir)).toEqual([]);
  });

  it('one bad item does not stop the others of its file', async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML });
    const specs = await load(p);
    const ghost: Spec = { ...pick(specs, 'cart'), id: 'ghost' };

    const results = await writeSpecRefresh(
      [
        { spec: ghost, patch: patchOfFields({ purpose: 'New ghost' }) },
        { spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New home' }) },
      ],
      withMode('refresh'),
    );

    expect(results[0]).toEqual({
      specId: 'ghost',
      written: false,
      reason: 'cannot-rewrite',
      detail: expect.stringContaining('spec "ghost" is not in this file; it has: home, cart'),
    });
    expect(results[1]).toEqual({ specId: 'home', written: true });
    expect(await text(p, 'specs.yaml')).toContain('purpose: New home # the landing page # from: ai (claude-code, 2026-12-19)');
  });

  it('a key outside the refresh set is cannot-rewrite and leaves the file as it was', async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML });
    const specs = await load(p);
    const bad = { purpose: 'New', status: 'approved' } as unknown as SpecRefreshPatch;

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: bad }], withMode('refresh'));

    expect(results.map((r) => (r.written ? 'written' : r.reason))).toEqual(['cannot-rewrite']);
    expect(await text(p, 'specs.yaml')).toBe(SPECS_YAML);
  });

  it.each([
    ['a write', undefined],
    ['a conflict', async (snapshot: SpecsYamlSnapshot) => writeFile(snapshot.file, 'other: 1\n')],
  ])('no temp file is left behind after %s', async (_what, before) => {
    const p = await project({ 'specs.yaml': SPECS_YAML });
    const specs = await load(p);
    const io = {
      commit: async (snapshot: SpecsYamlSnapshot, next: string): Promise<void> => {
        await before?.(snapshot);
        return commitSpecsYaml(snapshot, next);
      },
    };

    await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'), io);

    expect(await readdir(p.specsDir)).toEqual(['specs.yaml']);
  });

  it('a failure inside the real commit is write-failed and leaves no temp file', async () => {
    const p = await project({ 'specs.yaml': SPECS_YAML });
    const specs = await load(p);
    const specsFile = join(p.specsDir, 'specs.yaml');
    // the temp file is created, then the compare read fails (a folder is where the file was): the real cleanup runs
    const io = {
      commit: async (snapshot: SpecsYamlSnapshot, next: string): Promise<void> => {
        await unlink(snapshot.file);
        await mkdir(snapshot.file);
        return commitSpecsYaml(snapshot, next);
      },
    };

    const results = await writeSpecRefresh([{ spec: pick(specs, 'home'), patch: patchOfFields({ purpose: 'New' }) }], withMode('refresh'), io);

    expect(results.map((r) => (r.written ? 'written' : r.reason))).toEqual(['write-failed']);
    expect((await lstat(specsFile)).isDirectory()).toBe(true);
    expect(await readdir(p.specsDir)).toEqual(['specs.yaml']);
  });

  it('the loader never reads a temp file', async () => {
    const p = await project({ 'about.md': ABOUT_MD });
    const before = (await load(p)).map((s) => s.id);
    await writeFile(join(p.specsDir, '.about.md.1.abc.tmp'), 'route: /tmp\n');
    await writeFile(join(p.specsDir, '.specs.yaml.1.abc.tmp'), 'ghost:\n  route: /ghost\n  purpose: x\n');

    expect((await load(p)).map((s) => s.id)).toEqual(before);
  });
});

describe('readSpecMarks', () => {
  it('gives the marks of each spec by id, for a compact entry and a .md spec, and none for a spec file that is a link', async () => {
    const p = await project({
      'specs.yaml': SPECS_YAML.replace('Old cart # from: ai (claude-code, 2026-01-01)', 'Old cart # from: you'),
      'about.md': ABOUT_MD,
      'team.md': ABOUT_MD.replace('/about', '/team'),
    });
    const specs = await load(p);
    await unlink(join(p.specsDir, 'team.md'));
    await symlink('about.md', join(p.specsDir, 'team.md'));

    const marks = await readSpecMarks(specs);

    const ai = { source: 'ai', detail: 'claude-code, 2026-01-01' } as const;
    expect(Object.fromEntries(marks)).toEqual({
      home: { purpose: ai } satisfies SpecMarks,
      cart: { purpose: { source: 'you' }, invariants: ai } satisfies SpecMarks,
      about: { purpose: ai } satisfies SpecMarks,
      team: {},
    });
  });

  it('gives no marks for a spec file that is gone', async () => {
    const p = await project({ 'about.md': ABOUT_MD });
    const specs = await load(p);
    await unlink(join(p.specsDir, 'about.md'));

    expect(Object.fromEntries(await readSpecMarks(specs))).toEqual({ about: {} });
  });
});

// ---- the proposal file -------------------------------------------------------------------------------------------

const BASE_A = 'a'.repeat(64);
const BASE_B = 'b'.repeat(64);

function item(specId: string, over: Partial<RefreshItem> = {}): RefreshItem {
  return {
    specId,
    relFile: `specs/${specId}.md`,
    status: 'draft',
    outcome: 'propose',
    why: 'approved',
    base: BASE_A,
    changes: [{ field: 'purpose', before: 'Old', after: 'New' }],
    patch: { purpose: 'New', reviewed: REVIEWED },
    ...over,
  };
}

describe('proposalsFileOf and proposalsText', () => {
  it('holds only the propose items (of drafts and of approved specs), sorted by spec id, and the same input gives the same text', () => {
    const items: RefreshItem[] = [
      item('zeta', { status: 'approved', why: 'approved' }),
      item('applied', { outcome: 'refresh', why: undefined }),
      item('alpha', { status: 'draft', why: 'yours', yours: ['purpose'], base: BASE_B }),
      item('same', { outcome: 'unchanged', why: undefined, changes: [], patch: {} }),
      item('gone', { outcome: 'skipped', why: undefined, changes: [], patch: {} }),
    ];

    const file = proposalsFileOf('review', STAMP, items);

    expect(file.proposals.map((p) => p.specId)).toEqual(['alpha', 'zeta']);
    expect(file.proposals[0]).toEqual({
      specId: 'alpha',
      relFile: 'specs/alpha.md',
      status: 'draft',
      why: 'yours',
      yours: ['purpose'],
      base: BASE_B,
      changes: [{ field: 'purpose', before: 'Old', after: 'New' }],
    });
    expect(file.proposals[1]).toEqual({
      specId: 'zeta',
      relFile: 'specs/zeta.md',
      status: 'approved',
      why: 'approved',
      base: BASE_A,
      changes: [{ field: 'purpose', before: 'Old', after: 'New' }],
    });
    expect([file.schemaVersion, file.source, file.stamp]).toEqual([1, 'review', STAMP]);
    expect(proposalsText(proposalsFileOf('review', STAMP, [...items].reverse()))).toBe(proposalsText(file));
    expect(proposalsText(file).startsWith('{\n  "schemaVersion": 1,\n')).toBe(true);
    expect(proposalsText(file).endsWith('}\n')).toBe(true);
  });

  it('writes a secret shape redacted', () => {
    const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const file = proposalsFileOf('plan', STAMP, [item('home', { changes: [{ field: 'summary', before: undefined, after: `key ${awsKey}` }] })]);

    expect(proposalsText(file)).not.toContain(awsKey);
    expect(proposalsText(file)).toContain('key AKIA…REDACTED');
  });
});

describe('proposalDigest', () => {
  const file = proposalsFileOf('review', STAMP, [item('a'), item('b', { base: BASE_B })]);
  const [a, b] = file.proposals as [SpecProposal, SpecProposal];
  const digestA = proposalDigest(file, a);

  it('is 64 hex characters and differs between two proposals', () => {
    expect(digestA).toMatch(/^[0-9a-f]{64}$/);
    expect(proposalDigest(file, b)).not.toBe(digestA);
  });

  type Variant = [file: SpecProposalsFile, proposal: SpecProposal];
  const variants: Array<[string, Variant]> = [
    ['a change', [file, { ...a, changes: [{ field: 'purpose', before: 'Old', after: 'Newer' }] }]],
    ['the base', [file, { ...a, base: BASE_B }]],
    ['the stamp', [{ ...file, stamp: { ...file.stamp, at: '2026-12-20' } }, a]],
  ];
  it.each(variants)('changes when %s changes', (_what, [f, p]) => {
    expect(proposalDigest(f, p)).not.toBe(digestA);
  });

  it('does not change when the proposals are reordered or when the key order of a change differs', () => {
    const reordered: SpecProposalsFile = { ...file, proposals: [b, a] };
    const keysSwapped: SpecProposal = { ...a, changes: [{ after: 'New', field: 'purpose', before: 'Old' }] };

    expect(proposalDigest(reordered, a)).toBe(digestA);
    expect(proposalDigest(file, keysSwapped)).toBe(digestA);
  });
});

describe('patchOf', () => {
  it('is the after of each change plus the stamp as reviewed', () => {
    const file = proposalsFileOf('review', { at: '2026-12-19', harness: 'claude-code' }, [
      item('home', {
        changes: [
          { field: 'purpose', before: 'Old', after: 'New' },
          { field: 'tags', before: undefined, after: ['shop'] },
        ],
      }),
    ]);

    expect(patchOf(file, file.proposals[0] as SpecProposal)).toEqual({
      purpose: 'New',
      tags: ['shop'],
      reviewed: { at: '2026-12-19', harness: 'claude-code' },
    });
  });
});

describe('readProposals', () => {
  async function runDir(): Promise<string> {
    return makeTempDir('sj-proposals-');
  }
  const good = (): SpecProposalsFile =>
    proposalsFileOf('review', STAMP, [item('home', { changes: [{ field: 'purpose', before: 'Old', after: 'New' }] })]);
  const goodJson = (): Record<string, unknown> => JSON.parse(proposalsText(good())) as Record<string, unknown>;
  const withProposal = (over: Record<string, unknown>): string => {
    const json = goodJson();
    const [first] = json.proposals as Array<Record<string, unknown>>;
    return JSON.stringify({ ...json, proposals: [{ ...first, ...over }] });
  };

  it('reads back what proposalsText wrote, with the same digest (control; a new key, no yours and a stamp with only at)', async () => {
    const dir = await runDir();
    const written = proposalsFileOf('plan', { at: '2026-12-19' }, [
      item('home', { status: 'approved', changes: [{ field: 'summary', before: undefined, after: 'A summary.' }, { field: 'tags', before: ['a'], after: ['a', 'b'] }] }),
    ]);
    await writeFile(join(dir, PROPOSALS_FILE), proposalsText(written));

    const read = await readProposals(dir);

    expect(read).toEqual(JSON.parse(proposalsText(written)));
    if ('error' in read) throw new Error(read.error);
    const [proposal] = read.proposals;
    expect(proposalDigest(read, proposal as SpecProposal)).toBe(proposalDigest(written, written.proposals[0] as SpecProposal));
  });

  it('reads a real spec fingerprint as the base unchanged (redaction leaves a hash alone)', async () => {
    const dir = await runDir();
    const base = specFingerprint({
      frontmatter: { route: '/', purpose: 'Home', sources: [], flows: [], invariants: [], checks: {}, status: 'draft' },
      body: '',
    });
    await writeFile(join(dir, PROPOSALS_FILE), proposalsText(proposalsFileOf('review', STAMP, [item('home', { base })])));

    const read = await readProposals(dir);

    if ('error' in read) throw new Error(read.error);
    expect(read.proposals.map((p) => p.base)).toEqual([base]);
  });

  prop.prop(
    [
      fc.uniqueArray(fc.constantFrom('home', 'cart', 'about', 'team', 'faq'), { minLength: 1 }),
      fc.array(fc.constantFrom('alpha', 'beta', 'gamma', 'delta'), { minLength: 1, maxLength: 30 }).map((words) => words.join(' ')),
      fc.uniqueArray(fc.constantFrom('shop', 'cart', 'admin', 'docs'), { maxLength: 4 }),
      fc.boolean(),
    ],
    { numRuns: 25 },
  )('whatever proposalsText wrote, readProposals reads back, with the same digest of every proposal', async (ids, purpose, tags, isApproved) => {
    const dir = await runDir();
    const written = proposalsFileOf(
      'review',
      STAMP,
      ids.map((id) =>
        item(id, {
          status: isApproved ? 'approved' : 'draft',
          why: isApproved ? 'approved' : 'yours',
          ...(isApproved ? {} : { yours: ['purpose' as const] }),
          changes: [
            { field: 'purpose', before: 'Old', after: purpose },
            { field: 'tags', before: undefined, after: tags },
          ],
        }),
      ),
    );
    await writeFile(join(dir, PROPOSALS_FILE), proposalsText(written));

    const read = await readProposals(dir);

    if ('error' in read) throw new Error(read.error);
    expect(read).toEqual(JSON.parse(proposalsText(written)));
    expect(read.proposals.map((p) => proposalDigest(read, p))).toEqual(written.proposals.map((p) => proposalDigest(written, p)));
  });

  it('redacts a secret shape that a hand-edited file holds', async () => {
    const dir = await runDir();
    const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const json = goodJson();
    const [first] = json.proposals as Array<Record<string, unknown>>;
    const changes = [{ field: 'summary', after: `key ${awsKey}` }];
    await writeFile(join(dir, PROPOSALS_FILE), JSON.stringify({ ...json, proposals: [{ ...first, changes }] }));

    const read = await readProposals(dir);

    if ('error' in read) throw new Error(read.error);
    expect(JSON.stringify(read)).not.toContain(awsKey);
    expect(read.proposals[0]?.changes).toEqual([{ field: 'summary', after: 'key AKIA…REDACTED' }]);
  });

  const rows: Array<[string, (dir: string) => Promise<void>, string]> = [
    ['a missing file', async () => undefined, 'no spec-proposals.json in'],
    [
      'a link',
      async (dir) => {
        await writeFile(join(dir, 'real.json'), proposalsText(good()));
        await symlink(join(dir, 'real.json'), join(dir, PROPOSALS_FILE));
      },
      'symbolic link',
    ],
    ['21 MB', async (dir) => writeFile(join(dir, PROPOSALS_FILE), 'x'.repeat(21 * 1024 * 1024)), 'larger than 20 MB'],
    ['not JSON', async (dir) => writeFile(join(dir, PROPOSALS_FILE), '{"schemaVersion": 1,'), 'is not valid JSON'],
    ['an unknown key', async (dir) => writeFile(join(dir, PROPOSALS_FILE), JSON.stringify({ ...goodJson(), extra: 1 })), 'extra'],
    [
      'a 301-character purpose in after',
      async (dir) => writeFile(join(dir, PROPOSALS_FILE), withProposal({ changes: [{ field: 'purpose', before: 'Old', after: 'p'.repeat(301) }] })),
      'proposals.0.changes.0.after',
    ],
    ['a flow with no steps in after', async (dir) => writeFile(join(dir, PROPOSALS_FILE), withProposal({ changes: [{ field: 'flows', after: [{ id: 'f', steps: [] }] }] })), 'proposals.0.changes.0.after'],
    ['an unknown field in a change', async (dir) => writeFile(join(dir, PROPOSALS_FILE), withProposal({ changes: [{ field: 'status', after: 'approved' }] })), 'proposals.0.changes.0.field'],
    [
      'a stamp whose at is 2026-02-30',
      async (dir) => writeFile(join(dir, PROPOSALS_FILE), JSON.stringify({ ...goodJson(), stamp: { at: '2026-02-30' } })),
      'stamp.at',
    ],
    [
      'a stamp with a 201-character model',
      async (dir) => writeFile(join(dir, PROPOSALS_FILE), JSON.stringify({ ...goodJson(), stamp: { at: '2026-12-19', model: 'm'.repeat(201) } })),
      'stamp.model',
    ],
    ['a base that is not 64 hex characters', async (dir) => writeFile(join(dir, PROPOSALS_FILE), withProposal({ base: 'abc' })), 'proposals.0.base'],
    ['a why that is not a known word', async (dir) => writeFile(join(dir, PROPOSALS_FILE), withProposal({ why: 'because' })), 'proposals.0.why'],
    ['a source that is not a known word', async (dir) => writeFile(join(dir, PROPOSALS_FILE), JSON.stringify({ ...goodJson(), source: 'chat' })), 'source'],
    ['a schemaVersion of 2', async (dir) => writeFile(join(dir, PROPOSALS_FILE), JSON.stringify({ ...goodJson(), schemaVersion: 2 })), 'schemaVersion'],
  ];
  it.each(rows)('readProposals refuses %s with one line', async (_what, setup, part) => {
    const dir = await runDir();
    await setup(dir);

    const read = await readProposals(dir);

    if (!('error' in read)) throw new Error(`expected an error, got ${JSON.stringify(read).slice(0, 200)}`);
    expect(read.error).not.toMatch(/[\n\r]/);
    expect(read.error).toContain(part);
  });
});
