import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildReport, findingId, type Report, type RunOutcome } from '@smokejumper/core';
import { describe, expect, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import { IGNORE_PURE_PART } from '../../report/src/html/script-ignore';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

/** `smokejumper ignore` (D413): what it writes to `smokejumper/ignore.json`, what it refuses, and that a refusal writes nothing. */
type Raw = RunOutcome['findings'][number];

const raw = (over: Partial<Raw>): Raw => ({
  checkId: 'console', severity: 'high', gating: true, message: 'TypeError: boom', target: 'console:boom', route: '/a', url: 'http://localhost:3100/a', viewport: 375, evidence: {}, ...over,
});

const RAWS = {
  boom: raw({}),
  wide: raw({ checkId: 'overflow', target: 'page-scroll:html', selector: 'html', message: 'Page scrolls sideways' }),
  secret: raw({ checkId: 'security', target: 'secret-in-url x', gating: false, message: 'a secret', details: { ruleId: 'secret-in-url' } }),
  down: raw({ checkId: 'page', target: 'status', route: '/down', url: 'http://localhost:3100/down', message: 'status 500' }),
};

type Ids = Record<'boom' | 'wide' | 'secret' | 'down' | 'old', string>;

const reportOf = (runId: string, findings: Raw[]): Report =>
  buildReport(
    { pages: [], findings, flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-21T08:00:00.000Z', durationMs: 5, budgetExhausted: false },
    { toolVersion: '0.0.0', runId, mode: 'run', baseURL: 'http://localhost:3100', devServer: false, judge: 'off', modelCalls: 0, costUsd: 0 },
    { baseline: null, specs: [] },
  );

const OLD = '20261220-100000-a1b1';
const NEW = '20261221-100000-a1b2';

/** A project with a config and two runs: the newest holds `findings`, the older one only the finding of /old. */
async function project(findings: Raw[] = Object.values(RAWS)): Promise<{ cwd: string; ids: Ids }> {
  const cwd = await makeTempDir('sj-ignore-cli-');
  await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://localhost:3100' }));
  const runs = join(cwd, '.smokejumper', 'runs');
  const reports = [reportOf(OLD, [raw({ route: '/old' })]), reportOf(NEW, findings)];
  for (const report of reports) {
    await mkdir(join(runs, report.run.id), { recursive: true });
    await writeFile(join(runs, report.run.id, 'report.json'), JSON.stringify(report));
  }
  await writeFile(join(runs, 'latest.txt'), `${NEW}\n`);
  const all = reports.flatMap((r) => r.findings);
  const idOf = (match: (f: Report['findings'][number]) => boolean): string => all.find(match)?.id ?? findingId('0'.repeat(64));
  return {
    cwd,
    ids: {
      boom: idOf((f) => f.source === 'console' && f.route === '/a'),
      wide: idOf((f) => f.source === 'overflow'),
      secret: idOf((f) => f.source === 'security'),
      down: idOf((f) => f.source === 'page'),
      old: idOf((f) => f.route === '/old'),
    },
  };
}

async function ignore(cwd: string, ...args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['ignore', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

const pathOf = (cwd: string): string => join(cwd, 'smokejumper', 'ignore.json');
const textOf = (cwd: string): Promise<string | null> => readFile(pathOf(cwd), 'utf8').catch(() => null);
const entriesOf = async (cwd: string): Promise<Array<Record<string, string>>> => (JSON.parse((await textOf(cwd)) ?? '{"entries":[]}') as { entries: Array<Record<string, string>> }).entries;
const fieldsOf = async (cwd: string, ...fields: string[]) => (await entriesOf(cwd)).map((e) => fields.map((k) => e[k]));

describe('the command the report page writes', () => {
  const command = new Function(`${IGNORE_PURE_PART}\n return igCommandOf;`)() as (page: string[], every: string[], run: string, reason: string) => string;
  /** The words of the line as a shell passes them: the reason is the one quoted part, and the page keeps no quote or `$` in it. */
  const words = (line: string): string[] => [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? (m[2] as string));

  it.each([
    ['one page', (ids: Ids) => [[ids.boom], []], [['page']]],
    ['everywhere alone', (ids: Ids) => [[], [ids.boom]], [['everywhere']]],
    ['one page and everywhere', (ids: Ids) => [[ids.wide], [ids.boom]], [['page'], ['everywhere']]],
  ])('is taken as it is: %s', async (_name, pick, scopes) => {
    const { cwd, ids } = await project();
    const [page, every] = pick(ids) as [string[], string[]];
    const line = words(command(page, every, NEW, '- known; "fix" in $(sprint) 12'));
    expect(line.slice(0, 3)).toEqual(['npx', 'smokejumper', 'ignore']);
    const r = await ignore(cwd, ...line.slice(3));
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
    expect((await fieldsOf(cwd, 'scope')).sort()).toEqual([...scopes].sort());
    expect(await fieldsOf(cwd, 'reason')).toEqual(scopes.map(() => ['- known; fix in (sprint) 12']));
  });
});

describe('a run of another site', () => {
  it('is refused: the project\'s ignore file does not apply to it, and nothing is written', async () => {
    const { cwd, ids } = await project();
    const file = join(cwd, '.smokejumper', 'runs', NEW, 'report.json');
    const report = JSON.parse(await readFile(file, 'utf8')) as Report;
    await writeFile(file, JSON.stringify({ ...report, run: { ...report.run, anonymous: true } }));
    const r = await ignore(cwd, ids.boom, '--reason', 'known');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('is a crawl of another site');
    expect(await textOf(cwd)).toBeNull();
  });
});

describe('adding', () => {
  it('writes one entry of a page and one of everywhere, says what it did and where', async () => {
    const { cwd, ids } = await project();
    const report = reportOf(NEW, Object.values(RAWS));
    const boom = report.findings.find((f) => f.id === ids.boom);
    const wide = report.findings.find((f) => f.id === ids.wide);
    const r = await ignore(cwd, ids.wide, '--everywhere', ids.boom, '--reason', 'vendor script');
    expect(r).toMatchObject({ code: 0, stderr: '' });
    const byId = new Map((await entriesOf(cwd)).map((e) => [e.id, e]));
    expect(byId.get(ids.wide)).toEqual({ id: ids.wide, scope: 'page', key: wide?.fingerprint, check: 'overflow', route: '/a', message: 'Page scrolls sideways', reason: 'vendor script', addedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) });
    expect(byId.get(ids.boom)).toMatchObject({ scope: 'everywhere', key: boom?.groupKey, check: 'console' });
    expect(byId.size).toBe(2);
    expect(r.stdout).toContain(pathOf(cwd));
    expect(r.stdout).toContain('Commit this file');
    expect(r.stdout).toContain(`${ids.boom}  console  everywhere  TypeError: boom`);
    expect(r.stdout).toContain(`${ids.wide}  overflow  on /a  Page scrolls sideways`);
  });

  it('takes the new reason of an id added again and keeps one entry', async () => {
    const { cwd, ids } = await project();
    await ignore(cwd, ids.boom, '--reason', 'first');
    const r = await ignore(cwd, ids.boom, '--reason', 'second');
    expect(r.code).toBe(0);
    expect(await fieldsOf(cwd, 'id', 'reason')).toEqual([[ids.boom, 'second']]);
  });

  it('reads the run of --run', async () => {
    const { cwd, ids } = await project();
    expect((await ignore(cwd, ids.old, '--reason', 'x')).code).toBe(2);
    expect((await ignore(cwd, ids.old, '--reason', 'x', '--run', OLD)).code).toBe(0);
    expect(await fieldsOf(cwd, 'route')).toEqual([['/old']]);
  });

  it('writes nothing when one id is unknown, and says how to find ids', async () => {
    const { cwd, ids } = await project();
    const r = await ignore(cwd, ids.boom, 'ffffffffffff', '--reason', 'x');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('no finding ffffffffffff');
    expect(r.stderr).toContain(`findings[].id of ${join(cwd, '.smokejumper', 'runs', NEW, 'report.json')}`);
    expect(await textOf(cwd)).toBeNull();
  });

  it.each(['../x', 'ABCDEF012345', 'abc'])('refuses %j as an id', async (id) => {
    const { cwd } = await project();
    const r = await ignore(cwd, id, '--reason', 'x');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('is not a finding id');
    expect(await textOf(cwd)).toBeNull();
  });

  it.each([
    ['none', [], '--reason is required'],
    ['an empty one', ['--reason', '  '], '--reason must be'],
    ['two lines', ['--reason', 'a\nb'], '--reason must be'],
    ['201 characters', ['--reason', 'r'.repeat(201)], '--reason must be'],
  ])('refuses a reason that is %s', async (_name, args, problem) => {
    const { cwd, ids } = await project();
    const r = await ignore(cwd, ids.boom, ...args);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(problem);
    expect(await textOf(cwd)).toBeNull();
  });

  it('accepts a reason of 200 characters', async () => {
    const { cwd, ids } = await project();
    expect((await ignore(cwd, ids.boom, '--reason', 'r'.repeat(200))).code).toBe(0);
    expect(await fieldsOf(cwd, 'reason')).toEqual([['r'.repeat(200)]]);
  });

  it('refuses a page that did not load', async () => {
    const { cwd, ids } = await project();
    const r = await ignore(cwd, ids.down, '--reason', 'x');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`cannot ignore ${ids.down}: a page that did not load cannot be ignored; leave it out with exclude`);
    expect(await textOf(cwd)).toBeNull();
  });

  it.each(['secret', 'wide'] as const)('refuses %s everywhere, writes nothing, and takes it on its page', async (which) => {
    const { cwd, ids } = await project();
    const r = await ignore(cwd, ids.boom, '--everywhere', ids[which], '--reason', 'x');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`cannot ignore ${ids[which]} everywhere: it may only be ignored on one page`);
    expect(await textOf(cwd)).toBeNull();
    expect((await ignore(cwd, ids[which], '--reason', 'x')).code).toBe(0);
  });

  it('redacts a credential of the message and of the reason', async () => {
    const { cwd, ids } = await project();
    const file = join(cwd, '.smokejumper', 'runs', NEW, 'report.json');
    await writeFile(file, (await readFile(file, 'utf8')).replace('TypeError: boom', 'boom ?token=abcdefgh12345678'));
    expect((await ignore(cwd, ids.boom, '--reason', 'see ?token=zyxwvuts87654321')).code).toBe(0);
    expect(await textOf(cwd)).not.toMatch(/abcdefgh12345678|zyxwvuts87654321/);
    expect(await fieldsOf(cwd, 'message', 'reason')).toEqual([['boom ?token=REDACTED', 'see ?token=REDACTED']]);
  });

  it('prints the file and the entries with --json', async () => {
    const { cwd, ids } = await project();
    const r = await ignore(cwd, ids.boom, '--reason', 'x', '--json');
    expect(JSON.parse(r.stdout)).toEqual({ file: pathOf(cwd), added: await entriesOf(cwd), updated: [] });
    const again = await ignore(cwd, ids.boom, '--reason', 'y', '--json');
    expect(JSON.parse(again.stdout)).toMatchObject({ updated: [ids.boom] });
  });
});

/** A text of exactly `n` characters that holds no shape of a secret. */
const prose = (n: number): string => 'abcd '.repeat(Math.ceil(n / 5)).slice(0, n);

describe('a finding with long texts', () => {
  const one = (over: Partial<Raw>) => project([raw(over)]);
  const only = async (cwd: string): Promise<string> => {
    const report = JSON.parse(await readFile(join(cwd, '.smokejumper', 'runs', NEW, 'report.json'), 'utf8')) as Report;
    return (report.findings[0] as Report['findings'][number]).id;
  };

  it('keeps a message of 500 characters as it is', async () => {
    const { cwd } = await one({ message: prose(500) });
    expect((await ignore(cwd, await only(cwd), '--reason', 'x')).code).toBe(0);
    expect(await fieldsOf(cwd, 'message')).toEqual([[prose(500)]]);
  });

  it.each([
    ['a message of 501 characters', { message: prose(501) }, 'message', 500],
    ['a message of 20,000 characters', { message: prose(20_000) }, 'message', 500],
    ['a route of 2,100 characters', { route: `/${'r'.repeat(2100)}` }, 'route', 2000],
    ['a rule of 300 characters', { details: { ruleId: prose(300) } }, 'rule', 200],
  ])('takes %s and cuts it, the note included, to what the file holds', async (_name, over, field, limit) => {
    const { cwd } = await one(over);
    const r = await ignore(cwd, await only(cwd), '--reason', 'x');
    expect([r.stderr, r.code]).toEqual(['', 0]);
    const kept = (await entriesOf(cwd))[0]?.[field] as string;
    expect(kept.length).toBeLessThanOrEqual(limit);
    expect(kept).toMatch(/…\[\+\d+ characters #[0-9a-f]{8}\]$/);
  });

  it('takes a typed reason that redaction makes longer than 200 characters, and cuts it', async () => {
    const { cwd, ids } = await project();
    const typed = `${prose(189)} ?token=a`;
    expect(typed).toHaveLength(198);
    const r = await ignore(cwd, ids.boom, '--reason', typed);
    expect([r.stderr, r.code]).toEqual(['', 0]);
    const reason = (await entriesOf(cwd))[0]?.reason as string;
    expect(reason.length).toBeLessThanOrEqual(200);
    expect(reason).toMatch(/^abcd abcd .*…\[\+\d+ characters #[0-9a-f]{8}\]$/);
    expect(reason).not.toContain('token=a');
  });
});

describe('a report that was changed by hand', () => {
  it('is refused when the id of a finding is not the start of its fingerprint, and nothing is written', async () => {
    const { cwd, ids } = await project();
    const file = join(cwd, '.smokejumper', 'runs', NEW, 'report.json');
    const report = JSON.parse(await readFile(file, 'utf8')) as Report;
    const findings = report.findings.map((f) => (f.id === ids.boom ? { ...f, fingerprint: 'f'.repeat(64) } : f));
    await writeFile(file, JSON.stringify({ ...report, findings }));
    const r = await ignore(cwd, ids.boom, '--reason', 'x');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`cannot ignore ${ids.boom}: its id does not belong to its fingerprint in ${file}`);
    expect(await textOf(cwd)).toBeNull();
  });
});

describe('control characters of a report', () => {
  // an 8-bit CSI, a bidi override and DEL: what JSON.stringify leaves raw
  const RAW_CONTROLS = /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
  const nasty = 'bad\u009b31m \u202eevil\u007f\u001b[2J end';

  it('are not stored, and no output prints one raw', async () => {
    const { cwd } = await project([raw({ message: nasty, details: { ruleId: 'r\u009bule' } })]);
    const report = JSON.parse(await readFile(join(cwd, '.smokejumper', 'runs', NEW, 'report.json'), 'utf8')) as Report;
    const id = (report.findings[0] as Report['findings'][number]).id;
    const add = await ignore(cwd, id, '--reason', 'why\u009bnot', '--json');
    const list = await ignore(cwd, '--list', '--json');
    const plain = await ignore(cwd, '--list');
    const undo = await ignore(cwd, '--undo', id, '--json');
    expect([add.code, list.code, plain.code, undo.code]).toEqual([0, 0, 0, 0]);
    for (const out of [add.stdout, list.stdout, plain.stdout, undo.stdout]) expect(out).not.toMatch(RAW_CONTROLS);
    expect(JSON.parse(add.stdout).added[0]).toMatchObject({ message: 'bad 31m evil [2J end', rule: 'r ule', reason: 'why not' });
  });

  it('that a person wrote into the file by hand are escaped in --json', async () => {
    const { cwd, ids } = await project();
    await ignore(cwd, ids.boom, '--reason', 'known');
    await writeFile(pathOf(cwd), ((await textOf(cwd)) as string).replace('known', 'kn\u009bown\u202e'));
    const list = await ignore(cwd, '--list', '--json');
    expect(list.stdout).not.toMatch(RAW_CONTROLS);
    expect(JSON.parse(list.stdout).entries[0].reason).toBe('kn\u009bown\u202e');
    const undo = await ignore(cwd, '--undo', ids.boom, '--json');
    expect(undo.stdout).not.toMatch(RAW_CONTROLS);
  });
});

describe('undoing and listing', () => {
  async function added() {
    const made = await project();
    await ignore(made.cwd, made.ids.boom, made.ids.wide, '--reason', 'known');
    return made;
  }

  it('removes the entries of the ids', async () => {
    const { cwd, ids } = await added();
    const r = await ignore(cwd, '--undo', ids.boom);
    expect(r).toMatchObject({ code: 0, stderr: '' });
    expect(r.stdout).toContain(pathOf(cwd));
    expect(await fieldsOf(cwd, 'id')).toEqual([[ids.wide]]);
  });

  it('removes nothing when one id has no entry', async () => {
    const { cwd, ids } = await added();
    const before = await textOf(cwd);
    const r = await ignore(cwd, '--undo', ids.boom, 'ffffffffffff');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('no entry for ffffffffffff');
    expect(await textOf(cwd)).toBe(before);
  });

  it('lists the entries with their scope and reason, also as JSON', async () => {
    const { cwd, ids } = await added();
    const r = await ignore(cwd, '--list');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`${ids.boom}  console  on /a  TypeError: boom`);
    expect(r.stdout).toContain('known');
    const json = await ignore(cwd, '--list', '--json');
    expect(JSON.parse(json.stdout)).toEqual({ file: pathOf(cwd), entries: await entriesOf(cwd) });
  });

  it('says that nothing is ignored when there is no file', async () => {
    const { cwd } = await project();
    const r = await ignore(cwd, '--list');
    expect(r).toMatchObject({ code: 0, stdout: `nothing is ignored: ${pathOf(cwd)} holds no entry\n` });
  });

  it('names an ignore file that is not valid and leaves it as it is', async () => {
    const { cwd, ids } = await project();
    await mkdir(join(cwd, 'smokejumper'));
    await writeFile(pathOf(cwd), '{"version":9}');
    const r = await ignore(cwd, ids.boom, '--reason', 'x');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(`${pathOf(cwd)} is not a valid ignore file`);
    expect(await textOf(cwd)).toBe('{"version":9}');
  });
});

describe('a command that says two things, or nothing', () => {
  const ID = 'aaaaaaaaaaaa';
  it.each([
    ['nothing', [], 'give the ids to ignore'],
    ['--list with an id', ['--list', ID], '--list takes no other'],
    ['--list with --undo', ['--list', '--undo', ID], '--list takes no other'],
    ['--undo with an id', ['--undo', ID, 'bbbbbbbbbbbb'], 'no entry for'],
    ['--undo with --reason', ['--undo', ID, '--reason', 'x'], '--undo takes no'],
    ['--undo with --everywhere', ['--undo', ID, '--everywhere', ID], '--undo takes no'],
    ['an id for a page and everywhere', [ID, '--everywhere', ID, '--reason', 'x'], `${ID} is given both`],
  ])('%s is a usage error', async (_name, args, problem) => {
    const { cwd } = await project();
    const r = await ignore(cwd, ...args);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(problem);
    expect(await textOf(cwd)).toBeNull();
  });

  it('needs a config', async () => {
    const cwd = await makeTempDir('sj-ignore-bare-');
    await mkdir(join(cwd, '.git'));
    const r = await ignore(cwd, ID, '--reason', 'x');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('smokejumper init');
  });
});
