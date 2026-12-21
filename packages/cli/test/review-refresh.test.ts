import { mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { legendText, loadSpecs, specFingerprint } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { shellQuote } from '../src/commands/review-pack';
import { readPackedRefresh, refreshSpecs } from '../src/commands/review-refresh';
import { patchOf, proposalDigest, readProposals } from '../src/commands/spec-refresh-write';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';

// The review pass refreshes specs (D332, Task 5): the pack offers the specs of its routes, and `review --ingest` applies the
// `specUpdates` of an answer to the drafts the tool wrote, proposes the rest, and never lets a skipped update fail the review.
// No browser: the run directory is built by hand, the commands run in process on a temp project.

const RUN_ID = '20261206-090000-abcd';
const STARTED_DAY = '2026-12-06';
const TODAY = new Date('2027-01-15T10:00:00.000Z');
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const CONFIG = "export default { baseURL: 'http://127.0.0.1:1', framework: 'generic' };\n";
const REVIEWER = { model: 'claude-haiku-5-5', harness: 'claude-code' };
const SPECS_REL = join('smokejumper', 'specs');
const YAML_REL = join(SPECS_REL, 'specs.yaml');
const MD_REL = join(SPECS_REL, 'contact.md');
const LEGEND = legendText();

/** What 0.3 writes for a draft: purpose, flows and invariants carry a mark of the tool. `about` is a draft with no mark at all. */
const SPECS_YAML = `pricing:
  route: /pricing
  purpose: Show the plans and their prices # from: ai (claude-code, 2026-01-01)
  flows:
    # from: ai (claude-code, 2026-01-01)
    - id: buy
      steps:
        - Click "Choose Pro"
        - Click "Pay now"
      expect: shows "Thanks"
    - id: compare
      steps:
        - Click "Compare plans"
  invariants:
    # from: ai (claude-code, 2026-01-01)
    - Prices are in dollars
    - The plan cards line up
    - The Pro card says "Best value"
  status: draft
about:
  route: /about
  purpose: Who we are
  status: draft
`;

const CONTACT_MD = '---\nroute: /contact\npurpose: How to reach us\nstatus: approved\n---\nKeep me.\n';

function pg(route: string, viewport: number): PageResult {
  const slug = route.slice(1);
  return {
    route,
    url: `http://localhost:3100${route}`,
    viewport,
    kind: 'page',
    status: 200,
    durationMs: 100,
    metrics: {},
    screenshot: `screenshots/${slug}@${viewport}.png`,
    snapshot: `snapshots/${slug}@${viewport}.yml`,
  };
}

const ROUTES = ['/pricing', '/about', '/contact'];
const pagesOf = (routes: string[]): PageResult[] => routes.flatMap((r) => [pg(r, 375), pg(r, 1440)]);

interface Fixture {
  cwd: string;
  dir: string;
  specsDir: string;
  yamlPath: string;
  mdPath: string;
}

interface FixtureOptions {
  report?: Partial<Report>;
  specs?: boolean;
  config?: boolean;
  startedAt?: string;
}

/** A project with a config, three specs and a run directory built from a report and tiny PNG files. */
async function fixture(opts: FixtureOptions = {}): Promise<Fixture> {
  const cwd = await makeTempDir('sj-review-refresh-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  const dir = join(runsDir, RUN_ID);
  const base = richReport();
  const report: Report = { ...base, run: { ...base.run, id: RUN_ID, startedAt: opts.startedAt ?? base.run.startedAt }, pages: pagesOf(ROUTES), findings: [], ...opts.report };
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(dir, 'report.html'), '<html></html>');
  await writeFile(join(dir, 'summary.md'), '# Run\n');
  for (const p of report.pages) {
    if (p.screenshot) await writeFile(join(dir, p.screenshot), TINY_PNG);
    if (p.snapshot) await writeFile(join(dir, p.snapshot), `- heading "${p.route}"\n`);
  }
  await writeFile(join(runsDir, 'latest.txt'), `${RUN_ID}\n`);
  const specsDir = join(cwd, SPECS_REL);
  if (opts.config !== false) await writeFile(join(cwd, 'smokejumper.config.mjs'), CONFIG);
  if (opts.specs !== false) {
    await mkdir(specsDir, { recursive: true });
    await writeFile(join(specsDir, 'specs.yaml'), SPECS_YAML);
    await writeFile(join(specsDir, 'contact.md'), CONTACT_MD);
  }
  return { cwd, dir, specsDir, yamlPath: join(specsDir, 'specs.yaml'), mdPath: join(specsDir, 'contact.md') };
}

async function review(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['review', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const answerOf = (specUpdates?: unknown[], over: Record<string, unknown> = {}) => ({
  reviewer: REVIEWER,
  findings: [],
  ...(specUpdates === undefined ? {} : { specUpdates }),
  ...over,
});

async function ingest(fx: Fixture, answer: unknown, extra: string[] = [], cwd: string = fx.cwd) {
  const file = join(fx.dir, 'review', 'answer.json');
  await mkdir(join(fx.dir, 'review'), { recursive: true });
  await writeFile(file, JSON.stringify(answer));
  return review(cwd, [fx.dir, '--ingest', file, ...extra]);
}

const read = (file: string): Promise<string> => readFile(file, 'utf8');
const readJson = async (file: string) => JSON.parse(await read(file));
const readOptional = (file: string): Promise<string | null> => read(file).catch(() => null);
const packJson = (fx: Fixture) => readJson(join(fx.dir, 'review', 'pack.json'));
const packMd = (fx: Fixture) => read(join(fx.dir, 'review', 'pack.md'));
const proposalsOf = async (fx: Fixture) => (await readJson(join(fx.dir, 'spec-proposals.json'))) as { stamp: unknown; proposals: Array<Record<string, unknown>> };
const showWith = (fx: Fixture): string => `show it with: smokejumper spec proposals ${shellQuote(fx.dir)}`;

/** A pack for the fixture's run, built by the command, so every test starts from what a real `review` writes. */
async function withPack(opts: FixtureOptions = {}, args: string[] = []): Promise<Fixture> {
  const fx = await fixture(opts);
  expect((await review(fx.cwd, [fx.dir, ...args])).code).toBe(0);
  return fx;
}

const sameText = async (files: string[]): Promise<Array<string | null>> => Promise.all(files.map(readOptional));

afterEach(() => {
  vi.useRealTimers();
});

describe('the pack offers the specs of its routes', () => {
  it('lists the specs of the routes of the pack in pack.json with the project, and names them in pack.md', async () => {
    const fx = await withPack();
    const pack = await packJson(fx);

    expect(pack.refreshable.map((s: { specId: string }) => s.specId)).toEqual(['about', 'contact', 'pricing']);
    expect(pack.refreshable.map((s: { status: string }) => s.status)).toEqual(['draft', 'approved', 'draft']);
    expect(pack.project).toEqual({ configPath: join(fx.cwd, 'smokejumper.config.mjs'), specsDir: fx.specsDir });
    const md = await packMd(fx);
    expect(md).toContain('## Specs you may refresh');
    expect(md.indexOf('## Specs you may refresh')).toBeGreaterThan(md.indexOf('## Routes to review'));
  });

  it('puts the section after the routes and before the invariants to judge', async () => {
    const judgeInput = { specId: 'pricing', route: '/pricing', url: 'http://localhost:3100/pricing', viewport: 1440, screenshot: 'screenshots/pricing@1440.png', snapshot: 'snapshots/pricing@1440.yml', reason: 'no model' as const };
    const fx = await withPack({ report: { judgeInputs: [judgeInput] } });
    const md = await packMd(fx);

    const routes = md.indexOf('## `/pricing`');
    const section = md.indexOf('## Specs you may refresh');
    const invariants = md.indexOf('## Invariants to judge');
    expect(routes).toBeGreaterThan(-1);
    expect(section).toBeGreaterThan(routes);
    expect(invariants).toBeGreaterThan(section);
  });

  it('offers no spec in a judge-only pack, and writes no section', async () => {
    const judgeInput = { specId: 'pricing', route: '/pricing', url: 'http://localhost:3100/pricing', viewport: 1440, screenshot: 'screenshots/pricing@1440.png', snapshot: 'snapshots/pricing@1440.yml', reason: 'no model' as const };
    const fx = await withPack({ report: { judgeInputs: [judgeInput] } }, ['--judge-only']);
    const pack = await packJson(fx);

    expect(pack.judgeOnly).toBe(true);
    expect(pack.invariants.map((e: { specId: string }) => e.specId)).toEqual(['pricing']);
    expect(pack.refreshable).toEqual([]);
    expect(pack.project).toBeUndefined();
    expect(await packMd(fx)).not.toContain('Specs you may refresh');
  });

  it('offers no spec for a crawl, even when a spec has the route of a page it visited', async () => {
    const base = richReport();
    const fx = await withPack({ report: { run: { ...base.run, id: RUN_ID, mode: 'crawl' } } });

    expect((await packJson(fx)).refreshable).toEqual([]);
    expect(await packMd(fx)).not.toContain('Specs you may refresh');
  });

  it('offers only the routes the pack holds when --max-pages cuts the list', async () => {
    const fx = await withPack({}, ['--max-pages', '1']);

    // routes are in string order when no finding ranks them: /about only
    expect((await packJson(fx)).refreshable.map((s: { specId: string }) => s.specId)).toEqual(['about']);
  });

  it('offers no spec when the project has none for the routes, and a pack with no section', async () => {
    const fx = await withPack({ specs: false });

    expect((await packJson(fx)).refreshable).toEqual([]);
    expect(await packMd(fx)).not.toContain('Specs you may refresh');
    // the schema file is the same for every pack (D332 (9)): the ingest, not the schema, refuses specUpdates for a pack that offers none
    expect((await readJson(join(fx.dir, 'review', 'findings.schema.json'))).properties.specUpdates).toMatchObject({ type: 'array', maxItems: 200 });
  });

  it('prints every flow step and every invariant of an offered spec in a code span, and names the fields that are the user\'s', async () => {
    const fx = await withPack();
    const md = await packMd(fx);
    const section = md.slice(md.indexOf('## Specs you may refresh'));

    expect(section).toContain('2. `Click "Pay now"`');
    expect(section).toContain('- `The Pro card says "Best value"`');
    expect(section).toContain('`buy`');
    expect(section).toContain('expect: `shows "Thanks"`');
    expect(section).toContain('- Yours (an update that changes one becomes a proposal): none');
    expect(section).toContain('- Yours (an update that changes one becomes a proposal): `purpose`');
    expect(section).toContain('- Status: `approved`');
  });

  it('states the limits of an update in the rules, so a model does not write an answer that is refused as a whole', async () => {
    const md = await packMd(await withPack());
    const section = md.slice(md.indexOf('## Specs you may refresh'));

    expect(section).toContain('- Limits: `purpose` up to 300 characters; `summary` up to 1000; `flows` at most 5, each with 1 to 12 steps of up to 300 characters and an optional `expect` of up to 300; `invariants` at most 8, each up to 300; `tags` at most 10. An update over a limit refuses the whole answer.');
  });

  it('tells the model to describe the page and never the data of the account it was read with, and says an auth spec is proposed', async () => {
    const section = (await packMd(await withPack())).split('## Specs you may refresh')[1] ?? '';

    expect(section).toContain('- Describe the page, never the data of an account: no name, email, address, account or order number, amount or other personal data, even when the page shows it.');
    expect(section).toContain('A spec that signs in (`auth`) was read signed in: every update of it becomes a proposal.');
  });

  it('holds no secret of a spec\'s text in pack.json or pack.md, and a model that repeats the masked text changes nothing', async () => {
    // built from parts at run time (D283): no committed file holds a secret-shaped string
    const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const fx = await fixture();
    await writeFile(fx.yamlPath, SPECS_YAML.replace('Who we are', `Sign in with ${awsKey}`));
    expect((await review(fx.cwd, [fx.dir])).code).toBe(0);

    expect(await read(join(fx.dir, 'review', 'pack.json'))).not.toContain(awsKey);
    expect(await packMd(fx)).not.toContain(awsKey);
    expect(await packMd(fx)).toContain('Sign in with AKIA…REDACTED');
    const before = await read(fx.yamlPath);
    const r = await ingest(fx, answerOf([{ specId: 'about', purpose: 'Sign in with AKIA…REDACTED' }]));
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('spec about: already up to date\n');
    expect(await read(fx.yamlPath)).toBe(before);
  });

  it('shows the example answer with one specUpdates entry for an offered spec only when the pack offers specs', async () => {
    const withSpecs = await packMd(await withPack());
    const without = await packMd(await withPack({ specs: false }));

    expect(withSpecs).toContain('"specUpdates": [');
    expect(withSpecs).toContain('"specId": "about"');
    expect(without).not.toContain('specUpdates');
  });

  it('writes review/findings.schema.json with the specUpdates property: a list of at most 200 closed updates', async () => {
    const fx = await withPack();
    const schema = await readJson(join(fx.dir, 'review', 'findings.schema.json'));

    expect(schema.properties.specUpdates).toMatchObject({ type: 'array', maxItems: 200, items: { type: 'object', additionalProperties: false } });
    expect(Object.keys(schema.properties.specUpdates.items.properties).sort()).toEqual(['criticality', 'flows', 'invariants', 'purpose', 'specId', 'summary', 'tags']);
    expect(schema.properties.findings).toMatchObject({ type: 'array' });
    expect(schema.required).toEqual(expect.arrayContaining(['reviewer', 'findings']));
    expect(schema.required).not.toContain('specUpdates');
  });
});

describe('review --no-spec-refresh', () => {
  it('offers no spec: the pack has no section, and an answer with specUpdates exits 2', async () => {
    const fx = await withPack({}, ['--no-spec-refresh']);
    const pack = await packJson(fx);

    expect(pack.refreshable).toEqual([]);
    expect(pack.project).toBeUndefined();
    expect(await packMd(fx)).not.toContain('Specs you may refresh');
    const before = await sameText([fx.yamlPath, fx.mdPath, join(fx.dir, 'report.json')]);
    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'A pricing page.' }]));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('specUpdates: this pack offers no specs to refresh');
    expect(await sameText([fx.yamlPath, fx.mdPath, join(fx.dir, 'report.json')])).toEqual(before);
  });

  it('still offers the invariants to judge of a run with judgeInputs, and no spec to refresh', async () => {
    const judgeInput = { specId: 'pricing', route: '/pricing', url: 'http://localhost:3100/pricing', viewport: 1440, screenshot: 'screenshots/pricing@1440.png', snapshot: 'snapshots/pricing@1440.yml', reason: 'no model' as const };
    const fx = await withPack({ report: { judgeInputs: [judgeInput] } }, ['--no-spec-refresh']);
    const pack = await packJson(fx);

    expect(pack.invariants.map((e: { specId: string }) => e.specId)).toEqual(['pricing']);
    expect(pack.refreshable).toEqual([]);
    expect(pack.project).toBeUndefined();
    const md = await packMd(fx);
    expect(md).toContain('## Invariants to judge');
    expect(md).not.toContain('Specs you may refresh');
  });

  it.each([
    ['--ingest', ['--ingest', 'a.json'], 'error: --no-spec-refresh cannot be used with --ingest\n'],
    ['--not-run', ['--not-run', 'declined'], 'error: --not-run cannot be used with --no-spec-refresh\n'],
  ])('with %s exits 2', async (_flag, args, message) => {
    const fx = await fixture();
    const r = await review(fx.cwd, [fx.dir, ...args, '--no-spec-refresh']);

    expect(r).toEqual({ code: 2, stdout: '', stderr: message });
  });
});

