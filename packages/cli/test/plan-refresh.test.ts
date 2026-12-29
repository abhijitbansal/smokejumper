import { mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadSpecs, type Spec } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { CONFIG, PACKED_AT, PACKED_DAY, TODAY, YAML_REL, LEGEND, SPECS_YAML, CONTACT_MD, project, refreshPackOf, refreshProject, draftProject, ingest, plan, answerOf, read, readOptional, sameText, specIds, proposalsOf, showWith, type Fixture } from './plan-refresh-shared';

afterEach(() => {
  vi.useRealTimers();
});

describe('plan --refresh flags', () => {
  it.each([
    [['--refresh', '--pack'], '--refresh already writes a pack'],
    [['--refresh', '--all'], '--all'],
    [['--refresh', '--ingest', 'a.json'], '--ingest'],
    [['--refresh', '--format', 'md'], '--format'],
    [['--refresh', '--routes-file', 'r.txt'], '--routes-file'],
  ])('plan %j exits 2 and names %s', async (args, named) => {
    // no config in this folder: the flag checks come before anything is read
    const cwd = await makeTempDir('sj-plan-refresh-flags-');

    const r = await plan(cwd, args);

    expect(r.code).toBe(2);
    expect(r.stderr).toContain(named);
    expect(r.stderr).not.toContain('smokejumper.config');
    expect(r.stdout).toBe('');
  });

  it('plan --refresh /nope exits 2 when no spec covers the route, before it asks the site anything', async () => {
    const f = await project();

    const r = await plan(f.cwd, ['--refresh', '/nope']);

    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: no spec covers /nope; draft one with plan --pack\n');
  });

  it('plan --refresh names the route as typed, with a credential in it redacted', async () => {
    const f = await project();

    const r = await plan(f.cwd, ['--refresh', '/cart;jsessionid=secretvalue']);

    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: no spec covers /cart;jsessionid=REDACTED; draft one with plan --pack\n');
  });

  it('plan --refresh /pricing is past the route check: a spec covers it (control for the line above)', async () => {
    const f = await project();

    const r = await plan(f.cwd, ['--refresh', '/pricing']);

    // the site at 127.0.0.1:1 is not there, which is the next thing the command asks
    expect(r.stderr).not.toContain('no spec covers');
    expect(r.stderr).toContain('cannot reach');
  });

  it('plan --refresh takes the route of a dynamic spec as the spec writes it, and a pattern no spec has covers nothing (control)', async () => {
    const f = await project();
    await writeFile(join(f.specsDir, 'product.md'), '---\nroute: /products/[id]\nurl: /products/1\npurpose: A product.\nstatus: draft\n---\n');

    const covered = await plan(f.cwd, ['--refresh', '/products/[id]']);
    const uncovered = await plan(f.cwd, ['--refresh', '/orders/[id]']);

    expect(covered.stderr).not.toContain('no spec covers');
    expect(covered.stderr).toContain('cannot reach');
    expect(uncovered.code).toBe(2);
    expect(uncovered.stderr).toBe('error: no spec covers /orders/[id]; draft one with plan --pack\n');
  });

  it('plan --refresh rejects a run name that breaks the rule, as --pack does', async () => {
    const f = await project();

    const r = await plan(f.cwd, ['--refresh', '--run-id', '../x']);

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('--run-id "../x"');
  });

  it('plan --refresh reads SMOKEJUMPER_RUN_ID as --pack does, and the flag wins over it', async () => {
    const f = await project();

    const bad = await plan(f.cwd, ['--refresh'], { SMOKEJUMPER_RUN_ID: '../x' });
    const overridden = await plan(f.cwd, ['--refresh', '--run-id', '../y'], { SMOKEJUMPER_RUN_ID: 'fine' });

    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain('SMOKEJUMPER_RUN_ID "../x"');
    expect(overridden.stderr).toContain('--run-id "../y"');
  });

  it('plan --tag without --refresh exits 2, before anything is read', async () => {
    // no config in this folder: the flag check comes before anything is read
    const cwd = await makeTempDir('sj-plan-tag-flags-');

    const r = await plan(cwd, ['/pricing', '--tag', 'shop']);

    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: --tag only applies together with --refresh\n' });
  });

  describe('plan --refresh --tag (D334)', () => {
    const tagged = async (): Promise<Fixture> => {
      const f = await project();
      await writeFile(f.yamlPath, SPECS_YAML.replace('  status: draft\nabout:', '  tags: [shop]\n  status: draft\nabout:'));
      await writeFile(f.mdPath, CONTACT_MD.replace('status: approved', 'tags: [support]\nstatus: approved'));
      return f;
    };

    it('exits 2 for a tag no spec carries, naming the tags in use, before it asks the site anything', async () => {
      const f = await tagged();

      const r = await plan(f.cwd, ['--refresh', '--tag', 'nope']);

      expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: --tag "nope" matches no spec. Tags in use: shop, support\n' });
    });

    it('exits 2 for a route and a tag that each match a spec and together none', async () => {
      const f = await tagged();

      const r = await plan(f.cwd, ['--refresh', '/pricing', '--tag', 'support']);

      expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: the routes and --tag "support" select no spec together\n' });
    });

    it('is past the selection when the tag and the route meet in a spec (control for the two lines above)', async () => {
      const f = await tagged();

      const r = await plan(f.cwd, ['--refresh', '/pricing', '--tag', 'shop']);

      // the site at 127.0.0.1:1 is not there, which is the next thing the command asks
      expect(r.stderr).toContain('cannot reach');
    });
  });

  it('plan --refresh in a project with no spec says so and exits 0 without visiting anything', async () => {
    const cwd = await makeTempDir('sj-plan-refresh-empty-');
    await writeFile(join(cwd, 'smokejumper.config.yaml'), CONFIG);

    const r = await plan(cwd, ['--refresh']);

    expect(r).toEqual({ code: 0, stdout: '', stderr: 'plan --refresh: no spec to refresh; draft specs with plan --pack\n' });
  });
});

