import { readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadSpecs } from '@smokejumper/spec';
import { richReport } from './report-fixture';
import { RUN_ID, STARTED_DAY, TODAY, CONFIG, REVIEWER, SPECS_REL, YAML_REL, MD_REL, LEGEND, SPECS_YAML, CONTACT_MD, fixture, review, answerOf, ingest, read, readJson, readOptional, packJson, packMd, proposalsOf, showWith, withPack, sameText, type Fixture } from './review-refresh-shared';

afterEach(() => {
  vi.useRealTimers();
});

describe('the pack offers the specs of its routes', () => {
  it('lists the specs of the routes of the pack in pack.json with the project, and names them in pack.md', async () => {
    const fx = await withPack();
    const pack = await packJson(fx);

    expect(pack.refreshable.map((s: { specId: string }) => s.specId)).toEqual(['about', 'contact', 'pricing']);
    expect(pack.refreshable.map((s: { status: string }) => s.status)).toEqual(['draft', 'approved', 'draft']);
    expect(pack.project).toEqual({ configPath: join(fx.cwd, 'smokejumper.config.yaml'), specsDir: fx.specsDir });
    const md = await packMd(fx);
    expect(md).toContain('## Specs you may refresh');
    expect(md.indexOf('## Specs you may refresh')).toBeGreaterThan(md.indexOf('## Routes to review'));
  });

  it('puts the section after the routes and before the invariants to judge', async () => {
    const judgeInput = { specId: 'pricing', route: '/pricing', url: 'http://localhost:3100/pricing', viewport: 1440, screenshot: 'screenshots/pricing@1440.png', snapshot: 'snapshots/pricing@1440.yml', reason: 'no model' as const };
    const fx = await withPack({ report: { judgeInputs: [judgeInput] } });
    // the job that holds the page with the rule
    const md = (await packMd(fx)).split('# Page job ').find((job) => job.includes('## `/pricing`')) ?? '';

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
    expect(r.stderr).toBe(`spec pricing: not refreshed: this pack was built for another project (${join(fx.cwd, 'smokejumper.config.yaml')})\n`);
    expect(await sameText([other.yamlPath, other.mdPath, fx.yamlPath])).toEqual(before);
    expect((await readJson(join(fx.dir, 'report.json'))).review.reviewer).toEqual(REVIEWER);
    expect((await proposalsOf(fx)).proposals).toEqual([]);
  });

  it('refreshes nothing when another config file of the same folder, with the same specs folder, is given with --config', async () => {
    const fx = await withPack();
    await writeFile(join(fx.cwd, 'alt.config.yaml'), CONFIG);
    const before = await sameText([fx.yamlPath]);

    const r = await ingest(fx, answerOf([{ specId: 'pricing', summary: 'Text for the other config' }]), ['--config', 'alt.config.yaml']);

    expect(r.code).toBe(0);
    expect(r.stderr).toBe(`spec pricing: not refreshed: this pack was built for another project (${join(fx.cwd, 'smokejumper.config.yaml')})\n`);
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