describe('review --tag (D334)', () => {
  const judgeInput = (specId: string) => ({ specId, route: `/${specId}`, url: `http://localhost:3100/${specId}`, viewport: 1440, screenshot: `screenshots/${specId}@1440.png`, snapshot: `snapshots/${specId}@1440.yml`, reason: 'no model' as const });
  const idsOf = (rows: Array<{ specId: string }>): string[] => rows.map((r) => r.specId);

  /** The fixture of this file, with `pricing` tagged shop, `contact` tagged support and `about` tagged nothing; `pricing` and `about` have invariants to judge. */
  async function tagged(judge = true): Promise<Fixture> {
    const fx = await fixture({ report: judge ? { judgeInputs: [judgeInput('pricing'), judgeInput('about')] } : {} });
    await writeFile(fx.yamlPath, SPECS_YAML.replace('  status: draft\nabout:', '  tags: [shop]\n  status: draft\nabout:').replace('Who we are', 'Who we are\n  invariants:\n    - The page names the company'));
    await writeFile(fx.mdPath, CONTACT_MD.replace('status: approved', 'tags: [support]\nstatus: approved'));
    return fx;
  }

  it('packs only the routes of the tagged specs, chosen before --max-pages cuts the list', async () => {
    const fx = await tagged();

    expect((await review(fx.cwd, [fx.dir, '--tag', 'shop', '--max-pages', '1'])).code).toBe(0);

    const pack = await packJson(fx);
    expect(pack.routes.map((r: { route: string }) => r.route)).toEqual(['/pricing']);
    expect(idsOf(pack.refreshable)).toEqual(['pricing']);
    expect(idsOf(pack.invariants)).toEqual(['pricing']);
    expect(pack.notJudgeable).toEqual([]);
    const md = await packMd(fx);
    expect(md).toContain('## `/pricing`');
    expect(md).not.toContain('## `/about`');
  });

  it('names the routes a tag leaves out as left out, not as nothing (D314)', async () => {
    const fx = await tagged();

    expect((await review(fx.cwd, [fx.dir, '--tag', 'shop'])).code).toBe(0);

    const pack = await packJson(fx);
    expect(pack.routes.map((r: { route: string }) => r.route)).toEqual(['/pricing']);
    expect(pack.leftOutRoutes).toEqual(['/about', '/contact']);
    expect(pack.omittedRoutes).toBe(2);
    expect(pack.notReviewable).toEqual([]);
    const md = await packMd(fx);
    expect(md).toContain('## Routes to review (1 of 3 routes)');
    expect(md).toContain('2 routes were left out because no spec with --tag "shop" has their route: `/about, /contact`.');
    expect(md).not.toContain('--max-pages');
  });

  it('keeps the routes cut by --max-pages apart from the routes a tag left out', async () => {
    const fx = await tagged();

    expect((await review(fx.cwd, [fx.dir, '--tag', 'shop', '--tag', 'support', '--max-pages', '1'])).code).toBe(0);

    const pack = await packJson(fx);
    expect(pack.routes.map((r: { route: string }) => r.route)).toEqual(['/contact']);
    expect(pack.leftOutRoutes).toEqual(['/pricing', '/about']);
    const md = await packMd(fx);
    expect(md).toContain('1 route was left out to keep the review small: `/pricing`.');
    expect(md).toContain('Raise the number with --max-pages 2.');
    expect(md).toContain('1 route was left out because no spec with --tag "shop", "support" has its route: `/about`.');
  });

  it('stores the routes a tag left out in the coverage and in the review line of the summary', async () => {
    const fx = await tagged(false);
    expect((await review(fx.cwd, [fx.dir, '--tag', 'shop'])).code).toBe(0);

    const r = await ingest(fx, answerOf());

    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    const stored = (await readJson(join(fx.dir, 'report.json'))).review;
    expect(stored.kind).toBe('pages');
    expect(stored.coverage.offered).toEqual([{ route: '/pricing', urls: ['http://localhost:3100/pricing'] }]);
    expect(stored.coverage.leftOut).toEqual(['/about', '/contact']);
    expect(stored.coverage.leftOutMore).toBe(0);
    expect(await read(join(fx.dir, 'summary.md'))).toContain('AI review (advisory): 1 route in the pack, 0 suggestions; 2 more routes were not in the pack');
  });

  it('control: a review of the whole run leaves nothing out', async () => {
    const fx = await tagged(false);
    expect((await review(fx.cwd, [fx.dir])).code).toBe(0);

    const r = await ingest(fx, answerOf());

    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    const stored = (await readJson(join(fx.dir, 'report.json'))).review;
    expect([stored.coverage.leftOut, stored.coverage.leftOutMore]).toEqual([[], 0]);
  });

  it('control: without --tag the same --max-pages keeps the first route in string order, and every spec is offered', async () => {
    const fx = await tagged();

    expect((await review(fx.cwd, [fx.dir, '--max-pages', '1'])).code).toBe(0);

    const pack = await packJson(fx);
    expect(pack.routes.map((r: { route: string }) => r.route)).toEqual(['/about']);
    expect(pack.leftOutRoutes).toEqual(['/contact', '/pricing']);
    expect(idsOf(pack.invariants)).toEqual(['about', 'pricing']);
  });

  it('several --tag are a union', async () => {
    const fx = await tagged();

    expect((await review(fx.cwd, [fx.dir, '--tag', 'shop', '--tag', 'support'])).code).toBe(0);

    const pack = await packJson(fx);
    expect(pack.routes.map((r: { route: string }) => r.route)).toEqual(['/contact', '/pricing']);
    expect(idsOf(pack.refreshable)).toEqual(['contact', 'pricing']);
  });

  it('a judge-only pack keeps only the invariants of the tagged specs', async () => {
    const fx = await tagged();

    expect((await review(fx.cwd, [fx.dir, '--judge-only', '--tag', 'shop'])).code).toBe(0);

    expect(idsOf((await packJson(fx)).invariants)).toEqual(['pricing']);
  });

  it('a tag no spec carries exits 2 with the tags in use, and writes no pack', async () => {
    const fx = await tagged();
    const r = await review(fx.cwd, [fx.dir, '--tag', 'nope']);

    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: --tag "nope" matches no spec. Tags in use: shop, support\n' });
    expect(await readOptional(join(fx.dir, 'review', 'pack.json'))).toBeNull();
  });

  it('exits 2 and says so when no route of a tagged spec is among the pages of the run', async () => {
    const fx = await tagged();
    await writeFile(join(fx.specsDir, 'ghost.md'), '---\nroute: /ghost\npurpose: A page the run never visited.\ntags: [orphan]\nstatus: approved\n---\n');

    const r = await review(fx.cwd, [fx.dir, '--tag', 'orphan']);

    expect(r).toEqual({ code: 2, stdout: '', stderr: `error: no page with a screenshot to review in ${fx.dir}: no route of a spec with --tag "orphan" is among the pages of the run\n` });
    expect(await readOptional(join(fx.dir, 'review', 'pack.json'))).toBeNull();
  });

  it('a judge-only pack for a tag whose specs have no invariant to judge says which tag, not that the run has no judgeInputs', async () => {
    const fx = await tagged();
    const r = await review(fx.cwd, [fx.dir, '--judge-only', '--tag', 'support']);

    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: nothing to judge: no invariants to judge: none of the specs with --tag "support" is among the invariants this run could not judge\n' });
  });

  it('exits 2 when the project has no config, so no spec could be loaded', async () => {
    const fx = await fixture({ config: false, specs: false });
    const r = await review(fx.cwd, [fx.dir, '--tag', 'shop']);

    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: --tag needs the specs of the project, and none could be loaded\n' });
  });

  it.each([
    ['--ingest', ['--ingest', 'a.json'], 'error: --tag cannot be used with --ingest\n'],
    ['--not-run', ['--not-run', 'declined'], 'error: --not-run cannot be used with --tag\n'],
  ])('exits 2 together with %s', async (_flag, args, message) => {
    const fx = await tagged();
    const r = await review(fx.cwd, [fx.dir, ...args, '--tag', 'shop']);

    expect(r).toEqual({ code: 2, stdout: '', stderr: message });
  });
});