describe('plan --ingest of a refresh pack', () => {
  it('rewrites a draft in place, proposes for an approved spec and writes no new spec', async () => {
    const f = await refreshProject();
    const idsBefore = await specIds(f);
    const contactBefore = await sameText([f.mdPath]);

    const r = await ingest(f, answerOf([{ specId: 'pricing', summary: 'The pricing page lists the plans.' }, { specId: 'contact', purpose: 'How to reach the support team' }]));

    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(
      [
        `spec pricing: refreshed summary (draft, ${YAML_REL})`,
        `spec contact: proposal for an approved spec (purpose); ${showWith(f)}`,
        `1 spec file changed in your repository: ${YAML_REL}`,
        '',
      ].join('\n'),
    );
    expect(await specIds(f)).toEqual(idsBefore);
    expect(await readdir(f.specsDir)).toEqual(['contact.md', 'specs.yaml']);
    expect(await sameText([f.mdPath])).toEqual(contactBefore);
    const pricing = (await loadSpecs(f.specsDir, f.cwd)).specs.find((s) => s.id === 'pricing') as Spec;
    expect([pricing.frontmatter.summary, pricing.frontmatter.status]).toEqual(['The pricing page lists the plans.', 'draft']);
    expect(await read(f.yamlPath)).toContain(LEGEND);
    const file = await proposalsOf(f);
    expect(file.source).toBe('plan');
    expect(file.proposals).toEqual([
      expect.objectContaining({ specId: 'contact', status: 'approved', why: 'approved', changes: [{ field: 'purpose', before: 'How to reach us', after: 'How to reach the support team' }] }),
    ]);
  });

  it('stamps reviewed with the day the pack was written, not the day of the ingest', async () => {
    const f = await refreshProject();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(TODAY);

    const r = await ingest(f, answerOf([{ specId: 'pricing', summary: 'A summary.' }]));

    expect(r.code).toBe(0);
    expect(await read(f.yamlPath)).toContain(`  reviewed:\n    at: ${PACKED_DAY}\n    model: claude-haiku-5-5\n    harness: claude-code\n`);
    expect(await proposalsOf(f)).toMatchObject({ stamp: { at: PACKED_DAY, model: 'claude-haiku-5-5', harness: 'claude-code' } });
  });

  it('proposes for a draft field marked from: you and writes the tool fields of another draft', async () => {
    const f = await refreshProject();
    const aboutBefore = (await read(f.yamlPath)).includes('purpose: Who we are');

    const r = await ingest(f, answerOf([{ specId: 'about', purpose: 'About our company' }, { specId: 'pricing', purpose: 'Show the plans and what they cost' }]));

    expect(r.code).toBe(0);
    expect(aboutBefore).toBe(true);
    expect(r.stderr).toBe(
      [
        `spec about: proposal (purpose): purpose is marked as yours (# from: you, or no mark); ${showWith(f)}`,
        `spec pricing: refreshed purpose (draft, ${YAML_REL})`,
        `1 spec file changed in your repository: ${YAML_REL}`,
        '',
      ].join('\n'),
    );
    const text = await read(f.yamlPath);
    expect(text).toContain('purpose: Who we are');
    expect(text).toContain('purpose: Show the plans and what they cost # from: ai (claude-code, 2026-12-19)');
    expect((await proposalsOf(f)).proposals).toEqual([expect.objectContaining({ specId: 'about', why: 'yours', yours: ['purpose'] })]);
  });

  it('proposes a flow change of a draft and keeps its bytes', async () => {
    const f = await refreshProject();
    const before = await sameText([f.yamlPath]);

    const r = await ingest(f, answerOf([{ specId: 'pricing', flows: [{ id: 'buy', steps: ['Click Delete account'] }] }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec pricing: proposal (flows): it changes the flows, and a flow change always needs your yes; ${showWith(f)}\n`);
    expect(await sameText([f.yamlPath])).toEqual(before);
  });

  it('writes an empty spec-proposals.json for an answer with no update, and says nothing', async () => {
    const f = await refreshProject();
    const before = await sameText([f.yamlPath, f.mdPath]);

    const r = await ingest(f, answerOf([]));

    expect(r).toEqual({ code: 0, stdout: '', stderr: '' });
    expect((await proposalsOf(f)).proposals).toEqual([]);
    expect(await sameText([f.yamlPath, f.mdPath])).toEqual(before);
  });

  it('does not overwrite a spec edited after the pack, and says to build the pack again', async () => {
    const f = await refreshProject();
    const edited = SPECS_YAML.replace('Show the plans and their prices', 'Show the plans, edited by hand');
    await writeFile(f.yamlPath, edited);

    const r = await ingest(f, answerOf([{ specId: 'pricing', summary: 'A summary of the old spec' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe('spec pricing: not refreshed: the spec changed since the pack was built; run npx smokejumper plan --refresh again\n');
    expect(await read(f.yamlPath)).toBe(edited);
  });

  it('writes a secret shape redacted: in a summary and an invariant of a draft, and in the proposal of an approved spec', async () => {
    // built from parts at run time (D283): no committed file holds a secret-shaped string
    const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const f = await refreshProject();

    const r = await ingest(
      f,
      answerOf([
        { specId: 'pricing', summary: `Use the key ${awsKey} to sign in`, invariants: [`The page never shows ${awsKey}`] },
        { specId: 'contact', purpose: `Ask for ${awsKey}`, invariants: [`Never show ${awsKey}`] },
      ]),
    );

    expect(r.code).toBe(0);
    const texts = [await read(f.yamlPath), await read(join(f.runDir, 'spec-proposals.json')), r.stderr];
    for (const text of texts) expect(text).not.toContain(awsKey);
    expect(texts[0]).toContain('Use the key AKIA…REDACTED to sign in');
    expect(texts[0]).toContain('The page never shows AKIA…REDACTED');
    expect(texts[1]).toContain('Ask for AKIA…REDACTED');
    expect(texts[1]).toContain('Never show AKIA…REDACTED');
  });

  // redaction lengthens "?key=1" by 7 characters ("?key=REDACTED"), so the limits apply to the text as it is stored
  it('checks the limits on the redacted text: a purpose of 300 characters that redaction makes longer is refused, and 300 without a secret is not', async () => {
    const f = await refreshProject();
    const before = await sameText([f.yamlPath, f.mdPath]);
    const longer = `${'x'.repeat(293)} ?key=1`;
    expect(longer).toHaveLength(300);

    const refused = await ingest(f, answerOf([{ specId: 'about', purpose: longer }]));

    expect(refused.code).toBe(2);
    expect(refused.stderr).toMatch(/^error: .*answer\.json is not a valid plan answer:\n {2}specUpdates\[0\]\.purpose: /);
    expect(await sameText([f.yamlPath, f.mdPath])).toEqual(before);

    const control = await ingest(f, answerOf([{ specId: 'about', purpose: 'x'.repeat(300) }]));

    expect(control.code).toBe(0);
    expect(control.stderr).toContain('spec about: proposal (purpose)');
  });

  it('exits 2 and writes nothing when an update names a spec the pack did not offer', async () => {
    const f = await refreshProject();
    const files = [f.yamlPath, f.mdPath, join(f.runDir, 'spec-proposals.json')];
    const before = await sameText(files);

    const r = await ingest(f, answerOf([{ specId: 'pricing', summary: 'Fine.' }, { specId: 'ghost', summary: 'No such spec.' }]));

    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: ${f.answerPath} is not a valid plan answer:\n  specUpdates[1].specId: "ghost" is not a spec this pack offers (it offers: about, contact, pricing)\n`);
    expect(await sameText(files)).toEqual(before);
  });

  it('exits 2 for an answer with drafts, naming the unknown key, and writes nothing', async () => {
    const f = await refreshProject();
    const before = await sameText([f.yamlPath, f.mdPath]);

    const r = await ingest(f, { drafter: {}, specUpdates: [], drafts: [{ route: '/pricing', purpose: 'A draft.' }] });

    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: ${f.answerPath} is not a valid plan answer:\n  drafts: unknown key\n`);
    expect(await sameText([f.yamlPath, f.mdPath])).toEqual(before);
    expect(await readdir(f.specsDir)).toEqual(['contact.md', 'specs.yaml']);
  });

  it('exits 2 for an answer of a draft pack with specUpdates, naming the unknown key, and writes nothing', async () => {
    const f = await draftProject();
    const before = await sameText([f.yamlPath, f.mdPath]);

    const r = await ingest(f, { drafter: {}, drafts: [], specUpdates: [{ specId: 'pricing', summary: 'S' }] });

    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: ${f.answerPath} is not a valid plan answer:\n  specUpdates: unknown key\n`);
    expect(await sameText([f.yamlPath, f.mdPath])).toEqual(before);
  });

  it('refuses the pack of another project, as the draft ingest does, and writes nothing', async () => {
    const f = await refreshProject({ configPath: '/elsewhere/app/smokejumper.config.yaml' });
    const before = await sameText([f.yamlPath, f.mdPath]);

    const r = await ingest(f, answerOf([{ specId: 'pricing', summary: 'Text for the wrong project' }]));

    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: this pack was built for /elsewhere/app/smokejumper.config.yaml; the current project is ${join(f.cwd, 'smokejumper.config.yaml')}\n`);
    expect(await sameText([f.yamlPath, f.mdPath])).toEqual(before);
    expect(await readOptional(join(f.runDir, 'spec-proposals.json'))).toBeNull();
  });

  it('refuses the pack of another specs folder and writes nothing', async () => {
    const f = await refreshProject({ specsDir: '/elsewhere/app/specs' });
    const before = await sameText([f.yamlPath]);

    const r = await ingest(f, answerOf([{ specId: 'pricing', summary: 'S' }]));

    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: this pack was built for the specs folder /elsewhere/app/specs; the current project writes to ${f.specsDir}\n`);
    expect(await sameText([f.yamlPath])).toEqual(before);
  });

  it('writes spec-proposals.json in the run folder the pack is in, never in the run directory the pack names', async () => {
    const f = await refreshProject();
    const elsewhere = await makeTempDir('sj-plan-refresh-elsewhere-');
    await writeFile(f.packPath, JSON.stringify(await refreshPackOf(f, { runDir: elsewhere })));

    const r = await ingest(f, answerOf([{ specId: 'contact', purpose: 'A new purpose' }]));

    expect(r.code).toBe(0);
    expect(await readdir(elsewhere)).toEqual([]);
    expect((await proposalsOf(f)).proposals).toHaveLength(1);
    expect(r.stderr).toContain(showWith(f));
  });

  it('exits 2 and writes no spec when spec-proposals.json is a folder', async () => {
    const f = await refreshProject();
    await mkdir(join(f.runDir, 'spec-proposals.json'));
    const before = await sameText([f.yamlPath]);

    const r = await ingest(f, answerOf([{ specId: 'pricing', summary: 'A summary.' }]));

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('is a folder; smokejumper cannot replace it with a file');
    expect(await sameText([f.yamlPath])).toEqual(before);
  });

  it('exits 2 with --format, because a refresh writes no new spec', async () => {
    const f = await refreshProject();

    const r = await ingest(f, answerOf([]), ['--format', 'md']);

    expect(r.code).toBe(2);
    expect(r.stderr).toBe('error: --format cannot be used with a refresh pack: a refresh rewrites specs that exist and writes no new one\n');
  });

  it('an old pack with no kind is still a draft pack: it drafts a spec and needs no packedAt (control)', async () => {
    const f = await draftProject();

    const r = await ingest(f, { drafter: { harness: 'claude-code' }, drafts: [{ route: '/new', purpose: 'A new page.', flows: [], invariants: [] }] });

    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`drafted new in ${YAML_REL} (/new)\n`);
    expect(await specIds(f)).toEqual(['about', 'contact', 'new', 'pricing']);
  });

  describe('a pack.json that is not valid', () => {
    it.each([
      ['packedAt: "yesterday"', { packedAt: 'yesterday' }, 'a refresh pack needs packedAt and refreshable; build it again with smokejumper plan --refresh'],
      ['packedAt: 12', { packedAt: 12 }, 'a refresh pack needs packedAt and refreshable'],
      ['packedAt of a day that does not exist', { packedAt: '2026-02-30T10:00:00.000Z' }, 'a refresh pack needs packedAt and refreshable'],
      ['no packedAt', { packedAt: undefined }, 'a refresh pack needs packedAt and refreshable'],
      ['no refreshable', { refreshable: undefined }, 'a refresh pack needs packedAt and refreshable'],
      ['refreshable that is not a list', { refreshable: 'all' }, 'a refresh pack needs packedAt and refreshable'],
      ['kind: "other"', { kind: 'other' }, 'pack.json'],
    ])('a refresh pack with %s exits 2 and writes nothing', async (_name, over, message) => {
      const f = await refreshProject(over);
      const before = await sameText([f.yamlPath, f.mdPath]);

      const r = await ingest(f, answerOf([{ specId: 'pricing', summary: 'S' }]));

      expect(r.code).toBe(2);
      expect(r.stderr).toContain(message);
      expect(r.stderr).toContain('pack.json');
      expect(await sameText([f.yamlPath, f.mdPath])).toEqual(before);
      expect(await readOptional(join(f.runDir, 'spec-proposals.json'))).toBeNull();
    });

    it('a refresh pack with a refreshable list that has an unknown key exits 2 and writes nothing', async () => {
      const f = await project();
      const pack = await refreshPackOf(f);
      const [first, ...rest] = pack.refreshable as Array<Record<string, unknown>>;
      await writeFile(f.packPath, JSON.stringify({ ...pack, refreshable: [{ ...first, path: '/etc/passwd' }, ...rest] }));
      const before = await sameText([f.yamlPath]);

      const r = await ingest(f, answerOf([{ specId: 'pricing', summary: 'S' }]));

      expect(r.code).toBe(2);
      expect(r.stderr).toContain('pack.json');
      expect(r.stderr).toContain('refreshable');
      expect(await sameText([f.yamlPath])).toEqual(before);
    });

    it('a draft pack with a packedAt that is not a date exits 2', async () => {
      const f = await draftProject({ packedAt: 'yesterday' });

      const r = await ingest(f, { drafter: {}, drafts: [] });

      expect(r.code).toBe(2);
      expect(r.stderr).toContain('"packedAt" that is not an ISO date-time');
    });

    it('a draft pack with a valid packedAt still drafts (control)', async () => {
      const f = await draftProject({ packedAt: PACKED_AT });

      const r = await ingest(f, { drafter: {}, drafts: [{ route: '/new', purpose: 'A new page.' }] });

      expect(r.code).toBe(0);
    });
  });

  describe('a pack.json that is a link', () => {
    // each answer is valid for its pack and would write a spec file if the pack were read: the refusal is what stops it
    const REFRESH_ANSWER = answerOf([{ specId: 'pricing', summary: 'A summary that would be written.' }]);
    const DRAFT_ANSWER = { drafter: {}, drafts: [{ route: '/new', purpose: 'A new page.' }] };

    it.each([
      ['a refresh pack', async () => refreshProject(), REFRESH_ANSWER],
      ['a draft pack', async () => draftProject(), DRAFT_ANSWER],
    ])('is refused for %s, the target keeps its bytes and no spec is written', async (_name, build, answer) => {
      const f = await build();
      const real = await makeTempDir('sj-plan-refresh-target-');
      const target = join(real, 'pack.json');
      await writeFile(target, await read(f.packPath));
      await rm(f.packPath);
      await symlink(target, f.packPath);
      const specsBefore = await sameText([f.yamlPath, f.mdPath]);
      const targetBefore = await read(target);

      const r = await ingest(f, answer);

      expect(r.code).toBe(2);
      expect(r.stderr).toContain('it is a symbolic link');
      expect(await read(target)).toBe(targetBefore);
      expect(await sameText([f.yamlPath, f.mdPath])).toEqual(specsBefore);
      expect(await specIds(f)).toEqual(['about', 'contact', 'pricing']);
      expect(await readOptional(join(f.runDir, 'spec-proposals.json'))).toBeNull();
    });

    it('a refresh pack that is a regular file is read, and the same answer writes (control)', async () => {
      const f = await refreshProject();

      const r = await ingest(f, REFRESH_ANSWER);

      expect(r.code).toBe(0);
      expect(r.stderr).toContain(`spec pricing: refreshed summary (draft, ${YAML_REL})`);
    });

    it('a draft pack that is a regular file is read, and the same answer writes (control)', async () => {
      const f = await draftProject();

      const r = await ingest(f, DRAFT_ANSWER);

      expect(r.code).toBe(0);
      expect(r.stdout).toBe(`drafted new in ${YAML_REL} (/new)\n`);
    });
  });
});
