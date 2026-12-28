import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { legendText, loadSpecs } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { shellQuote } from '../src/commands/review-pack';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { withoutAttachedLine } from './attached-line';
import { richReport } from './report-fixture';
import { configYaml } from './helpers';

// `spec proposals` and `spec accept` (D332): the user's yes to a spec edit the review proposed. No browser: a run directory is
// built by hand, the proposals are written by the real `review --ingest`, and the commands run in process on a temp project.

const RUN_ID = '20261206-090000-abcd';
const STARTED_DAY = '2026-12-06';
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const CONFIG = configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' });
const REVIEWER = { model: 'claude-haiku-5-5', harness: 'claude-code' };
const SPECS_REL = join('smokejumper', 'specs');
const YAML_REL = join(SPECS_REL, 'specs.yaml');
const MD_REL = join(SPECS_REL, 'contact.md');
const LEGEND = legendText();
const HEX64 = '[0-9a-f]{64}';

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
  invariants:
    # from: ai (claude-code, 2026-01-01)
    - Prices are in dollars
  status: draft
about:
  route: /about
  purpose: Who we are # from: you
  status: draft
`;

// `checks` and `budgets` are the user's: an accept of a purpose must leave both as they are
const CHECKS_AND_BUDGETS =
  'checks:\n  a11y:\n    ignore:\n      - pattern: color-contrast .promo-banner\n        reason: Brand colours, accepted in design review.\nbudgets: { lcpMs: 2500, cls: 0.1, transferKb: 1500, requests: 80 }\n';
const CONTACT_MD = `---\nroute: /contact\npurpose: How to reach us\nsummary: The contact page.\ncriticality: high\n${CHECKS_AND_BUDGETS}status: approved\n---\nKeep me.\n`;

const CONTACT_UPDATE = { specId: 'contact', purpose: 'How to reach the support team' };
const ABOUT_UPDATE = { specId: 'about', purpose: 'About our company' };
const PRICING_UPDATE = { specId: 'pricing', flows: [{ id: 'buy', steps: ['Click "Choose Pro"', 'Click Delete account'], expect: 'shows "Gone"' }] };

function pg(route: string, viewport: number): PageResult {
  const slug = route.slice(1);
  return { route, url: `http://localhost:3100${route}`, viewport, kind: 'page', status: 200, durationMs: 100, metrics: {}, screenshot: `screenshots/${slug}@${viewport}.png`, snapshot: `snapshots/${slug}@${viewport}.yml` };
}

interface Fixture {
  cwd: string;
  dir: string;
  yamlPath: string;
  mdPath: string;
  proposalsPath: string;
}

const read = (file: string): Promise<string> => readFile(file, 'utf8');
const readOptional = (file: string): Promise<string | null> => read(file).catch(() => null);