describe('the pack loads the project config and specs on every run', () => {
  const BROKEN = '---\nroute: [unclosed\n---\nbody\n';

  it('warns about a spec file that does not parse for a run with no judgeInputs, and still builds the pack', async () => {
    const fx = await fixture();
    await writeFile(join(fx.specsDir, 'broken.md'), BROKEN);
    const r = await review(fx.cwd, [fx.dir]);

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`warning: 1 spec file(s) in ${SPECS_REL} are invalid and were not read: they are not offered for refresh\n`);
    expect((await packJson(fx)).refreshable.map((s: { specId: string }) => s.specId)).toEqual(['about', 'contact', 'pricing']);
  });

  it('loads no config with --no-spec-refresh and no judgeInputs, so the same broken file gives no warning', async () => {
    const fx = await fixture();
    await writeFile(join(fx.specsDir, 'broken.md'), BROKEN);
    const r = await review(fx.cwd, [fx.dir, '--no-spec-refresh']);

    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
  });

  it('says nothing and offers nothing for a run in a folder with no config', async () => {
    const fx = await fixture({ config: false, specs: false });
    const r = await review(fx.cwd, [fx.dir]);

    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    const pack = await packJson(fx);
    expect(pack.refreshable).toEqual([]);
    expect(pack.configPath).toBeNull();
  });
});

