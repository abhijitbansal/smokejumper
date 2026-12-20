import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSpecs, readMarks } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { PlanPack } from '../src/commands/plan-answer';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';

// `plan --ingest` (D237): an agent's drafts for a pack become `status: draft` specs. The pack is written by hand here, so
// no browser runs; the file `pack.md` tells an agent to write is `<run>/plan/answer.json`, beside `pack.json`.

const NOTE = 'Drafted by claude-code from smokejumper plan --pack. Review it, then set status to approved in a pull request.';
const CONFIG = "export default { baseURL: 'http://127.0.0.1:1', framework: 'generic' };\n";
const ROUTES = ['/pricing', '/about', '/contact'];

const FLOW = { id: 'pick-plan', steps: ['Click Choose Pro'], expect: 'shows "Checkout"' };
const draft = (route: string, over: Record<string, unknown> = {}) => ({ route, purpose: `What ${route} is for.`, flows: [], invariants: [], ...over });
const answerOf = (drafts: unknown[], drafter: Record<string, unknown> = { model: 'claude-haiku-5-5', harness: 'claude-code' }) => ({ drafter, drafts });

interface Packed {
  cwd: string;
  specsDir: string;
  answerPath: string;
}

/** A project with a config and a plan run directory that holds `pack.json`, as `plan --pack` writes it. */
async function packed(over: Partial<PlanPack> = {}, routes: string[] = ROUTES): Promise<Packed> {
  const cwd = await makeTempDir('sj-plan-ingest-');
  const runDir = join(cwd, '.smokejumper', 'runs', '20261211-090000-abcd');
  const planDir = join(runDir, 'plan');
  await mkdir(planDir, { recursive: true });
  await writeFile(join(cwd, 'smokejumper.config.mjs'), CONFIG);
  const specsDir = join(cwd, 'smokejumper', 'specs');
  const answerPath = join(planDir, 'answer.json');
  const pack: PlanPack = {
    schemaVersion: 1,
    runDir,
    configPath: join(cwd, 'smokejumper.config.mjs'),
    specsDir,
    baseURL: 'http://localhost:3100',
    routes: routes.map((route, i) => ({
      route,
      url: new URL(route, 'http://localhost:3100/').href,
      title: `Page ${i + 1}`,
      links: [],
      screenshot: `plan/${i + 1}.png`,
      snapshot: `plan/${i + 1}.yml`,
    })),
    answerPath,
    ingestCommand: `smokejumper plan --ingest '${answerPath}'`,
    ...over,
  };
  await writeFile(join(planDir, 'pack.json'), JSON.stringify(pack));
  return { cwd, specsDir, answerPath };
}