async function run(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(args, f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

/** A project with a config, specs, a run directory and the `spec-proposals.json` that a real `review --ingest` of these updates wrote. */
async function fixture(updates: unknown[], over: { yaml?: string; md?: string; config?: boolean } = {}): Promise<Fixture> {
  const cwd = await makeTempDir('sj-spec-command-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  const dir = join(runsDir, RUN_ID);
  const base = richReport();
  const routes = ['/pricing', '/about', '/contact'];
  const report: Report = { ...base, run: { ...base.run, id: RUN_ID, startedAt: `${STARTED_DAY}T09:00:00.000Z` }, pages: routes.flatMap((r) => [pg(r, 375), pg(r, 1440)]), findings: [] };
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(join(dir, 'report.html'), '<html></html>');
  await writeFile(join(dir, 'summary.md'), '# Run\n');
  for (const p of report.pages) {
    await writeFile(join(dir, p.screenshot as string), TINY_PNG);
    await writeFile(join(dir, p.snapshot as string), `- heading "${p.route}"\n`);
  }
  await writeFile(join(runsDir, 'latest.txt'), `${RUN_ID}\n`);
  const specsDir = join(cwd, SPECS_REL);
  await writeFile(join(cwd, 'smokejumper.config.yaml'), CONFIG);
  await mkdir(specsDir, { recursive: true });
  await writeFile(join(specsDir, 'specs.yaml'), over.yaml ?? SPECS_YAML);
  await writeFile(join(specsDir, 'contact.md'), over.md ?? CONTACT_MD);
  const packed = await run(cwd, ['review', dir]);
  expect({ ...packed, stderr: withoutAttachedLine(packed.stderr) }).toMatchObject({ code: 0, stderr: '' });
  const answer = join(dir, 'review', 'answer.json');
  await writeFile(answer, JSON.stringify({ reviewer: REVIEWER, findings: [], specUpdates: updates }));
  const ingested = await run(cwd, ['review', dir, '--ingest', answer]);
  expect(ingested.code, ingested.stderr).toBe(0);
  if (over.config === false) await rename(join(cwd, 'smokejumper.config.yaml'), join(cwd, 'moved.config.yaml'));
  return { cwd, dir, yamlPath: join(specsDir, 'specs.yaml'), mdPath: join(specsDir, 'contact.md'), proposalsPath: join(dir, 'spec-proposals.json') };
}

interface JsonProposal {
  specId: string;
  relFile: string;
  status: string;
  why: string;
  yours?: string[];
  state: string;
  digest: string;
  changes: unknown[];
  acceptCommand?: string;
}
const listJson = async (fx: Fixture) => JSON.parse((await run(fx.cwd, ['spec', 'proposals', fx.dir, '--json'])).stdout) as { source: string; stamp: unknown; proposals: JsonProposal[] };
const digestOf = async (fx: Fixture, specId: string): Promise<string> => (await listJson(fx)).proposals.find((p) => p.specId === specId)?.digest as string;
const accept = async (fx: Fixture, specId: string, digest: string | undefined) =>
  run(fx.cwd, ['spec', 'accept', fx.dir, specId, ...(digest === undefined ? [] : ['--proposal', digest])]);
const editProposals = async (fx: Fixture, edit: (file: { proposals: Array<Record<string, unknown>> }) => void): Promise<void> => {
  const file = JSON.parse(await read(fx.proposalsPath)) as { proposals: Array<Record<string, unknown>> };
  edit(file);
  await writeFile(fx.proposalsPath, `${JSON.stringify(file, null, 2)}\n`);
};

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe.skipIf(process.platform === 'win32')('spec accept beside a specs.yaml that cannot be read safely (D424)', () => {
  it.each([
    ['a pipe', (file: string) => promisify(execFile)('mkfifo', [file]), 'is not a regular file, so it was not read'],
    ['over 5 MiB', (file: string) => writeFile(file, `# ${'x'.repeat(5 * 1024 * 1024)}\n`), 'is larger than 5 MiB, so it was not read'],
  ])('refuses %s and writes nothing, also for a spec of another file', { timeout: 10_000 }, async (_what, make, why) => {
    const fx = await fixture([CONTACT_UPDATE]);
    const digest = await digestOf(fx, 'contact');
    const before = await read(fx.mdPath);
    await rm(fx.yamlPath);
    await make(fx.yamlPath);
    onTestFinished(() => open(fx.yamlPath, constants.O_WRONLY | constants.O_NONBLOCK).then((h) => h.close(), () => undefined));

    const result = await accept(fx, 'contact', digest);

    expect(result.code).toBe(2);
    expect(result.stderr).toContain(`error: ${SPECS_REL}/specs.yaml ${why}`);
    expect(await read(fx.mdPath)).toBe(before);
  });
});
const acceptLine = (fx: Fixture, id: string): string => `  accept: npx smokejumper spec accept ${shellQuote(fx.dir)} ${shellQuote(id)} --proposal `;

describe('spec proposals', () => {
  it('shows each change as now and proposed, with the accept command, for the latest run', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const r = await run(fx.cwd, ['spec', 'proposals']);

    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    const expected = [
      `spec contact (${MD_REL}): pending (approved spec)`,
      '  purpose',
      '    now:      `How to reach us`',
      '    proposed: `How to reach the support team`',
      `${acceptLine(fx, 'contact')}${HEX64}`,
      '',
    ].join('\n');
    expect(r.stdout).toMatch(new RegExp(`^${escapeRegExp(expected).replace(escapeRegExp(HEX64), HEX64)}$`));
  });

  it('shows the value the spec holds now under now:, not the before of a proposal file that was edited', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    await editProposals(fx, (file) => {
      ((file.proposals[0] as { changes: Array<{ before: string }> }).changes[0] as { before: string }).before = 'Nothing is wrong here';
    });
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir]);

    expect(r.code).toBe(0);
    expect(r.stdout).toContain('    now:      `How to reach us`\n');
    expect(r.stdout).not.toContain('Nothing is wrong here');
    expect((await listJson(fx)).proposals[0]?.changes).toEqual([{ field: 'purpose', before: 'How to reach us', after: 'How to reach the support team' }]);
  });

  it('shows a list change and a flow change in full, every item in a code span', async () => {
    const fx = await fixture([{ specId: 'pricing', invariants: ['Prices are in euros', 'No `tick` here'], flows: PRICING_UPDATE.flows }]);
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir]);

    expect(r.code).toBe(0);
    expect(r.stdout.split(`\n${acceptLine(fx, 'pricing')}`)[0]).toBe(
      [
        `spec pricing (${YAML_REL}): pending (draft, a flow changes; every flow change needs your yes)`,
        '  flows',
        '    now:',
        '      - flow `buy`',
        '        1. `Click "Choose Pro"`',
        '        2. `Click "Pay now"`',
        '        expect: `shows "Thanks"`',
        '    proposed:',
        '      - flow `buy`',
        '        1. `Click "Choose Pro"`',
        '        2. `Click Delete account`',
        '        expect: `shows "Gone"`',
        '  invariants',
        '    now:',
        '      - `Prices are in dollars`',
        '    proposed:',
        '      - `Prices are in euros`',
        "      - `No 'tick' here`",
      ].join('\n'),
    );
  });

  it.each([
    ['pending', 'the spec is as it was proposed against', async (_fx: Fixture) => undefined, true, false],
    ['accepted', 'the spec already holds every proposed value', async (fx: Fixture) => writeFile(fx.mdPath, CONTACT_MD.replace('How to reach us', 'How to reach the support team')), false, false],
    ['stale', 'the spec changed in another field', async (fx: Fixture) => writeFile(fx.mdPath, CONTACT_MD.replace('criticality: high', 'criticality: low')), false, true],
    ['stale', 'the spec has another purpose', async (fx: Fixture) => writeFile(fx.mdPath, CONTACT_MD.replace('How to reach us', 'Contact us')), false, true],
    ['stale', 'the spec file is gone', async (fx: Fixture) => rename(fx.mdPath, join(fx.cwd, 'elsewhere.md')), false, true],
  ])('a proposal is %s when %s', async (state, when, change, hasAcceptLine, saysReviewAgain) => {
    const fx = await fixture([CONTACT_UPDATE]);
    await change(fx);
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir]);

    expect(r.code).toBe(0);
    const [first] = r.stdout.split('\n');
    // a spec that is gone has no status on disk, and the one in the proposal file is not repeated
    const label = when === 'the spec file is gone' ? '' : ' \\(approved spec\\)';
    expect(first).toMatch(new RegExp(`^spec contact \\(${escapeRegExp(MD_REL)}\\): ${state}${label}$`));
    expect(r.stdout.includes('accept: npx smokejumper')).toBe(hasAcceptLine);
    expect(r.stdout.includes('the spec changed since this proposal; review again')).toBe(saysReviewAgain);
    expect((await listJson(fx)).proposals.map((p) => [p.specId, p.state, p.acceptCommand !== undefined])).toEqual([['contact', state, hasAcceptLine]]);
  });

  it('says why each one is a proposal: an approved spec, a field marked as yours, a flow change', async () => {
    const fx = await fixture([CONTACT_UPDATE, ABOUT_UPDATE, PRICING_UPDATE]);
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir]);

    expect(r.code).toBe(0);
    expect(r.stdout.split('\n').filter((line) => line.startsWith('spec '))).toEqual([
      `spec about (${YAML_REL}): pending (draft, purpose marked as yours)`,
      `spec contact (${MD_REL}): pending (approved spec)`,
      `spec pricing (${YAML_REL}): pending (draft, a flow changes; every flow change needs your yes)`,
    ]);
  });

  it('says why a spec that signs in and an update that keeps a mask are proposals, and accept of the first writes it once the digest is given', async () => {
    // built from parts at run time (D283): no committed file holds a secret-shaped string
    const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const yaml = SPECS_YAML.replace('  status: draft\nabout:', '  auth: member\n  status: draft\nabout:').replace('Who we are # from: you', `Sign in with ${awsKey} # from: ai (claude-code, 2026-01-01)`);
    const fx = await fixture([{ specId: 'pricing', summary: 'Shows the plans.' }, { specId: 'about', purpose: 'Sign in with AKIA…REDACTED here', summary: 'Sign-in page.' }], { yaml });
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir]);

    expect(r.code).toBe(0);
    expect(r.stdout.split('\n').filter((line) => line.startsWith('spec '))).toEqual([
      `spec about (${YAML_REL}): pending (draft spec; a change keeps a masked value, and accepting it writes the mask (REDACTED) in place of the real value)`,
      `spec pricing (${YAML_REL}): pending (draft read signed in (the spec or the run signs in); its text may quote the account, so every change needs your yes)`,
    ]);
    expect((await listJson(fx)).proposals.map((p) => [p.specId, p.why])).toEqual([['about', 'masked'], ['pricing', 'auth']]);

    const accepted = await accept(fx, 'pricing', await digestOf(fx, 'pricing'));
    expect(accepted.code, accepted.stderr).toBe(0);
    expect((await loadSpecs(join(fx.cwd, SPECS_REL), fx.cwd)).specs.find((s) => s.id === 'pricing')?.frontmatter.summary).toBe('Shows the plans.');
    expect(await read(fx.yamlPath)).toContain(awsKey); // the secret of the other spec is untouched
  });

  it('says there are no proposals in a run with an empty list, exits 0, and needs no project for it', async () => {
    const fx = await fixture([], { config: false });
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir]);

    expect(r).toEqual({ code: 0, stdout: 'no proposals in this run\n', stderr: '' });
    expect(await listJson(fx)).toEqual({ source: 'review', stamp: { at: STARTED_DAY, ...REVIEWER }, proposals: [] });
  });

  it('prints --json with the digest that spec accept needs, the state and the accept command', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const out = await listJson(fx);
    const [proposal] = out.proposals;

    // the digest is the sha256 of the canonical JSON of specId, base, changes and the stamp, written out by hand here
    const base = JSON.parse(await read(fx.proposalsPath)).proposals[0].base as string;
    const canonical = `{"base":"${base}","changes":[{"after":"How to reach the support team","before":"How to reach us","field":"purpose"}],"specId":"contact","stamp":{"at":"${STARTED_DAY}","harness":"claude-code","model":"claude-haiku-5-5"}}`;
    const digest = createHash('sha256').update(canonical).digest('hex');
    expect(out.source).toBe('review');
    expect(out.stamp).toEqual({ at: STARTED_DAY, ...REVIEWER });
    expect(out.proposals).toEqual([
      {
        specId: 'contact',
        relFile: MD_REL,
        status: 'approved',
        why: 'approved',
        state: 'pending',
        digest,
        changes: [{ field: 'purpose', before: 'How to reach us', after: 'How to reach the support team' }],
        acceptCommand: `npx smokejumper spec accept ${shellQuote(fx.dir)} 'contact' --proposal ${digest}`,
      },
    ]);
    expect(proposal?.digest).toMatch(new RegExp(`^${HEX64}$`));
  });

  it('puts the fields marked as yours in --json', async () => {
    const fx = await fixture([ABOUT_UPDATE]);

    expect((await listJson(fx)).proposals.map((p) => [p.specId, p.why, p.yours])).toEqual([['about', 'yours', ['purpose']]]);
  });

  // final review (cli F9): the text of a proposal can come from a page, and JSON.stringify leaves DEL, C1 (U+009B is a CSI) and bidi controls raw
  it('--json writes a C1 control and a bidi control of a proposed text as escapes, and the value reads back the same', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const hostile = 'Reach us\u009b31m now\u202e done';
    await editProposals(fx, (file) => {
      ((file.proposals[0] as { changes: Array<{ after: unknown }> }).changes[0] as { after: unknown }).after = hostile;
    });
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir, '--json']);

    expect(r.code).toBe(0);
    expect(r.stdout).not.toMatch(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(r.stdout).toContain('\\u009b');
    expect((JSON.parse(r.stdout) as { proposals: Array<{ changes: Array<{ after: unknown }> }> }).proposals[0]?.changes[0]?.after).toBe(hostile);
  });

  it('--json shows the stamp of a proposal that another command wrote, and none on one that has the stamp of the file', async () => {
    const fx = await fixture([CONTACT_UPDATE, ABOUT_UPDATE]);
    const other = { at: '2026-12-05', model: 'claude-sonnet-5-5' };
    await editProposals(fx, (file) => {
      (file.proposals[0] as Record<string, unknown>).stamp = other;
    });
    const { proposals } = (await listJson(fx)) as unknown as { proposals: Array<{ stamp?: unknown }> };

    expect(proposals.map((p) => p.stamp)).toEqual([other, undefined]);
  });

  it('prints no accept command for a proposal whose spec id would be a shell command, and shows the id as plain text', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    await editProposals(fx, (file) => {
      (file.proposals[0] as Record<string, unknown>).specId = "x'; touch pwned #";
    });
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir]);

    expect(r.code).toBe(0);
    expect(r.stdout.split('\n')[0]).toMatch(/^spec x'; touch pwned # \(.*\): stale$/);
    expect(r.stdout).not.toContain('accept:');
  });

  it('exits 2 for a proposals file that is not JSON, without quoting its text', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    await writeFile(fx.proposalsPath, 'TOKEN=abc123 not json');
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir]);

    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`error: ${fx.proposalsPath} is not valid JSON\n`);
    expect(r.stderr).not.toContain('abc123');
  });

  it('exits 2 for a run that has no proposals file', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    await rename(fx.proposalsPath, join(fx.cwd, 'moved.json'));
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir]);

    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: no spec-proposals.json in ${fx.dir}\n`);
  });
});

// `spec-proposals.json` is a file of a run folder. The digest covers what is written, not the labels, so a file that was edited
// or came from somewhere else could name an approved spec a draft, or hide that a mask or a value of the user's is touched.
describe('the label of a proposal comes from the spec, not from spec-proposals.json', () => {
  const APPROVED_PRICING = SPECS_YAML.replace('    - Prices are in dollars\n  status: draft\n', '    - Prices are in dollars\n  status: approved\n');
  const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
  const MASKED = SPECS_YAML.replace('Who we are # from: you', `Sign in with ${awsKey} # from: ai (claude-code, 2026-01-01)`);
  const MASKED_UPDATE = { specId: 'about', purpose: 'Sign in with AKIA…REDACTED here' };

  const forge = (fx: Fixture, specId: string, over: Record<string, unknown>) =>
    editProposals(fx, (file) => {
      const proposal = file.proposals.find((p) => p.specId === specId) as Record<string, unknown>;
      Object.assign(proposal, over);
      if (over.yours === null) delete proposal.yours;
    });

  interface Case {
    case: string;
    yaml: string;
    update: { specId: string };
    claim: Record<string, unknown>;
    head: string;
    problem: string;
  }
  const PENDING = 'pending (';
  const cases: Case[] = [
    {
      case: 'calls an approved spec a draft',
      yaml: APPROVED_PRICING,
      update: PRICING_UPDATE,
      claim: { status: 'draft', why: 'flows' },
      head: `${PENDING}approved spec)`,
      problem: 'status: the file says draft, the spec is approved; reason: the file says "a flow change", the spec says "an approved spec"',
    },
    {
      case: 'calls a draft approved',
      yaml: SPECS_YAML,
      update: PRICING_UPDATE,
      claim: { status: 'approved', why: 'approved' },
      head: `${PENDING}draft, a flow changes; every flow change needs your yes)`,
      problem: 'status: the file says approved, the spec is draft; reason: the file says "an approved spec", the spec says "a flow change"',
    },
    {
      case: 'hides that a mask would be written',
      yaml: MASKED,
      update: MASKED_UPDATE,
      claim: { why: 'flows' },
      head: `${PENDING}draft spec; a change keeps a masked value, and accepting it writes the mask (REDACTED) in place of the real value)`,
      problem: 'reason: the file says "a flow change", the spec says "a masked value"',
    },
    {
      case: 'claims a mask that no change keeps',
      yaml: SPECS_YAML,
      update: ABOUT_UPDATE,
      claim: { why: 'masked', yours: null },
      head: `${PENDING}draft, purpose marked as yours)`,
      problem: 'reason: the file says "a masked value", the spec says "a field marked as yours"',
    },
    {
      case: 'hides that a field marked as yours is touched',
      yaml: SPECS_YAML,
      update: ABOUT_UPDATE,
      claim: { why: 'flows', yours: null },
      head: `${PENDING}draft, purpose marked as yours)`,
      problem: 'reason: the file says "a flow change", the spec says "a field marked as yours"',
    },
    {
      case: 'names another field as yours',
      yaml: SPECS_YAML,
      update: ABOUT_UPDATE,
      claim: { yours: ['summary'] },
      head: `${PENDING}draft, purpose marked as yours)`,
      problem: 'fields marked as yours: the file says summary, the spec has purpose',
    },
    {
      case: 'calls a value of a tool yours',
      yaml: SPECS_YAML,
      update: PRICING_UPDATE,
      claim: { why: 'yours', yours: ['flows'] },
      head: `${PENDING}draft, a flow changes; every flow change needs your yes)`,
      problem: 'reason: the file says "a field marked as yours", the spec says "a flow change"; fields marked as yours: the file says flows, the spec has none',
    },
    {
      case: 'says an approved spec was only read signed in',
      yaml: APPROVED_PRICING,
      update: PRICING_UPDATE,
      claim: { why: 'auth' },
      head: `${PENDING}approved spec)`,
      problem: 'reason: the file says "a page read signed in", the spec says "an approved spec"',
    },
  ];

  it.each(cases)('a file that $case: the listing shows what the spec says, offers no accept, and accept writes nothing', async ({ yaml, update, claim, head, problem }) => {
    const fx = await fixture([update], { yaml });
    const digest = await digestOf(fx, update.specId);
    await forge(fx, update.specId, claim);
    const before = await read(fx.yamlPath);

    const listed = await run(fx.cwd, ['spec', 'proposals', fx.dir]);
    const accepted = await accept(fx, update.specId, digest);

    expect(listed.code, listed.stderr).toBe(0);
    expect(listed.stdout.split('\n')[0]).toBe(`spec ${update.specId} (${YAML_REL}): ${head}`);
    expect(listed.stdout).toContain(`  not offered for accept: spec-proposals.json does not match the spec (${problem}). Review again.\n`);
    expect(listed.stdout).not.toContain('accept: npx smokejumper');
    expect(accepted).toEqual({ code: 2, stdout: '', stderr: `error: spec ${update.specId}: nothing was written: spec-proposals.json does not match the spec (${problem}). Review again.\n` });
    expect(await read(fx.yamlPath)).toBe(before);
  });

  it('--json gives the status, reason and user fields of the spec, names what differs, and has no accept command', async () => {
    const fx = await fixture([ABOUT_UPDATE]);
    await forge(fx, 'about', { status: 'approved', why: 'flows', yours: null });

    const [proposal] = (await listJson(fx)).proposals as Array<JsonProposal & { mismatch?: string[] }>;

    expect(proposal).toMatchObject({ status: 'draft', why: 'yours', yours: ['purpose'], state: 'pending' });
    expect(proposal?.mismatch).toEqual(['status: the file says approved, the spec is draft', 'reason: the file says "a flow change", the spec says "a field marked as yours"']);
    expect(proposal).not.toHaveProperty('acceptCommand');
  });

  // the run can sign in by a header or a saved session, which the spec does not show: that claim only adds caution, so it stands
  it('takes "read signed in" from the file for a draft, still says which field is yours, and accepts it', async () => {
    const fx = await fixture([ABOUT_UPDATE]);
    await forge(fx, 'about', { why: 'auth', yours: null });

    const listed = await run(fx.cwd, ['spec', 'proposals', fx.dir]);
    const accepted = await accept(fx, 'about', await digestOf(fx, 'about'));

    expect(listed.stdout.split('\n')[0]).toBe(
      `spec about (${YAML_REL}): pending (draft read signed in (the spec or the run signs in); its text may quote the account, so every change needs your yes; purpose marked as yours)`,
    );
    expect(accepted.code, accepted.stderr).toBe(0);
  });

  // the flows of a first draft are proposed as `flows` whatever the draft says about signing in (`plan --ingest`, `run --changed`)
  it('accepts a flow proposal of a spec that signs in, whose file says it is a proposal because of the flow', async () => {
    const yaml = SPECS_YAML.replace('  status: draft\nabout:', '  auth: member\n  status: draft\nabout:');
    const fx = await fixture([PRICING_UPDATE], { yaml });
    await forge(fx, 'pricing', { why: 'flows' });

    const accepted = await accept(fx, 'pricing', await digestOf(fx, 'pricing'));

    expect(accepted.code, accepted.stderr).toBe(0);
  });

  it('says no status or reason of a spec that is gone', async () => {
    const fx = await fixture([ABOUT_UPDATE]);
    await writeFile(fx.yamlPath, SPECS_YAML.slice(0, SPECS_YAML.indexOf('about:')));

    const listed = await run(fx.cwd, ['spec', 'proposals', fx.dir]);
    const [proposal] = (await listJson(fx)).proposals;

    expect(listed.stdout).toBe(`spec about (${YAML_REL}): stale\n  the spec changed since this proposal; review again\n`);
    expect(Object.keys(proposal ?? {}).sort()).toEqual(['changes', 'digest', 'relFile', 'specId', 'state']);
  });
});