describe('review --ingest refreshes specs', () => {
  it('rewrites a draft in place, stamps reviewed with the day the run started, and keeps status draft', async () => {
    const fx = await withPack();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(TODAY);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', purpose: 'Show the plans with monthly prices', summary: 'The pricing page lists three plans.' }]));

    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`${join(fx.dir, 'report.html')}\n`);
    expect(r.stderr).toBe(`spec pricing: refreshed purpose, summary (draft, ${YAML_REL})\n1 spec file changed in your repository: ${YAML_REL}\n`);
    const mark = '# from: ai (claude-code, 2026-12-06)';
    expect(await read(fx.yamlPath)).toBe(`${LEGEND}

pricing:
  route: /pricing
  purpose: Show the plans with monthly prices ${mark}
  summary: The pricing page lists three plans. ${mark}
  flows:
    # from: ai (claude-code, 2026-01-01)
    - id: buy
      steps:
        - Click "Choose Pro"
        - Click "Pay now"
      expect: shows "Thanks"
    - id: compare
      steps:
        - Click "Compare plans"
  invariants:
    # from: ai (claude-code, 2026-01-01)
    - Prices are in dollars
    - The plan cards line up
    - The Pro card says "Best value"
  status: draft
  reviewed:
    at: ${STARTED_DAY}
    model: claude-haiku-5-5
    harness: claude-code
about:
  route: /about
  purpose: Who we are
  status: draft
`);
    const report = await readJson(join(fx.dir, 'report.json'));
    expect(report.review.reviewer).toEqual(REVIEWER);
  });

  it('leaves the two flows and three invariants of a draft as they were when an update names only the summary', async () => {
    const fx = await withPack();
    const before = (await loadSpecs(fx.specsDir, fx.cwd)).specs.find((s) => s.id === 'pricing');

    expect((await ingest(fx, answerOf([{ specId: 'pricing', summary: 'Only the summary changes.' }]))).code).toBe(0);

    const after = (await loadSpecs(fx.specsDir, fx.cwd)).specs.find((s) => s.id === 'pricing');
    expect(before?.frontmatter.flows).toHaveLength(2);
    expect(before?.frontmatter.invariants).toHaveLength(3);
    expect(after?.frontmatter.flows).toEqual(before?.frontmatter.flows);
    expect(after?.frontmatter.invariants).toEqual(before?.frontmatter.invariants);
    expect(after?.frontmatter.summary).toBe('Only the summary changes.');
    expect(after?.frontmatter.status).toBe('draft');
  });

  it('leaves an approved spec byte for byte and writes one proposal', async () => {
    const fx = await withPack();
    const before = await sameText([fx.mdPath]);

    const r = await ingest(fx, answerOf([{ specId: 'contact', purpose: 'How to reach the support team' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec contact: proposal for an approved spec (purpose); ${showWith(fx)}\n`);
    expect(await sameText([fx.mdPath])).toEqual(before);
    const file = await proposalsOf(fx);
    expect(file.proposals).toEqual([
      expect.objectContaining({ specId: 'contact', relFile: MD_REL, status: 'approved', why: 'approved', changes: [{ field: 'purpose', before: 'How to reach us', after: 'How to reach the support team' }] }),
    ]);
    expect(file.stamp).toEqual({ at: STARTED_DAY, model: 'claude-haiku-5-5', harness: 'claude-code' });
  });

  it('keeps the bytes of a draft whose purpose is marked from: you, and proposes the update', async () => {
    const fx = await fixture();
    await writeFile(fx.yamlPath, SPECS_YAML.replace('# from: ai (claude-code, 2026-01-01)\n  flows', '# from: you\n  flows'));
    expect((await review(fx.cwd, [fx.dir])).code).toBe(0);
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', purpose: 'A new purpose', summary: 'A new summary' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec pricing: proposal (purpose, summary): purpose is marked as yours (# from: you, or no mark); ${showWith(fx)}\n`);
    expect(await sameText([fx.yamlPath])).toEqual(before);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'pricing', status: 'draft', why: 'yours', yours: ['purpose'] })]);
  });

  it('keeps the bytes of a draft whose purpose has no mark, and proposes the update', async () => {
    const fx = await withPack();
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'about', purpose: 'About our company' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec about: proposal (purpose): purpose is marked as yours (# from: you, or no mark); ${showWith(fx)}\n`);
    expect(await sameText([fx.yamlPath])).toEqual(before);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'about', why: 'yours', yours: ['purpose'] })]);
  });

  it('keeps the bytes of a draft that signs in, and proposes an update that quotes the account (why auth)', async () => {
    const fx = await fixture();
    await writeFile(fx.yamlPath, SPECS_YAML.replace('  status: draft\nabout:', '  auth: member\n  status: draft\nabout:'));
    expect((await review(fx.cwd, [fx.dir])).code).toBe(0);
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'Shows the orders of the test account.' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec pricing: proposal (summary): its page was read signed in (the spec or the run signs in), so its text may quote the account, and every change needs your yes; ${showWith(fx)}\n`);
    expect(await sameText([fx.yamlPath])).toEqual(before);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'pricing', status: 'draft', why: 'auth' })]);
  });

  it('keeps the real secret of a draft when the model keeps the masked item beside a new one: a proposal that says so, nothing written', async () => {
    // built from parts at run time (D283): no committed file holds a secret-shaped string
    const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const fx = await fixture();
    await writeFile(fx.yamlPath, SPECS_YAML.replace('- Prices are in dollars', `- Never print ${awsKey}`));
    expect((await review(fx.cwd, [fx.dir])).code).toBe(0);
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', invariants: ['Never print AKIA…REDACTED', 'The plan cards line up', 'The Pro card says "Best value"', 'Prices are in dollars'] }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec pricing: proposal (invariants): it keeps a masked value, and accepting it writes the mask in place of the real value; ${showWith(fx)}\n`);
    const after = await read(fx.yamlPath);
    expect(after).toContain(awsKey);
    expect(after).not.toContain('REDACTED');
    expect(await sameText([fx.yamlPath])).toEqual(before);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'pricing', why: 'masked' })]);
  });

  it('writes the same draft in place when the model drops the masked item (control for the two tests above)', async () => {
    const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const fx = await fixture();
    await writeFile(fx.yamlPath, SPECS_YAML.replace('- Prices are in dollars', `- Never print ${awsKey}`));
    expect((await review(fx.cwd, [fx.dir])).code).toBe(0);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', invariants: ['The plan cards line up', 'Prices are in dollars'] }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec pricing: refreshed invariants (draft, ${YAML_REL})\n1 spec file changed in your repository: ${YAML_REL}\n`);
    expect(await read(fx.yamlPath)).not.toContain(awsKey);
  });

  it('proposes a refreshed flow that says "Click Delete account", and the draft keeps its bytes', async () => {
    const fx = await withPack();
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', flows: [{ id: 'buy', steps: ['Click Delete account'] }] }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec pricing: proposal (flows): it changes the flows, and a flow change always needs your yes; ${showWith(fx)}\n`);
    expect(await sameText([fx.yamlPath])).toEqual(before);
    const [proposal] = (await proposalsOf(fx)).proposals;
    expect(proposal).toMatchObject({ specId: 'pricing', why: 'flows' });
    expect(proposal?.changes).toEqual([expect.objectContaining({ field: 'flows', after: [{ id: 'buy', steps: ['Click Delete account'] }] })]);
  });

  it('refreshes nothing for an answer attached from another project, with a line, and still stores the review', async () => {
    const fx = await withPack();
    const other = await fixture();
    const before = await sameText([other.yamlPath, other.mdPath, fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'Text for the wrong project' }]), [], other.cwd);

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec pricing: not refreshed: this pack was built for another project (${join(fx.cwd, 'smokejumper.config.mjs')})\n`);
    expect(await sameText([other.yamlPath, other.mdPath, fx.yamlPath])).toEqual(before);
    expect((await readJson(join(fx.dir, 'report.json'))).review.reviewer).toEqual(REVIEWER);
    expect((await proposalsOf(fx)).proposals).toEqual([]);
  });

  it('refreshes nothing when another config file of the same folder, with the same specs folder, is given with --config', async () => {
    const fx = await withPack();
    await writeFile(join(fx.cwd, 'alt.config.mjs'), CONFIG);
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'Text for the other config' }]), ['--config', 'alt.config.mjs']);

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec pricing: not refreshed: this pack was built for another project (${join(fx.cwd, 'smokejumper.config.mjs')})\n`);
    expect(await sameText([fx.yamlPath])).toEqual(before);
  });

  it('refreshes nothing when the pack recorded another specs folder than the one the config resolves to', async () => {
    const fx = await withPack();
    const pack = await packJson(fx);
    await writeFile(join(fx.dir, 'review', 'pack.json'), JSON.stringify({ ...pack, project: { ...pack.project, specsDir: join(fx.cwd, 'elsewhere', 'specs') } }));
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'Text for another folder' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toContain('spec pricing: not refreshed: this pack was built for another project');
    expect(await sameText([fx.yamlPath])).toEqual(before);
  });

  it('refreshes nothing when the specs folder cannot be read now, says so, and still stores the review', async () => {
    const fx = await withPack();
    await rm(fx.specsDir, { recursive: true });
    await writeFile(fx.specsDir, 'this is a file where the specs folder was');

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'Text for a folder that is gone' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/^warning: spec refresh skipped: .*\nspec pricing: not refreshed: the project's specs could not be loaded\n$/);
    expect((await readJson(join(fx.dir, 'report.json'))).review.reviewer).toEqual(REVIEWER);
  });

  it('stamps today and warns when the start time of the run is not a date', async () => {
    const fx = await withPack({ startedAt: 'last tuesday' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(TODAY);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'A summary.' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`warning: the run's start time is not a date; reviewed.at is today's date\nspec pricing: refreshed summary (draft, ${YAML_REL})\n1 spec file changed in your repository: ${YAML_REL}\n`);
    expect(await read(fx.yamlPath)).toContain('  reviewed:\n    at: 2027-01-15\n');
  });

  it('writes every file an ingest without specUpdates wrote before, and spec-proposals.json beside them', async () => {
    const plain = await withPack({}, ['--no-spec-refresh']);
    const refreshing = await withPack();

    expect((await ingest(plain, answerOf())).code).toBe(0);
    expect((await ingest(refreshing, answerOf())).code).toBe(0);

    const namesOf = async (fx: Fixture) => (await readdir(fx.dir)).sort();
    const before = await namesOf(plain);
    expect(before).toEqual(expect.arrayContaining(['report.html', 'report.json', 'summary.md', 'review']));
    expect(before).not.toContain('spec-proposals.json');
    expect(await namesOf(refreshing)).toEqual([...before, 'spec-proposals.json'].sort());
  });

  it('writes an empty proposal list for an answer without specUpdates, and says nothing on stderr', async () => {
    const fx = await withPack();
    const specsBefore = await sameText([fx.yamlPath, fx.mdPath]);

    const r = await ingest(fx, answerOf());

    expect(r).toEqual({ code: 0, stdout: `${join(fx.dir, 'report.html')}\n`, stderr: '' });
    expect((await proposalsOf(fx)).proposals).toEqual([]);
    expect(await sameText([fx.yamlPath, fx.mdPath])).toEqual(specsBefore);
  });

  it('prints the report path alone on stdout, whatever the updates did', async () => {
    const fx = await withPack();
    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'S' }, { specId: 'contact', purpose: 'P' }, { specId: 'about', purpose: 'Q' }]));

    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`${join(fx.dir, 'report.html')}\n`);
  });

  it('writes a secret shape in an update redacted', async () => {
    // built from parts at run time (D283): no committed file holds a secret-shaped string
    const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const fx = await withPack();

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: `Use the key ${awsKey} to sign in` }, { specId: 'contact', purpose: `Ask for ${awsKey}` }]));

    expect(r.code).toBe(0);
    const files = [await read(fx.yamlPath), await read(join(fx.dir, 'spec-proposals.json')), await read(join(fx.dir, 'report.json')), r.stderr];
    for (const text of files) expect(text).not.toContain(awsKey);
    expect(files[0]).toContain('Use the key AKIA…REDACTED to sign in');
    expect(files[1]).toContain('Ask for AKIA…REDACTED');
  });
});