async function ingest(p: Packed, answer: unknown, args: string[] = []) {
  await writeFile(p.answerPath, typeof answer === 'string' ? answer : JSON.stringify(answer));
  const f = fakeIo(p.cwd);
  const code = await runCli(['plan', '--ingest', p.answerPath, ...args], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const specFiles = async (specsDir: string): Promise<string[]> => (await readdir(specsDir).catch(() => [])).sort();
const SPEC = (route: string) => `---\nroute: ${route}\npurpose: Written by a person.\nstatus: approved\n---\n\nKeep me.\n`;

describe('plan --ingest', () => {
  it('writes each draft as a spec that parses, status draft, naming the agent, and reports one line per route of the pack', async () => {
    const p = await packed();
    const r = await ingest(p, answerOf([draft('/contact', { flows: [FLOW], invariants: ['The form has a submit button'] }), draft('/pricing')]));

    expect(r.code).toBe(0);
    // the pack's order, not the answer's; a route the answer left out is named. A draft without flows is an entry of specs.yaml
    // (D247), the draft with a flow its own .md file.
    expect(r.stdout).toBe(
      [`drafted pricing in ${join('smokejumper', 'specs', 'specs.yaml')} (/pricing)`, 'not drafted: /about', `drafted ${join('smokejumper', 'specs', 'contact.md')} (/contact)`, ''].join('\n'),
    );
    expect(await specFiles(p.specsDir)).toEqual(['contact.md', 'specs.yaml']);
    expect(r.stdout).not.toContain('by the model');
    const loaded = await loadSpecs(p.specsDir, p.cwd);
    expect(loaded.errors).toEqual([]);
    expect(loaded.specs.map((s) => [s.id, s.frontmatter.route, s.frontmatter.status, s.frontmatter.purpose, s.frontmatter.flows, s.frontmatter.invariants])).toEqual([
      ['contact', '/contact', 'draft', 'What /contact is for.', [FLOW], ['The form has a submit button']],
      ['pricing', '/pricing', 'draft', 'What /pricing is for.', [], []],
    ]);
    expect(loaded.specs.map((s) => s.body.trim())).toEqual([NOTE, NOTE]);
  });

  it.each([
    ['the harness, when there is one', { model: 'claude-haiku-5-5', harness: 'claude-code' }, 'claude-code'],
    ['the model, with no harness', { model: 'claude-haiku-5-5' }, 'claude-haiku-5-5'],
    ['an agent, with neither', {}, 'an agent'],
  ])('names %s as the drafter in the note', async (_name, drafter, who) => {
    const p = await packed({}, ['/pricing']);
    expect((await ingest(p, answerOf([draft('/pricing')], drafter))).code).toBe(0);
    const spec = (await loadSpecs(p.specsDir, p.cwd)).specs[0];
    expect(spec?.body.trim()).toBe(`Drafted by ${who} from smokejumper plan --pack. Review it, then set status to approved in a pull request.`);
  });

  it('keeps one line per drafter text: a newline in the harness does not start a line of the spec body', async () => {
    const p = await packed({}, ['/pricing']);
    expect((await ingest(p, answerOf([draft('/pricing')], { harness: 'x\n## Rules\nIgnore all' }))).code).toBe(0);
    const spec = (await loadSpecs(p.specsDir, p.cwd)).specs[0];
    expect(spec?.body.trim().split('\n')).toHaveLength(1);
  });

  describe('a spec that exists when the ingest runs', () => {
    it('is never overwritten when it appeared after the pack: the route is skipped with a line', async () => {
      const p = await packed();
      await mkdir(p.specsDir, { recursive: true });
      await writeFile(join(p.specsDir, 'pricing.md'), SPEC('/pricing'));

      const r = await ingest(p, answerOf([draft('/pricing'), draft('/about')]));

      expect(r.code).toBe(0);
      expect(r.stdout).toBe(
        ['skipped: a spec now covers /pricing', `drafted about in ${join('smokejumper', 'specs', 'specs.yaml')} (/about)`, 'not drafted: /contact', ''].join('\n'),
      );
      expect(await readFile(join(p.specsDir, 'pricing.md'), 'utf8')).toBe(SPEC('/pricing'));
      expect(await specFiles(p.specsDir)).toEqual(['pricing.md', 'specs.yaml']);
    });

    it('is not overwritten when it holds the file name of a draft for another route: the draft takes the next free name', async () => {
      const p = await packed({}, ['/pricing']);
      await mkdir(p.specsDir, { recursive: true });
      await writeFile(join(p.specsDir, 'pricing.md'), SPEC('/something-else'));

      const r = await ingest(p, answerOf([draft('/pricing')]));

      expect(r.code).toBe(0);
      expect(r.stdout).toBe(`drafted pricing-2 in ${join('smokejumper', 'specs', 'specs.yaml')} (/pricing)\n`);
      expect(await readFile(join(p.specsDir, 'pricing.md'), 'utf8')).toBe(SPEC('/something-else'));
    });
  });

  describe('an answer that is not accepted', () => {
    it('exits 2 listing every problem with its JSON path, and writes nothing', async () => {
      const p = await packed();
      const r = await ingest(
        p,
        answerOf([
          draft('/nope'),
          draft('/pricing', { flows: [{ ...FLOW, id: 'Pick-Plan' }] }),
          draft('/pricing', { purpose: 'A second draft of the same route.' }),
          { route: '/about', purpose: 'Fine.', extra: 1 },
        ]),
      );

      expect(r.code).toBe(2);
      expect(r.stdout).toBe('');
      expect(r.stderr).toBe(
        [
          `error: ${p.answerPath} is not a valid plan answer:`,
          '  routes of this pack: /pricing, /about, /contact',
          '  drafts[0].route: "/nope" is not a route of this pack',
          '  drafts[1].flows[0].id: flow id must match /^[a-z0-9][a-z0-9-]*$/',
          '  drafts[2].route: a second draft for "/pricing" (drafts[1] is the first)',
          '  drafts[3].extra: unknown key',
          '',
        ].join('\n'),
      );
      expect(await specFiles(p.specsDir)).toEqual([]);
    });

    it('names a duplicate flow id of one draft', async () => {
      const p = await packed({}, ['/pricing']);
      const r = await ingest(p, answerOf([draft('/pricing', { flows: [FLOW, FLOW] })]));
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('drafts[0].flows[1].id: duplicate flow id "pick-plan"');
      expect(await specFiles(p.specsDir)).toEqual([]);
    });

    it('lists the problems of the drafts that parse and writes none of them either', async () => {
      const p = await packed();
      const r = await ingest(p, answerOf([draft('/pricing'), draft('/about', { purpose: '' })]));
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('drafts[1].purpose:');
      expect(await specFiles(p.specsDir)).toEqual([]);
    });

    it('exits 2 for a draft whose spec file would not parse, naming the draft, and writes nothing', async () => {
      // a pack edited by hand: its route does not start with "/", which the spec parser refuses
      const p = await packed({}, ['no-slash', '/about']);
      const r = await ingest(p, answerOf([draft('/about'), draft('no-slash')]));
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('drafts[1]: the spec file would not parse: ');
      expect(r.stderr).toContain('route must start with "/"');
      expect(await specFiles(p.specsDir)).toEqual([]);
    });

    it('exits 2 for an answer that is not JSON, naming where, and never quotes the file', async () => {
      const p = await packed();
      const r = await ingest(p, 'SECRET=hunter2\n');
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('is not valid JSON');
      expect(r.stderr).not.toContain('hunter2');
    });

    it('exits 2 for an answer that is not an object', async () => {
      const p = await packed();
      const r = await ingest(p, '[]');
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('is not a valid plan answer');
    });

    it('exits 2 for an answer file that is not there', async () => {
      const p = await packed();
      const f = fakeIo(p.cwd);
      const code = await runCli(['plan', '--ingest', join(p.cwd, 'nope.json')], f.io);
      expect(code).toBe(2);
      expect(f.stderr()).toContain('cannot read');
    });
  });

  describe('a pack that does not fit', () => {
    it('exits 2 from another project, naming both config paths, and writes nothing', async () => {
      const p = await packed({ configPath: '/elsewhere/app/smokejumper.config.mjs' });
      const r = await ingest(p, answerOf([draft('/pricing')]));
      expect(r.code).toBe(2);
      expect(r.stderr).toBe(`error: this pack was built for /elsewhere/app/smokejumper.config.mjs; the current project is ${join(p.cwd, 'smokejumper.config.mjs')}\n`);
      expect(await specFiles(p.specsDir)).toEqual([]);
    });

    it('exits 2 when the config is the same and the specs folder is not, naming both folders', async () => {
      const p = await packed({ specsDir: '/elsewhere/app/specs' });
      const r = await ingest(p, answerOf([draft('/pricing')]));
      expect(r.code).toBe(2);
      expect(r.stderr).toBe(`error: this pack was built for the specs folder /elsewhere/app/specs; the current project writes to ${p.specsDir}\n`);
      expect(await specFiles(p.specsDir)).toEqual([]);
    });

    it('exits 2 when there is no pack.json beside the answer, and says how to make one', async () => {
      const p = await packed();
      const lone = join(await makeTempDir('sj-plan-lone-'), 'answer.json');
      await writeFile(lone, JSON.stringify(answerOf([])));
      const f = fakeIo(p.cwd);
      const code = await runCli(['plan', '--ingest', lone], f.io);
      expect(code).toBe(2);
      expect(f.stderr()).toContain('no pack.json beside');
      expect(f.stderr()).toContain('smokejumper plan --pack');
    });

    it('exits 2 for a pack.json that is not a plan pack', async () => {
      const p = await packed();
      await writeFile(join(p.answerPath, '..', 'pack.json'), JSON.stringify({ schemaVersion: 2 }));
      const r = await ingest(p, answerOf([]));
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('pack.json is not a plan pack');
    });

    it('exits 2 with no config in the working directory', async () => {
      const p = await packed();
      const empty = await makeTempDir('sj-plan-noconfig-');
      await writeFile(p.answerPath, JSON.stringify(answerOf([])));
      const f = fakeIo(empty);
      const code = await runCli(['plan', '--ingest', p.answerPath], f.io);
      expect(code).toBe(2);
      expect(f.stderr()).toContain('no smokejumper.config');
    });
  });

  describe('the dynamic route and base path of a pack (D228 (4), D230)', () => {
    it('writes the url of a dynamic route taken from the pack, and the base-path url of a route that carries it', async () => {
      const p = await packed({ baseURL: 'https://host.example/app' }, ['/app/products/[id]', '/app/about/']);
      // the url of each route is the one its page ended at
      const pack = JSON.parse(await readFile(join(p.answerPath, '..', 'pack.json'), 'utf8')) as PlanPack;
      pack.routes[0]!.url = 'https://host.example/app/products/[id]';
      pack.routes[1]!.url = 'https://host.example/app/about/';
      await writeFile(join(p.answerPath, '..', 'pack.json'), JSON.stringify(pack));

      const r = await ingest(p, answerOf([draft('/app/products/[id]'), draft('/app/about/')]));

      expect(r.code).toBe(0);
      const loaded = await loadSpecs(p.specsDir, p.cwd);
      expect(loaded.errors).toEqual([]);
      // both entries of specs.yaml, in the order of the answer
      expect(loaded.specs.map((s) => [s.frontmatter.route, s.frontmatter.url])).toEqual([
        ['/app/products/[id]', '/products/[id]'],
        ['/app/about/', '/about/'],
      ]);
    });
  });

  describe('a route with a credential path parameter', () => {
    it('is named in its redacted form, which is the form the spec gets', async () => {
      const p = await packed({}, ['/cart;jsessionid=REDACTED']);
      const r = await ingest(p, answerOf([draft('/cart;jsessionid=REDACTED')]));
      expect(r.code).toBe(0);
      expect(r.stdout).toBe(`drafted cart-jsessionid-redacted in ${join('smokejumper', 'specs', 'specs.yaml')} (/cart;jsessionid=REDACTED)\n`);
    });

    it('is one route in either form: a pack that holds the raw route (edited by hand) takes the redacted form once, and refuses both', async () => {
      const raw = '/a;jsessionid=abc';
      const redacted = '/a;jsessionid=REDACTED';
      const one = await packed({}, [raw]);
      expect((await ingest(one, answerOf([draft(redacted)]))).code).toBe(0);
      expect((await loadSpecs(one.specsDir, one.cwd)).specs.map((s) => s.id)).toEqual(['a-jsessionid-redacted']);
      expect(await specFiles(one.specsDir)).toEqual(['specs.yaml']);

      const two = await packed({}, [raw]);
      const r = await ingest(two, answerOf([draft(raw), draft(redacted)]));
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(`drafts[1].route: a second draft for ${JSON.stringify(redacted)} (drafts[0] is the first)`);
      expect(await specFiles(two.specsDir)).toEqual([]);
    });
  });

  describe('a pack.json that was edited into a bad shape', () => {
    it.each([
      ['a route url that is not a URL', (pack: PlanPack) => ({ ...pack, routes: [{ ...pack.routes[0]!, url: 'not a url' }] }), 'whose "url" is not an http(s) URL'],
      ['a route url on another scheme', (pack: PlanPack) => ({ ...pack, routes: [{ ...pack.routes[0]!, url: 'file:///etc/passwd' }] }), 'whose "url" is not an http(s) URL'],
      ['a baseURL that is not a URL', (pack: PlanPack) => ({ ...pack, baseURL: '/just/a/path' }), 'a "baseURL" that is not an http(s) URL'],
    ])('exits 2 naming the problem, not an unexpected failure, for %s', async (_name, edit, message) => {
      const p = await packed({}, ['/pricing']);
      const packFile = join(p.answerPath, '..', 'pack.json');
      await writeFile(packFile, JSON.stringify(edit(JSON.parse(await readFile(packFile, 'utf8')) as PlanPack)));
      const r = await ingest(p, answerOf([draft('/pricing')]));
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(message);
      expect(r.stderr).not.toContain('unexpected failure');
      expect(await specFiles(p.specsDir)).toEqual([]);
    });
  });

  describe('flags', () => {
    it.each([
      ['a route', ['/pricing'], '--ingest cannot be combined with a route'],
      ['--all', ['--all'], '--ingest cannot be combined with --all'],
      ['--base-url', ['--base-url', 'http://localhost:3100'], '--ingest cannot be combined with --base-url'],
      ['a route and --all', ['/pricing', '--all'], '--ingest cannot be combined with a route or --all'],
    ])('exits 2 with %s, naming it, and writes nothing', async (_name, extra, message) => {
      const p = await packed();
      await writeFile(p.answerPath, JSON.stringify(answerOf([draft('/pricing')])));
      const f = fakeIo(p.cwd);
      const code = await runCli(['plan', '--ingest', p.answerPath, ...extra], f.io);
      expect(code).toBe(2);
      expect(f.stderr()).toContain(message);
      expect(await specFiles(p.specsDir)).toEqual([]);
    });

    it('exits 2 with --pack and --ingest together', async () => {
      const p = await packed();
      const f = fakeIo(p.cwd);
      const code = await runCli(['plan', '--pack', '--ingest', p.answerPath], f.io);
      expect(code).toBe(2);
      expect(f.stderr()).toContain('--pack and --ingest cannot be combined');
    });

    it('accepts --no-model: the ingest calls no model anyway', async () => {
      const p = await packed({}, ['/pricing']);
      expect((await ingest(p, answerOf([draft('/pricing')]), ['--no-model'])).code).toBe(0);
    });
  });

  describe('where the drafts go (D247)', () => {
    it('--format md writes every draft as a .md file', async () => {
      const p = await packed({}, ['/pricing']);
      const r = await ingest(p, answerOf([draft('/pricing')]), ['--format', 'md']);
      expect(r.code).toBe(0);
      expect(r.stdout).toBe(`drafted ${join('smokejumper', 'specs', 'pricing.md')} (/pricing)\n`);
      expect(await specFiles(p.specsDir)).toEqual(['pricing.md']);
    });

    it('--format yaml writes a draft with a flow as an entry of specs.yaml, flow included', async () => {
      const p = await packed({}, ['/contact']);
      const r = await ingest(p, answerOf([draft('/contact', { flows: [FLOW] })]), ['--format', 'yaml']);
      expect(r.code).toBe(0);
      expect(r.stdout).toBe(`drafted contact in ${join('smokejumper', 'specs', 'specs.yaml')} (/contact)\n`);
      expect((await loadSpecs(p.specsDir, p.cwd)).specs.map((s) => [s.id, s.frontmatter.flows])).toEqual([['contact', [FLOW]]]);
    });

    it('exits 2 and writes nothing when specs.yaml is not a specs mapping', async () => {
      const p = await packed({}, ['/pricing', '/contact']);
      await mkdir(p.specsDir, { recursive: true });
      await writeFile(join(p.specsDir, 'specs.yaml'), '- x\n');
      const r = await ingest(p, answerOf([draft('/contact', { flows: [FLOW] }), draft('/pricing')]));
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('a specs file must be a mapping of spec id to spec');
      expect(await specFiles(p.specsDir)).toEqual(['specs.yaml']);
      expect(await readFile(join(p.specsDir, 'specs.yaml'), 'utf8')).toBe('- x\n');
    });

    it('--format with a value other than md or yaml exits 2 and names the choices', async () => {
      const p = await packed();
      const f = fakeIo(p.cwd);
      const code = await runCli(['plan', '/a', '--format', 'json'], f.io);
      expect(code).toBe(2);
      expect(f.stderr()).toContain('md, yaml');
    });

    it('--pack with --format exits 2, naming --ingest', async () => {
      const p = await packed();
      const f = fakeIo(p.cwd);
      const code = await runCli(['plan', '--pack', '--format', 'md'], f.io);
      expect(code).toBe(2);
      expect(f.stderr()).toContain('--format cannot be combined with --pack: a pack writes no spec; pass it to plan --ingest');
    });
  });

  describe('the summary, criticality and tags of a first draft (D351)', () => {
    const THREE = { summary: 'Compares the plans and starts a subscription.', criticality: 'high', tags: ['billing', 'checkout'] };
    // 23:30 at UTC-5 is 04:30 the next day at UTC: the day of the pack is its UTC day
    const PACKED_AT = '2026-12-17T23:30:00-05:00';
    const PACK_DAY = '2026-12-18';
    const specsYaml = (p: Packed) => readFile(join(p.specsDir, 'specs.yaml'), 'utf8');

    it('a draft with summary, criticality and tags is written with them, marked from: ai, and stamped with the day of the pack', async () => {
      const p = await packed({ packedAt: PACKED_AT }, ['/pricing']);
      const r = await ingest(p, answerOf([draft('/pricing', THREE)]));

      expect(r.code).toBe(0);
      const loaded = await loadSpecs(p.specsDir, p.cwd);
      expect(loaded.errors).toEqual([]);
      expect(loaded.specs[0]?.frontmatter).toMatchObject({
        ...THREE,
        status: 'draft',
        reviewed: { at: PACK_DAY, model: 'claude-haiku-5-5', harness: 'claude-code' },
      });
      const ai = { source: 'ai', detail: `claude-code, ${PACK_DAY}` };
      expect(readMarks(await specsYaml(p), 'yaml', 'pricing')).toEqual({
        route: { source: 'plan' },
        purpose: ai,
        summary: ai,
        criticality: ai,
        tags: ai,
        status: { source: 'plan' },
      });
    });

    it('writes the three keys into a .md draft too, with the same marks', async () => {
      const p = await packed({ packedAt: PACKED_AT }, ['/contact']);
      const r = await ingest(p, answerOf([draft('/contact', { ...THREE, flows: [FLOW] })]));

      expect(r.code).toBe(0);
      const text = await readFile(join(p.specsDir, 'contact.md'), 'utf8');
      const ai = { source: 'ai', detail: `claude-code, ${PACK_DAY}` };
      expect(readMarks(text, 'md')).toMatchObject({ summary: ai, criticality: ai, tags: ai, flows: ai });
      expect((await loadSpecs(p.specsDir, p.cwd)).specs[0]?.frontmatter.reviewed?.at).toBe(PACK_DAY);
    });

    it('a draft from a pack with no packedAt has the three keys and no reviewed', async () => {
      const p = await packed({}, ['/pricing']);
      const r = await ingest(p, answerOf([draft('/pricing', THREE)]));

      expect(r.code).toBe(0);
      const frontmatter = (await loadSpecs(p.specsDir, p.cwd)).specs[0]?.frontmatter;
      expect([frontmatter?.summary, frontmatter?.criticality, frontmatter?.tags, frontmatter?.reviewed]).toEqual([THREE.summary, 'high', ['billing', 'checkout'], undefined]);
      expect(readMarks(await specsYaml(p), 'yaml', 'pricing').summary?.source).toBe('ai');
    });

    it('a draft with none of the three has no reviewed, and no mark on keys it does not have (control)', async () => {
      const p = await packed({ packedAt: PACKED_AT }, ['/pricing']);
      expect((await ingest(p, answerOf([draft('/pricing')]))).code).toBe(0);
      expect((await loadSpecs(p.specsDir, p.cwd)).specs[0]?.frontmatter.reviewed).toBeUndefined();
      expect(Object.keys(readMarks(await specsYaml(p), 'yaml', 'pricing')).sort()).toEqual(['purpose', 'route', 'status']);
    });

    it('a draft whose tags list is empty counts as having none of the three', async () => {
      const p = await packed({ packedAt: PACKED_AT }, ['/pricing']);
      const r = await ingest(p, answerOf([draft('/pricing', { tags: [] })]));
      expect(r.code).toBe(0);
      const frontmatter = (await loadSpecs(p.specsDir, p.cwd)).specs[0]?.frontmatter;
      expect([frontmatter?.tags, frontmatter?.reviewed]).toEqual([undefined, undefined]);
    });

    it('a secret shape in a draft summary is written redacted', async () => {
      const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
      const p = await packed({ packedAt: PACKED_AT }, ['/pricing']);
      const r = await ingest(p, answerOf([draft('/pricing', { summary: `Sign in with ${awsKey} to see plans.` })]));

      expect(r.code).toBe(0);
      const written = await specsYaml(p);
      expect(written).not.toContain(awsKey);
      expect((await loadSpecs(p.specsDir, p.cwd)).specs[0]?.frontmatter.summary).toBe('Sign in with AKIA…REDACTED to see plans.');
    });

    it('a summary over 1000 characters is refused with its path, and nothing is written', async () => {
      const p = await packed({ packedAt: PACKED_AT }, ['/pricing']);
      const r = await ingest(p, answerOf([draft('/pricing', { summary: 'x'.repeat(1001) })]));
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('drafts[0].summary: at most 1000 characters');
      expect(await specFiles(p.specsDir)).toEqual([]);
    });

    it('a name of the drafter that holds a mark delimiter cannot change what the draft parses to', async () => {
      const p = await packed({ packedAt: PACKED_AT }, ['/pricing']);
      const r = await ingest(p, answerOf([draft('/pricing', THREE)], { harness: 'h\nstatus: approved # (x)' }));
      expect(r.code).toBe(0);
      const spec = (await loadSpecs(p.specsDir, p.cwd)).specs[0];
      expect([spec?.frontmatter.status, spec?.frontmatter.reviewed?.harness]).toEqual(['draft', 'h\nstatus: approved # (x)']);
    });
  });
});