describe('spec accept', () => {
  it('applies the proposal to an approved spec, stamps reviewed, and keeps status approved and every other key', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const before = (await loadSpecs(join(fx.cwd, SPECS_REL), fx.cwd)).specs.find((s) => s.id === 'contact')?.frontmatter;
    const r = await accept(fx, 'contact', await digestOf(fx, 'contact'));

    expect(r).toEqual({ code: 0, stdout: `spec contact: accepted (${MD_REL})\n`, stderr: '' });
    expect(await read(fx.mdPath)).toBe(
      `---\n${LEGEND}\nroute: /contact\npurpose: How to reach the support team # from: ai (claude-code, ${STARTED_DAY}, accepted)\nsummary: The contact page.\ncriticality: high\n${CHECKS_AND_BUDGETS}status: approved\nreviewed:\n  at: ${STARTED_DAY}\n  model: claude-haiku-5-5\n  harness: claude-code\n---\nKeep me.\n`,
    );
    // the user's own keys are equal as parsed values, and the positive control: they are not empty
    const after = (await loadSpecs(join(fx.cwd, SPECS_REL), fx.cwd)).specs.find((s) => s.id === 'contact')?.frontmatter;
    expect(before?.budgets).toEqual({ lcpMs: 2500, cls: 0.1, transferKb: 1500, requests: 80 });
    expect(after?.budgets).toEqual(before?.budgets);
    expect(after?.checks).toEqual(before?.checks);
    expect(after?.checks.a11y?.ignore).toHaveLength(1);
    expect(after?.status).toBe('approved');
  });

  it("applies a draft's proposal to a field marked as yours, keeps it marked as yours, and keeps status draft", async () => {
    const fx = await fixture([ABOUT_UPDATE]);
    const r = await accept(fx, 'about', await digestOf(fx, 'about'));

    expect(r).toEqual({ code: 0, stdout: `spec about: accepted (${YAML_REL})\n`, stderr: '' });
    const after = await read(fx.yamlPath);
    expect(after).toContain(`about:\n  route: /about\n  purpose: About our company # from: you (accepted an AI proposal, ${STARTED_DAY})\n  status: draft\n`);
    expect(after).not.toContain('status: approved');
    // the other spec of the file is untouched, comments included
    expect(after).toContain(`pricing:\n  route: /pricing\n  purpose: Show the plans and their prices # from: ai (claude-code, 2026-01-01)\n  flows:\n    # from: ai (claude-code, 2026-01-01)\n`);
  });

  it('applies a flow proposal whole, and a draft stays a draft', async () => {
    const fx = await fixture([PRICING_UPDATE]);
    const r = await accept(fx, 'pricing', await digestOf(fx, 'pricing'));

    expect(r.code).toBe(0);
    const after = await read(fx.yamlPath);
    expect(after).toContain('        - Click Delete account\n');
    expect(after).toContain('      expect: shows "Gone"\n');
    expect(after).not.toContain('Click "Pay now"');
    expect((await listJson(fx)).proposals.map((p) => [p.specId, p.state])).toEqual([['pricing', 'accepted']]);
  });

  it('says already applied the second time, and writes nothing', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const digest = await digestOf(fx, 'contact');
    expect((await accept(fx, 'contact', digest)).code).toBe(0);
    const once = await read(fx.mdPath);
    const second = await accept(fx, 'contact', digest);

    expect(second).toEqual({ code: 0, stdout: 'spec contact: already applied\n', stderr: '' });
    expect(await read(fx.mdPath)).toBe(once);
  });

  it('refuses a spec that changed since the proposal, and leaves the file as it is', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const digest = await digestOf(fx, 'contact');
    await writeFile(fx.mdPath, CONTACT_MD.replace('criticality: high', 'criticality: low'));
    const before = await read(fx.mdPath);
    const r = await accept(fx, 'contact', digest);

    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: spec contact changed since the proposal was made; nothing was written. Review again.\n' });
    expect(await read(fx.mdPath)).toBe(before);
  });

  it('refuses a digest that is not the proposal now: an after edited between show and accept', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const shown = await digestOf(fx, 'contact');
    await editProposals(fx, (file) => {
      const [first] = file.proposals as Array<{ changes: Array<{ after: string }> }>;
      (first as { changes: Array<{ after: string }> }).changes[0]!.after = 'Call our sales line';
    });
    const before = await read(fx.mdPath);
    const r = await accept(fx, 'contact', shown);

    expect(r.code).toBe(2);
    expect(r.stderr).toBe(`error: the proposal changed since it was shown; run npx smokejumper spec proposals ${shellQuote(fx.dir)} again\n`);
    expect(await read(fx.mdPath)).toBe(before);
  });

  it.each(['', 'nothex', '0'.repeat(64)])('refuses --proposal "%s", which is not the digest of the proposal', async (digest) => {
    const fx = await fixture([CONTACT_UPDATE]);
    const before = await read(fx.mdPath);
    const r = await run(fx.cwd, ['spec', 'accept', fx.dir, 'contact', '--proposal', digest]);

    expect(r.code).toBe(2);
    expect(r.stderr).toContain('the proposal changed since it was shown');
    expect(await read(fx.mdPath)).toBe(before);
  });

  it('exits 2 for an id with no proposal, and lists the ids that have one', async () => {
    const fx = await fixture([CONTACT_UPDATE, ABOUT_UPDATE]);
    const before = await read(fx.mdPath);
    const r = await accept(fx, 'pricing', await digestOf(fx, 'contact'));

    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: no proposal for spec pricing in this run; specs with a proposal: about, contact\n' });
    expect(await read(fx.mdPath)).toBe(before);
  });

  it('exits 2 without --proposal, and says where the digest is printed', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const before = await read(fx.mdPath);
    const r = await accept(fx, 'contact', undefined);

    expect(r.code).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(`error: --proposal <digest> is required: it is the digest on the accept line of \`npx smokejumper spec proposals ${shellQuote(fx.dir)}\` (also the digest key of --json)\n`);
    expect(await read(fx.mdPath)).toBe(before);
  });

  it('exits 2 for a spec that is gone, and writes nothing', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const digest = await digestOf(fx, 'contact');
    await rename(fx.mdPath, join(fx.cwd, 'elsewhere.md'));
    const r = await accept(fx, 'contact', digest);

    expect(r).toEqual({ code: 2, stdout: '', stderr: 'error: spec contact: the project has no spec with that id now; nothing was written\n' });
    expect(await readOptional(fx.mdPath)).toBeNull();
  });

  it.each(['../../x.md', YAML_REL])('writes the loaded spec\'s own file and never the relFile of the proposal file (%s)', async (relFile) => {
    const fx = await fixture([CONTACT_UPDATE]);
    const digest = await digestOf(fx, 'contact');
    await editProposals(fx, (file) => {
      (file.proposals[0] as Record<string, unknown>).relFile = relFile;
    });
    const yamlBefore = await read(fx.yamlPath);
    const r = await accept(fx, 'contact', digest);

    expect(r).toEqual({ code: 0, stdout: `spec contact: accepted (${MD_REL})\n`, stderr: '' });
    expect(await read(fx.mdPath)).toContain('purpose: How to reach the support team # from: ai');
    expect(await read(fx.yamlPath)).toBe(yamlBefore);
    expect(await readOptional(join(fx.cwd, '..', '..', 'x.md'))).toBeNull();
    expect(await readOptional(join(fx.cwd, 'x.md'))).toBeNull();
  });

  it('exits 2 and says why when the spec file is a symbolic link, and writes nothing through it', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const digest = await digestOf(fx, 'contact');
    const real = join(fx.cwd, 'real-contact.md');
    await rename(fx.mdPath, real);
    await symlink(real, fx.mdPath);
    const r = await accept(fx, 'contact', digest);

    expect(r.code).toBe(2);
    expect(r.stdout).not.toContain('accepted');
    expect(r.stderr).toMatch(/^error: spec contact: not written: /);
    expect(await read(real)).toBe(CONTACT_MD);
  });

  it('redacts a secret in a proposed value again at the write', async () => {
    // built from parts at run time (D283): no committed file holds a secret-shaped string
    const awsKey = ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join('');
    const fx = await fixture([CONTACT_UPDATE]);
    await editProposals(fx, (file) => {
      ((file.proposals[0] as { changes: Array<{ after: string }> }).changes[0] as { after: string }).after = `Reach us with ${awsKey}`;
    });
    const r = await run(fx.cwd, ['spec', 'proposals', fx.dir, '--json']);
    const digest = (JSON.parse(r.stdout) as { proposals: JsonProposal[] }).proposals[0]?.digest as string;
    const accepted = await accept(fx, 'contact', digest);

    expect(r.stdout).not.toContain(awsKey);
    expect(accepted.code).toBe(0);
    expect(await read(fx.mdPath)).not.toContain(awsKey);
    // positive control: the value was written, masked
    expect(await read(fx.mdPath)).toContain('purpose: Reach us with AKIA…REDACTED');
  });
});