describe('review --ingest stores the review before it touches a spec', () => {
  it('stores a judgment of invariant 0 with the text the pack froze when the same answer replaces the invariants', async () => {
    const judgeInput = { specId: 'pricing', route: '/pricing', url: 'http://localhost:3100/pricing', viewport: 1440, screenshot: 'screenshots/pricing@1440.png', snapshot: 'snapshots/pricing@1440.yml', reason: 'no model' as const };
    const fx = await withPack({ report: { judgeInputs: [judgeInput] } });
    const judgments = [0, 1, 2].map((index) => ({ specId: 'pricing', index, verdict: 'pass', reason: `Reason ${index}` }));

    const r = await ingest(fx, answerOf([{ specId: 'pricing', invariants: ['Totals include tax', 'The page has a heading'] }], { judgments }));

    expect(r.code).toBe(0);
    const stored = (await readJson(join(fx.dir, 'report.json'))).review.judgments;
    expect(stored.map((j: { invariant: string }) => j.invariant)).toEqual(['Prices are in dollars', 'The plan cards line up', 'The Pro card says "Best value"']);
    const specs = (await loadSpecs(fx.specsDir, fx.cwd)).specs.find((s) => s.id === 'pricing');
    expect(specs?.frontmatter.invariants).toEqual(['Totals include tax', 'The page has a heading']);
  });

  it('does not overwrite a spec edited after the pack, and still stores the review', async () => {
    const fx = await withPack();
    const edited = SPECS_YAML.replace('Show the plans and their prices', 'Show the plans, edited by hand');
    await writeFile(fx.yamlPath, edited);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'A summary of the old spec' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec pricing: not refreshed: the spec changed since the pack was built; run smokejumper review ${shellQuote(fx.dir)} again\n`);
    expect(await read(fx.yamlPath)).toBe(edited);
    expect((await readJson(join(fx.dir, 'report.json'))).review.reviewer).toEqual(REVIEWER);
  });

  it('reports a spec file that is gone since the pack, and never fails the review', async () => {
    const fx = await withPack();
    await writeFile(fx.yamlPath, 'about:\n  route: /about\n  purpose: Who we are\n  status: draft\n');

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'A summary.' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).toBe('spec pricing: not refreshed: the pack offered this spec and the project has no spec with that id now\n');
  });
});

describe('review --ingest with an answer that is not accepted', () => {
  it('exits 2 and writes nothing when an update names a spec the pack did not offer, naming the JSON path', async () => {
    const fx = await withPack();
    const files = [fx.yamlPath, fx.mdPath, join(fx.dir, 'report.json'), join(fx.dir, 'report.html'), join(fx.dir, 'summary.md'), join(fx.dir, 'spec-proposals.json')];
    const before = await sameText(files);
    const bad = answerOf([{ specId: 'pricing', summary: 'Fine.' }, { specId: 'ghost', summary: 'No such spec.' }]);

    const r = await ingest(fx, bad);

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('specUpdates[1].specId: "ghost" is not a spec this pack offers');
    expect(r.stderr).toContain(join(fx.dir, 'review', 'answer.json'));
    expect(await sameText(files)).toEqual(before);
    // positive control: the same answer with the id of an offered spec is accepted, so the refusal above came from the id
    const good = answerOf([{ specId: 'pricing', summary: 'Fine.' }, { specId: 'about', summary: 'Also fine.' }]);
    expect((await ingest(fx, good)).code).toBe(0);
  });

  it.each([
    ['spec-proposals.json is a folder', async (dir: string) => mkdir(join(dir, 'spec-proposals.json'))],
    ['summary.md is a link', async (dir: string) => rm(join(dir, 'summary.md')).then(() => symlink(join(dir, 'report.html'), join(dir, 'summary.md')))],
  ])('exits 2 before it rewrites a spec when %s', async (_name, spoil) => {
    const fx = await withPack();
    await spoil(fx.dir);
    const before = await sameText([fx.yamlPath, fx.mdPath, join(fx.dir, 'report.json')]);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'A summary that must not be written.' }]));

    expect(r.code).toBe(2);
    expect(r.stderr).not.toContain('spec pricing');
    expect(await sameText([fx.yamlPath, fx.mdPath, join(fx.dir, 'report.json')])).toEqual(before);
  });

  it('exits 2 and writes nothing for an update with a field outside the six, and for an invalid value', async () => {
    const fx = await withPack();
    const files = [fx.yamlPath, join(fx.dir, 'report.json'), join(fx.dir, 'spec-proposals.json')];
    const before = await sameText(files);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', status: 'approved' }, { specId: 'about', criticality: 'urgent' }]));

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('specUpdates[0].status: unknown key');
    expect(r.stderr).toContain('specUpdates[1].criticality');
    expect(await sameText(files)).toEqual(before);
  });

  it('lists the errors of the review before the errors of specUpdates', async () => {
    const fx = await withPack();
    const badFinding = { route: '/nowhere', category: 'wording', severity: 'low', confidence: 'low', title: 'T', detail: 'd', evidence: 'e' };

    const r = await ingest(fx, answerOf([{ specId: 'ghost', summary: 'S' }], { findings: [badFinding] }));

    expect(r.code).toBe(2);
    const at = (text: string) => r.stderr.indexOf(text);
    expect(at('findings[0]')).toBeGreaterThan(-1);
    expect(at('specUpdates[0]')).toBeGreaterThan(at('findings[0]'));
  });

  it('exits 2 for an answer with specUpdates when the project has no spec for the routes of the pack', async () => {
    const fx = await withPack({ specs: false });

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'S' }]));

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('specUpdates: this pack offers no specs to refresh');
  });
});

describe('review --ingest twice', () => {
  it('changes nothing the second time and says already up to date', async () => {
    const fx = await withPack();
    const answer = answerOf([{ specId: 'pricing', summary: 'A summary.' }, { specId: 'contact', purpose: 'How to reach the team' }]);

    const first = await ingest(fx, answer);
    const afterFirst = await sameText([fx.yamlPath, fx.mdPath, join(fx.dir, 'spec-proposals.json')]);
    const second = await ingest(fx, answer);

    expect(first.stderr).toBe(`spec pricing: refreshed summary (draft, ${YAML_REL})\nspec contact: proposal for an approved spec (purpose); ${showWith(fx)}\n1 spec file changed in your repository: ${YAML_REL}\n`);
    expect(second.code).toBe(0);
    expect(second.stderr).toBe(`spec pricing: already up to date\nspec contact: proposal for an approved spec (purpose); ${showWith(fx)}\n`);
    expect(await sameText([fx.yamlPath, fx.mdPath, join(fx.dir, 'spec-proposals.json')])).toEqual(afterFirst);
  });
});

// Security review after T9 (B2, D356): a run that signs in by header, basic auth or a saved sign-in reads every page of it signed in,
// so a draft with no `auth` of its own is refreshed by proposal, as a draft with `auth` is.
describe('review --ingest of a run that signs in proposes, never writes in place (D356)', () => {
  const UPDATE = [{ specId: 'pricing', summary: 'Shows the orders of the test account.' }];
  const configWith = (http: string): string => `export default { baseURL: 'http://127.0.0.1:1', framework: 'generic', http: ${http} };\n`;
  const SIGNED_IN_LINE = (fx: Fixture): string => `spec pricing: proposal (summary): its page was read signed in (the spec or the run signs in), so its text may quote the account, and every change needs your yes; ${showWith(fx)}\n`;

  async function inEnv(cwd: string, args: string[], env: Record<string, string>) {
    const f = fakeIo(cwd, env);
    const code = await runCli(['review', ...args], f.io);
    return { code, stderr: f.stderr() };
  }
  async function ingestIn(fx: Fixture, env: Record<string, string>) {
    const file = join(fx.dir, 'review', 'answer.json');
    await mkdir(join(fx.dir, 'review'), { recursive: true });
    await writeFile(file, JSON.stringify(answerOf(UPDATE)));
    return inEnv(fx.cwd, [fx.dir, '--ingest', file], env);
  }
  /** A project whose config carries `http` (or none), with the pack built in `packEnv`. */
  async function packed(http: string | null, packEnv: Record<string, string> = {}, opts: FixtureOptions = {}): Promise<Fixture> {
    const fx = await fixture(opts);
    if (http !== null) await writeFile(join(fx.cwd, 'smokejumper.config.mjs'), configWith(http));
    expect((await inEnv(fx.cwd, [fx.dir], packEnv)).code).toBe(0);
    return fx;
  }

  it.each([
    ['http.headers', '{ headers: { "x-vercel-protection-bypass": "s3cr3t-token" } }'],
    ['http.credentials', '{ credentials: { username: "u", password: "p" } }'],
  ])('keeps the bytes of a draft with no auth and proposes the update when the config has %s', async (_name, http) => {
    const fx = await packed(http);
    const before = await sameText([fx.yamlPath]);

    const r = await ingestIn(fx, {});

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(SIGNED_IN_LINE(fx));
    expect(await sameText([fx.yamlPath])).toEqual(before);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'pricing', status: 'draft', why: 'auth' })]);
  });

  it('proposes when SMOKEJUMPER_HEADERS is set at the ingest, and the config has no http', async () => {
    const fx = await packed(null);
    const before = await sameText([fx.yamlPath]);

    const r = await ingestIn(fx, { SMOKEJUMPER_HEADERS: 'x-bypass: t' });

    expect(r.stderr).toBe(SIGNED_IN_LINE(fx));
    expect(await sameText([fx.yamlPath])).toEqual(before);
  });

  it('proposes when only the pack was built with the access, and the ingest runs without the variable', async () => {
    const fx = await packed(null, { SMOKEJUMPER_HEADERS: 'x-bypass: t' });
    const before = await sameText([fx.yamlPath]);

    const r = await ingestIn(fx, {});

    expect((await packJson(fx)).access).toBe(true);
    expect(r.stderr).toBe(SIGNED_IN_LINE(fx));
    expect(await sameText([fx.yamlPath])).toEqual(before);
  });

  it('proposes when the run holds a signed-in safety entry, with no http in the config', async () => {
    const base = richReport();
    const fx = await packed(null, {}, { report: { run: { ...base.run, id: RUN_ID, safety: { skippedPaths: ['/logout'], more: 0 } } } });
    const before = await sameText([fx.yamlPath]);

    const r = await ingestIn(fx, {});

    expect((await packJson(fx)).access).toBe(true);
    expect(r.stderr).toBe(SIGNED_IN_LINE(fx));
    expect(await sameText([fx.yamlPath])).toEqual(before);
  });

  // D357 (R1): `run.httpAccess` is the run's own record, so `review` and `review --ingest` read it and not the environment of the later command
  it('proposes when the run sent a header (run.httpAccess), and neither the pack nor the ingest has the config or the variable', async () => {
    const base = richReport();
    const fx = await packed(null, {}, { report: { run: { ...base.run, id: RUN_ID, httpAccess: true } } });
    const before = await sameText([fx.yamlPath]);

    const r = await ingestIn(fx, {});

    expect((await packJson(fx)).access, 'the pack records what the run did').toBe(true);
    expect(r.stderr).toBe(SIGNED_IN_LINE(fx));
    expect(await sameText([fx.yamlPath])).toEqual(before);
  });

  it('proposes when only the run record holds the access: pack.json lost its key and the ingest has neither config nor variable', async () => {
    const base = richReport();
    const fx = await packed(null, {}, { report: { run: { ...base.run, id: RUN_ID, httpAccess: true } } });
    const { access, ...rest } = await packJson(fx);
    await writeFile(join(fx.dir, 'review', 'pack.json'), JSON.stringify(rest));
    const before = await sameText([fx.yamlPath]);

    const r = await ingestIn(fx, {});

    expect(access, 'positive control: the pack had recorded the access').toBe(true);
    expect((await packJson(fx)).access).toBeUndefined();
    expect(r.stderr).toBe(SIGNED_IN_LINE(fx));
    expect(await sameText([fx.yamlPath])).toEqual(before);
  });

  it('proposes when only the run record holds the access: pack.json lost its key and the run has a safety entry (the ingest reads the run alone)', async () => {
    const base = richReport();
    const fx = await packed(null, {}, { report: { run: { ...base.run, id: RUN_ID, safety: { skippedPaths: ['/logout'], more: 0 } } } });
    const { access, ...rest } = await packJson(fx);
    await writeFile(join(fx.dir, 'review', 'pack.json'), JSON.stringify(rest));
    const before = await sameText([fx.yamlPath]);

    const r = await ingestIn(fx, {});

    expect(access, 'positive control: the pack had recorded the access').toBe(true);
    expect((await packJson(fx)).access).toBeUndefined();
    expect(r.stderr).toBe(SIGNED_IN_LINE(fx));
    expect(await sameText([fx.yamlPath])).toEqual(before);
  });

  it('proposes when pack.json lost its access key (a hand edit, a pack of an older tool) and the config sends a header', async () => {
    const fx = await packed('{ headers: { "x-a": "b" } }');
    const { access, ...rest } = await packJson(fx);
    await writeFile(join(fx.dir, 'review', 'pack.json'), JSON.stringify(rest));
    const before = await sameText([fx.yamlPath]);

    const r = await ingestIn(fx, {});

    expect(access, 'positive control: the pack had recorded the access').toBe(true);
    expect((await packJson(fx)).access).toBeUndefined();
    expect(r.stderr).toBe(SIGNED_IN_LINE(fx));
    expect(await sameText([fx.yamlPath])).toEqual(before);
  });

  it('control: with no http at all the same update rewrites the draft in place and the pack records no access', async () => {
    const fx = await packed(null);

    const r = await ingestIn(fx, {});

    expect(await packJson(fx)).not.toHaveProperty('access');
    expect(r.stderr).toBe(`spec pricing: refreshed summary (draft, ${YAML_REL})\n1 spec file changed in your repository: ${YAML_REL}\n`);
    expect(await read(fx.yamlPath)).toContain('summary: Shows the orders of the test account.');
  });

  it('control: http.ignoreHTTPSErrors alone sends nothing, so the draft is rewritten in place', async () => {
    const fx = await packed('{ ignoreHTTPSErrors: true }');

    const r = await ingestIn(fx, {});

    expect(await packJson(fx)).not.toHaveProperty('access');
    expect(r.stderr).toBe(`spec pricing: refreshed summary (draft, ${YAML_REL})\n1 spec file changed in your repository: ${YAML_REL}\n`);
  });

  it('control: an empty http.headers sends nothing, so the draft is rewritten in place', async () => {
    const fx = await packed('{ headers: {} }');

    const r = await ingestIn(fx, { SMOKEJUMPER_HEADERS: ' ' });

    expect(await packJson(fx)).not.toHaveProperty('access');
    expect(r.stderr).toBe(`spec pricing: refreshed summary (draft, ${YAML_REL})\n1 spec file changed in your repository: ${YAML_REL}\n`);
  });
});

// D357 (R2, N1): two specs of one route that are read at different urls, one signed in. The pack shows one page of the route;
// only the spec of that page is offered, so the text of the signed-in page never reaches the draft that was read anonymously.
describe('review --ingest of a route whose specs are read at different urls (D357)', () => {
  const ORDERS_YAML = `orders-member:
  route: /orders/[id]
  url: /orders/1
  purpose: The orders of a member # from: ai (claude-code, 2026-01-01)
  auth: user
  status: draft
orders-demo:
  route: /orders/[id]
  url: /orders/2
  purpose: The orders of the demo shop # from: ai (claude-code, 2026-01-01)
  status: draft
`;
  const ordersPage = (n: number, viewport: number): PageResult => ({
    ...pg('/orders/x', viewport),
    route: '/orders/[id]',
    url: `http://localhost:3100/orders/${n}`,
    screenshot: `screenshots/orders-${n}@${viewport}.png`,
    snapshot: `snapshots/orders-${n}@${viewport}.yml`,
  });
  async function ordersFixture(): Promise<Fixture> {
    const fx = await fixture({ report: { pages: [1, 2].flatMap((n) => [375, 1440].map((w) => ordersPage(n, w))) } });
    await writeFile(fx.yamlPath, ORDERS_YAML);
    expect((await review(fx.cwd, [fx.dir])).code).toBe(0);
    return fx;
  }

  it('offers the spec of the page the pack shows, and an update of the other spec is refused as a spec the pack does not offer', async () => {
    const fx = await ordersFixture();
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'orders-demo', purpose: 'The orders of Ada Lovelace, 12 Main Street' }]));

    expect((await packJson(fx)).refreshable.map((s: { specId: string }) => s.specId)).toEqual(['orders-member']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('specUpdates[0].specId: "orders-demo" is not a spec this pack offers');
    expect(await sameText([fx.yamlPath])).toEqual(before);
  });

  it('proposes the update of the offered spec, which has auth (positive control: the pack offers it and the ingest applies the rule)', async () => {
    const fx = await ordersFixture();
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'orders-member', purpose: 'The orders of Ada Lovelace' }]));

    expect(r.code).toBe(0);
    expect(await sameText([fx.yamlPath])).toEqual(before);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'orders-member', status: 'draft', why: 'auth' })]);
  });

  // D358 (B1, B3): with --variants the pack shows both pages in one entry and offers both specs, and the model that read the
  // signed-in page writes the update of the anonymous draft: the pack, and the ingest from the run's own pages, treat it as signed in
  const ADA = 'The orders of Ada Lovelace, 12 Main Street';
  const withSpecIds = (page: PageResult): PageResult => ({ ...page, specId: page.url.endsWith('/1') ? 'orders-member' : 'orders-demo' });
  async function variantsFixture(yaml: string = ORDERS_YAML): Promise<Fixture> {
    const fx = await fixture({ report: { pages: [1, 2].flatMap((n) => [375, 1440].map((w) => withSpecIds(ordersPage(n, w)))) } });
    await writeFile(fx.yamlPath, yaml);
    expect((await review(fx.cwd, [fx.dir, '--variants', '2'])).code).toBe(0);
    return fx;
  }

  it('proposes the update of the anonymous draft that shares the route with an auth spec when the pack shows both pages (--variants 2)', async () => {
    const fx = await variantsFixture();
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'orders-demo', purpose: ADA }]));

    expect((await packJson(fx)).refreshable.map((s: { specId: string }) => s.specId), 'positive control: the pack offers the draft').toEqual(['orders-demo', 'orders-member']);
    expect(r.code).toBe(0);
    expect(await sameText([fx.yamlPath])).toEqual(before);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'orders-demo', status: 'draft', why: 'auth' })]);
  });

  it('proposes it also when pack.json lost its access key and offers the draft alone: the ingest reads the run pages that a spec with auth read', async () => {
    const fx = await variantsFixture();
    const { access, ...rest } = await packJson(fx);
    const draftOnly = rest.refreshable.filter((s: { specId: string }) => s.specId === 'orders-demo');
    await writeFile(join(fx.dir, 'review', 'pack.json'), JSON.stringify({ ...rest, refreshable: draftOnly }));
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'orders-demo', purpose: ADA }]));

    expect(access, 'positive control: the pack had recorded the access').toBe(true);
    expect(draftOnly).toHaveLength(1);
    expect(r.code).toBe(0);
    expect(await sameText([fx.yamlPath])).toEqual(before);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'orders-demo', why: 'auth' })]);
  });

  it('proposes it also when pack.json lost its access key and the run pages name no spec: the pack offered a spec that has auth', async () => {
    const fx = await ordersFixture();
    expect((await review(fx.cwd, [fx.dir, '--variants', '2'])).code).toBe(0);
    const { access, ...rest } = await packJson(fx);
    await writeFile(join(fx.dir, 'review', 'pack.json'), JSON.stringify(rest));
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'orders-demo', purpose: ADA }]));

    expect(access, 'positive control: the pack had recorded the access').toBe(true);
    expect(rest.refreshable.map((s: { specId: string }) => s.specId)).toEqual(['orders-demo', 'orders-member']);
    expect(r.code).toBe(0);
    expect(await sameText([fx.yamlPath])).toEqual(before);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'orders-demo', why: 'auth' })]);
  });

  it('writes the draft in place when the same two specs have no auth (control: the pack records no access)', async () => {
    const fx = await variantsFixture(ORDERS_YAML.replace('  auth: user\n', ''));

    const r = await ingest(fx, answerOf([{ specId: 'orders-demo', purpose: 'The orders of the demo shop, listed.' }]));

    expect(await packJson(fx)).not.toHaveProperty('access');
    expect(r.stderr).toBe(`spec orders-demo: refreshed purpose (draft, ${YAML_REL})\n1 spec file changed in your repository: ${YAML_REL}\n`);
    expect(await read(fx.yamlPath)).toContain('purpose: The orders of the demo shop, listed.');
  });
});

