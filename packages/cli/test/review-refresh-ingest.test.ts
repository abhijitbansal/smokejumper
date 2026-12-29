import { mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageResult } from '@smokejumper/core';
import { loadSpecs, specFingerprint } from '@smokejumper/spec';
import { shellQuote } from '../src/commands/review-pack';
import { readPackedRefresh, refreshSpecs } from '../src/commands/review-refresh';
import { patchOf, proposalDigest, readProposals } from '../src/commands/spec-refresh-write';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';
import { RUN_ID, STARTED_DAY, REVIEWER, YAML_REL, SPECS_YAML, pg, fixture, review, answerOf, ingest, read, readJson, packJson, proposalsOf, showWith, withPack, sameText, type Fixture, type FixtureOptions } from './review-refresh-shared';
import { configYaml } from './helpers';
import { withoutAttachedLine } from './attached-line';

afterEach(() => {
  vi.useRealTimers();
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
    expect(r.stderr).toBe(`spec pricing: not refreshed: the spec changed since the pack was built; run npx smokejumper review ${shellQuote(fx.dir)} again\n`);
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
  const configWith = (http: object): string => configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic', http });
  const SIGNED_IN_LINE = (fx: Fixture): string => `spec pricing: proposal (summary): its page was read signed in (the spec or the run signs in), so its text may quote the account, and every change needs your yes; ${showWith(fx)}\n`;

  async function inEnv(cwd: string, args: string[], env: Record<string, string>) {
    const f = fakeIo(cwd, env);
    const code = await runCli(['review', ...args], f.io);
    return { code, stderr: withoutAttachedLine(f.stderr()) };
  }
  async function ingestIn(fx: Fixture, env: Record<string, string>) {
    const file = join(fx.dir, 'review', 'answer.json');
    await mkdir(join(fx.dir, 'review'), { recursive: true });
    await writeFile(file, JSON.stringify(answerOf(UPDATE)));
    return inEnv(fx.cwd, [fx.dir, '--ingest', file], env);
  }
  /** A project whose config carries `http` (or none), with the pack built in `packEnv`. */
  async function packed(http: object | null, packEnv: Record<string, string> = {}, opts: FixtureOptions = {}): Promise<Fixture> {
    const fx = await fixture(opts);
    if (http !== null) await writeFile(join(fx.cwd, 'smokejumper.config.yaml'), configWith(http));
    expect((await inEnv(fx.cwd, [fx.dir], packEnv)).code).toBe(0);
    return fx;
  }

  it.each([
    ['http.headers', { headers: { 'x-vercel-protection-bypass': 's3cr3t-token' } }],
    ['http.credentials', { credentials: { username: 'u', password: 'p' } }],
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
    const fx = await packed({ headers: { 'x-a': 'b' } });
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
    const fx = await packed({ ignoreHTTPSErrors: true });

    const r = await ingestIn(fx, {});

    expect(await packJson(fx)).not.toHaveProperty('access');
    expect(r.stderr).toBe(`spec pricing: refreshed summary (draft, ${YAML_REL})\n1 spec file changed in your repository: ${YAML_REL}\n`);
  });

  it('control: an empty http.headers sends nothing, so the draft is rewritten in place', async () => {
    const fx = await packed({ headers: {} });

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