describe('spec command line', () => {
  it('exits 2 for an unknown subcommand and lists proposals and accept', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const r = await run(fx.cwd, ['spec', 'frob']);

    expect(r).toEqual({
      code: 2,
      stdout: '',
      stderr: "error: unknown command 'frob'\naccepted options for spec: -V, --version, --config <file>, --cwd <dir>, --quiet, --verbose\naccepted commands for spec: proposals, accept\n",
    });
  });

  it.each([
    [['spec', 'proposals', '--frob'], 'accepted options for spec proposals: --json,'],
    [['spec', 'accept', 'latest', 'contact', '--frob'], 'accepted options for spec accept: --proposal <digest>,'],
  ])('exits 2 for an unknown flag of %j and lists the accepted ones', async (args, listed) => {
    const fx = await fixture([CONTACT_UPDATE]);
    const r = await run(fx.cwd, args);

    expect(r.code).toBe(2);
    expect(r.stderr).toContain(listed);
  });
});

describe('spec outcome', () => {
  /** `args` through `runCli` with the invocation of its io kept: the outcome the command line ended with. */
  async function outcomeOf(cwd: string, args: string[]) {
    const f = fakeIo(cwd);
    const code = await runCli(args, f.io);
    return { code, outcome: f.invocation.outcome };
  }

  it('proposals: counts the proposals of the run', async () => {
    const fx = await fixture([CONTACT_UPDATE, ABOUT_UPDATE]);

    const { code, outcome } = await outcomeOf(fx.cwd, ['spec', 'proposals', fx.dir, '--json']);

    expect({ code, outcome }).toEqual({ code: 0, outcome: { command: 'spec', code: 0, hasConfig: true, sub: 'proposals', proposals: 2, accepted: false } });
  });

  it('accept: says the proposal was accepted, and again when it is already applied', async () => {
    const fx = await fixture([CONTACT_UPDATE]);
    const digest = await digestOf(fx, 'contact');

    const first = await outcomeOf(fx.cwd, ['spec', 'accept', fx.dir, 'contact', '--proposal', digest]);
    const second = await outcomeOf(fx.cwd, ['spec', 'accept', fx.dir, 'contact', '--proposal', digest]);

    expect(first.outcome).toEqual({ command: 'spec', code: 0, hasConfig: true, sub: 'accept', proposals: 1, accepted: true });
    expect(second.outcome).toEqual(first.outcome);
  });

  it('accept: a digest that is not the proposal is refused and accepts nothing', async () => {
    const fx = await fixture([CONTACT_UPDATE]);

    const { outcome } = await outcomeOf(fx.cwd, ['spec', 'accept', fx.dir, 'contact', '--proposal', 'not-the-digest']);

    expect(outcome).toEqual({ command: 'spec', code: 2, hasConfig: true, sub: 'accept', proposals: 1, accepted: false });
  });
});