// D358 (B4): the writer refuses a signed-in spec or a kept mask in the bytes it replaces, so a file that changed between the
// plan and the write (the plan used the specs as the caller loaded them) is still never written; the item is then a proposal that
// `spec accept` can apply, as a `marked-yours` race is, and not a refusal with nothing to accept.
describe('refreshSpecs when the spec file changed between the plan and the write (D358)', () => {
  const AWS_KEY = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');

  async function raced(editFile: (yaml: string) => string, update: Record<string, unknown>) {
    const fx = await withPack();
    const stale = (await loadSpecs(fx.specsDir, fx.cwd)).specs;
    const packed = await readPackedRefresh(fx.dir);
    await writeFile(fx.yamlPath, editFile(SPECS_YAML));
    const before = await read(fx.yamlPath);
    const f = fakeIo(fx.cwd);
    const out = await refreshSpecs({ dir: fx.dir, evidenceAt: '2026-12-06T09:00:00.000Z', source: 'review', packed, specs: stale, updates: [update as never], reviewer: REVIEWER, io: f.io, options: {} });
    return { fx, before, out, stderr: f.stderr() };
  }

  it('turns a refusal for a spec that gained auth into a proposal with why auth, and leaves the bytes', async () => {
    const { fx, before, out, stderr } = await raced((y) => y.replace('  status: draft\nabout:', '  auth: user\n  status: draft\nabout:'), { specId: 'pricing', summary: 'Shows the orders of the test account.' });

    expect(await read(fx.yamlPath)).toBe(before);
    expect(out.changed).toEqual([]);
    expect(JSON.parse(out.proposals as string).proposals).toEqual([expect.objectContaining({ specId: 'pricing', status: 'draft', why: 'auth' })]);
    expect(stderr).toBe(`spec pricing: proposal (summary): its page was read signed in (the spec or the run signs in), so its text may quote the account, and every change needs your yes; ${showWith(fx)}\n`);
  });

  it('turns a refusal for a kept mask into a proposal with why masked, and leaves the real secret', async () => {
    const { fx, before, out, stderr } = await raced((y) => y.replace('- Prices are in dollars', `- Never print ${AWS_KEY}`), { specId: 'pricing', invariants: ['Never print AKIA…REDACTED', 'The plan cards line up'] });

    expect(before).toContain(AWS_KEY);
    expect(await read(fx.yamlPath)).toBe(before);
    expect(JSON.parse(out.proposals as string).proposals).toEqual([expect.objectContaining({ specId: 'pricing', why: 'masked' })]);
    expect(stderr).toBe(`spec pricing: proposal (invariants): it keeps a masked value, and accepting it writes the mask in place of the real value; ${showWith(fx)}\n`);
  });

  it('writes the draft in place when nothing changed in the file (control)', async () => {
    const { fx, out, stderr } = await raced((y) => y, { specId: 'pricing', summary: 'Shows the orders of the test account.' });

    expect(out.changed).toEqual([YAML_REL]);
    expect(JSON.parse(out.proposals as string).proposals).toEqual([]);
    expect(stderr).toBe(`spec pricing: refreshed summary (draft, ${YAML_REL})\n1 spec file changed in your repository: ${YAML_REL}\n`);
    expect(await read(fx.yamlPath)).toContain('summary: Shows the orders of the test account.');
  });
});

// Final review of v0.3 (skill-site F1, amends D372 (4)): `run --changed` puts the flows of its drafts into `spec-proposals.json` of
// the run, and a review of that run used to write the file whole, so the drafted flows were gone while the report and the PR comment
// still pointed at them. The ingest now keeps the proposals another command wrote, each with the stamp of its own writer.
describe('review --ingest keeps the proposals that another command wrote into the run (final review F1)', () => {
  const PLAN_STAMP = { at: '2026-12-05', model: 'claude-sonnet-5-5' };
  const flowsProposal = (specId: string) => ({
    specId,
    relFile: `drafts/${specId}.md`,
    status: 'draft',
    why: 'flows',
    base: 'a'.repeat(64),
    changes: [{ field: 'flows', before: [], after: [{ id: 'buy', steps: ['Click "Buy"'] }] }],
  });
  const plant = (fx: Fixture, proposals: unknown[], source = 'plan', stamp: unknown = PLAN_STAMP): Promise<void> =>
    writeFile(join(fx.dir, 'spec-proposals.json'), `${JSON.stringify({ schemaVersion: 1, source, stamp, proposals }, null, 2)}\n`);
  const idsOf = async (fx: Fixture): Promise<string[]> => (await proposalsOf(fx)).proposals.map((p) => p.specId as string);

  it('an ingest with no update leaves the flow proposals of the run in the file', async () => {
    const fx = await withPack();
    await plant(fx, [flowsProposal('new-page')]);

    const r = await ingest(fx, answerOf([]));

    expect(r.code).toBe(0);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'new-page', why: 'flows', stamp: PLAN_STAMP })]);
  });

  it('an ingest that proposes another spec adds its proposal beside the kept one, and only the added one has no stamp of its own', async () => {
    const fx = await withPack();
    await plant(fx, [flowsProposal('new-page')]);

    const r = await ingest(fx, answerOf([{ specId: 'contact', purpose: 'How to reach the support team' }]));

    expect(r.code).toBe(0);
    const { proposals, stamp } = await proposalsOf(fx);
    expect(proposals.map((p) => p.specId)).toEqual(['contact', 'new-page']);
    expect(proposals[0]).not.toHaveProperty('stamp');
    expect(proposals[1]).toEqual(expect.objectContaining({ stamp: PLAN_STAMP }));
    expect(stamp).toEqual({ at: STARTED_DAY, model: 'claude-haiku-5-5', harness: 'claude-code' });
  });

  it('the kept proposal keeps its digest and is accepted under its own writer, not the reviewer', async () => {
    const fx = await withPack();
    await plant(fx, [flowsProposal('new-page')]);
    const before = await readProposals(fx.dir);
    if ('error' in before) throw new Error(before.error);
    const digestBefore = proposalDigest(before, before.proposals[0] as never);

    await ingest(fx, answerOf([]));

    const after = await readProposals(fx.dir);
    if ('error' in after) throw new Error(after.error);
    const kept = after.proposals[0] as never;
    expect(proposalDigest(after, kept)).toBe(digestBefore);
    expect(patchOf(after, kept).reviewed).toEqual(PLAN_STAMP);
  });

  it('spec accept of a kept proposal marks the written flows and `reviewed` with the planner that drafted them, not the reviewer', async () => {
    const fx = await withPack();
    const planner = { at: '2026-12-05', model: 'claude-sonnet-5-5', harness: 'codex' };
    const about = (await loadSpecs(fx.specsDir, fx.cwd)).specs.find((s) => s.id === 'about');
    if (about === undefined) throw new Error('the fixture has no spec about');
    await plant(fx, [{ ...flowsProposal('about'), base: specFingerprint(about) }], 'plan', planner);
    expect((await ingest(fx, answerOf([]))).code).toBe(0);
    const kept = await readProposals(fx.dir);
    if ('error' in kept) throw new Error(kept.error);

    const f = fakeIo(fx.cwd);
    const code = await runCli(['spec', 'accept', fx.dir, 'about', '--proposal', proposalDigest(kept, kept.proposals[0] as never)], f.io);

    expect(code, f.stderr()).toBe(0);
    const yaml = await read(fx.yamlPath);
    expect(yaml).toContain(`# from: ai (codex, ${planner.at}, accepted)`);
    expect(yaml).toContain(`reviewed:\n    at: ${planner.at}\n    model: ${planner.model}\n    harness: codex\n`);
    expect(yaml).not.toContain(REVIEWER.model);
    expect(yaml).not.toContain(`claude-code, ${STARTED_DAY}`);
  });

  it('a second ingest keeps the same proposal once, and replaces the proposals of the first review (control)', async () => {
    const fx = await withPack();
    await plant(fx, [flowsProposal('new-page')]);
    expect((await ingest(fx, answerOf([{ specId: 'contact', purpose: 'How to reach the support team' }]))).code).toBe(0);

    expect((await ingest(fx, answerOf([]))).code).toBe(0);

    // the review's own proposal of the first ingest is gone with the second review; the other command's stays, once
    expect(await idsOf(fx)).toEqual(['new-page']);
  });

  it('an earlier file that a review wrote is replaced whole, as before (control)', async () => {
    const fx = await withPack();
    await plant(fx, [{ ...flowsProposal('contact'), why: 'approved', changes: [{ field: 'purpose', before: 'x', after: 'y' }] }], 'review', { at: '2026-12-01', model: 'm' });

    expect((await ingest(fx, answerOf([]))).code).toBe(0);

    expect(await idsOf(fx)).toEqual([]);
  });

  it('a new proposal for the same spec replaces the kept one, and a line says so', async () => {
    const fx = await withPack();
    await plant(fx, [flowsProposal('contact')]);

    const r = await ingest(fx, answerOf([{ specId: 'contact', purpose: 'How to reach the support team' }]));

    expect(r.code).toBe(0);
    expect((await proposalsOf(fx)).proposals).toEqual([expect.objectContaining({ specId: 'contact', why: 'approved' })]);
    expect(r.stderr).toContain('warning: spec-proposals.json already had a proposal of another command for the same spec; this review replaced it (spec contact)');
  });

  it('at most 200 proposals stay in the file: the kept ones fill it, and the review proposals that do not fit are named', async () => {
    const fx = await withPack();
    await plant(fx, Array.from({ length: 200 }, (_, i) => flowsProposal(`page-${String(i).padStart(3, '0')}`)));

    const r = await ingest(fx, answerOf([{ specId: 'contact', purpose: 'How to reach the support team' }]));

    expect(r.code).toBe(0);
    expect((await idsOf(fx))).toHaveLength(200);
    expect(await idsOf(fx)).not.toContain('contact');
    expect(r.stderr).toContain('warning: spec-proposals.json holds at most 200 proposals; 1 proposal of this review was left out (spec contact)');
    // the file still passes its own schema
    expect('error' in (await readProposals(fx.dir))).toBe(false);
  });

  it('at 200 proposals, a review proposal that does not fit never removes a kept proposal; one that replaces a kept proposal is written, and the two warnings name different specs', async () => {
    const fx = await withPack();
    const pages = Array.from({ length: 199 }, (_, i) => flowsProposal(`page-${String(i).padStart(3, '0')}`));
    await plant(fx, [...pages, flowsProposal('contact')]);

    const r = await ingest(fx, answerOf([
      { specId: 'about', purpose: 'Who we are and what we do' },
      { specId: 'contact', purpose: 'How to reach the support team' },
    ]));

    expect(r.code).toBe(0);
    const { proposals } = await proposalsOf(fx);
    expect(proposals).toHaveLength(200);
    // `about` sorts before `contact` and used to take the one free place, which cost the kept `contact` its flows and the review its own `contact`
    expect(proposals.find((p) => p.specId === 'contact')).toEqual(expect.objectContaining({ why: 'approved' }));
    expect(proposals.map((p) => p.specId)).not.toContain('about');
    expect(r.stderr).toContain('this review replaced it (spec contact)');
    expect(r.stderr).toContain('1 proposal of this review was left out (spec about)');
    expect(r.stderr).not.toContain('left out (spec contact');
  });

  // R10: a file that holds proposals of another command and cannot be read is still replaced (the review must store its answer), but not in silence
  it('a file that cannot be read is replaced, with a warning, and the old file is kept beside it', async () => {
    const fx = await withPack();
    const damaged = '{ "schemaVersion": 1, "proposals": [ a hand edit that broke the file';
    await writeFile(join(fx.dir, 'spec-proposals.json'), damaged);

    const r = await ingest(fx, answerOf([{ specId: 'contact', purpose: 'How to reach the support team' }]));

    expect(r.code).toBe(0);
    expect(await idsOf(fx)).toEqual(['contact']);
    expect(r.stderr).toContain('warning: spec-proposals.json could not be read');
    expect(r.stderr).toContain('this review replaced it; the old file is kept as spec-proposals.json.unreadable');
    expect(await read(join(fx.dir, 'spec-proposals.json.unreadable'))).toBe(damaged);
  });

  it('a second unreadable file does not overwrite the copy of the first', async () => {
    const fx = await withPack();
    await writeFile(join(fx.dir, 'spec-proposals.json'), 'first damage');
    await ingest(fx, answerOf([{ specId: 'contact', purpose: 'How to reach the support team' }]));
    await writeFile(join(fx.dir, 'spec-proposals.json'), 'second damage');

    const r = await ingest(fx, answerOf([{ specId: 'contact', purpose: 'Another purpose' }]));

    expect(r.stderr).toContain('the old file is kept as spec-proposals.json.unreadable-2');
    expect(await read(join(fx.dir, 'spec-proposals.json.unreadable'))).toBe('first damage');
    expect(await read(join(fx.dir, 'spec-proposals.json.unreadable-2'))).toBe('second damage');
  });

  it('a run with no proposals file says nothing and keeps nothing (control)', async () => {
    const fx = await withPack();

    const r = await ingest(fx, answerOf([{ specId: 'contact', purpose: 'How to reach the support team' }]));

    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain('could not be read');
    expect((await readdir(fx.dir)).filter((n) => n.startsWith('spec-proposals.json.'))).toEqual([]);
  });
});
