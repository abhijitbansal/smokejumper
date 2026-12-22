// `runAskedOf`: what a report records of what the specs asked for (D419), and its place in a run. Nothing here starts a browser: the
// run of the wiring tests is a `--changed` run that selected no spec.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { RunAsked } from '@smokejumper/core';
import { parseSpec, resolveConfig, type Spec } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { buildRunReport, type ExecuteArgs } from '../src/commands/shared';
import { runAskedOf, type RunAskedInput } from '../src/provenance/run-asked';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';

const BASE = 'http://localhost:3000';

const specOf = (id: string, frontmatter: string, body = ''): Spec => parseSpec(`---\n${frontmatter}\n---\n${body}`, `/work/specs/${id}.md`, '/work').spec;

const CHECKOUT = [
  'route: /checkout',
  'purpose: take a payment',
  'summary: the page of the till',
  'tags: [money]',
  'criticality: high',
  'sources: [app/checkout/page.tsx]',
  'viewports: [375]',
  'flows:',
  '  - id: pay',
  '    steps: [open the cart, click Pay]',
  '    expect: a receipt shows',
  'invariants: [the total is shown]',
  'checks:',
  '  console: { ignore: [{ pattern: ResizeObserver, reason: a browser quirk }] }',
  '  duplicate-requests: { allow: [/api/poll] }',
  'budgets: { transferKb: 900, lcpMs: 2500 }',
  'status: approved',
].join('\n');

const HOME = 'route: /\npurpose: p';

const specs = (): Spec[] => [specOf('home', HOME, 'private notes'), specOf('checkout', CHECKOUT, 'private notes')];

const targetsOf = (list: readonly Spec[]): RunAskedInput['targets'] => list.map((spec) => ({ spec, url: spec.frontmatter.route, viewports: [375], flowViewport: null }));

function asked(over: Partial<RunAskedInput> = {}): RunAsked | undefined {
  const list = over.specs ?? specs();
  return runAskedOf({ specs: list, targets: targetsOf(list), mode: 'run', excludes: [], baseURL: BASE, scrub: (text) => text, ...over }, () => undefined);
}

const specNamed = (got: RunAsked | undefined, id: string) => got?.specs.find((s) => s.id === id);

describe('runAskedOf', () => {
  it('records every spec by id with what decides what is checked, and nothing else', () => {
    const got = asked() as RunAsked;

    expect(got.specs.map((s) => s.id)).toEqual(['checkout', 'home']);
    expect(got.more).toBe(0);
    expect(specNamed(got, 'checkout')).toEqual({
      id: 'checkout', route: '/checkout', run: 'yes', status: 'approved', viewports: [375],
      flows: [{ id: 'pay', steps: ['open the cart', 'click Pay'], expect: 'a receipt shows' }],
      invariants: ['the total is shown'],
      ignores: [{ check: 'duplicate-requests', pattern: '/api/poll' }, { check: 'console', pattern: 'ResizeObserver', reason: 'a browser quirk' }],
      budgets: { lcpMs: 2500, transferKb: 900 },
      digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(specNamed(got, 'home')).toEqual({ id: 'home', route: '/', run: 'yes', status: 'draft', flows: [], invariants: [], ignores: [], digest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(JSON.stringify(got)).not.toMatch(/take a payment|till|money|high|page\.tsx|private notes|specs\//);
  });

  it('says which specs did not run and why: left out by a glob first, else not chosen', () => {
    const list = [...specs(), specOf('admin', 'route: /admin\npurpose: p'), specOf('legal', 'route: /legal\npurpose: p')];
    const got = asked({ specs: list, targets: targetsOf([list[0] as Spec]), excludes: ['/admin/**', '/admin'] });

    expect(got?.specs.map((s) => [s.id, s.run])).toEqual([['admin', 'excluded'], ['checkout', 'not-chosen'], ['home', 'yes'], ['legal', 'not-chosen']]);
  });

  it('reads a glob against the address of the spec too, as a run does', () => {
    const got = asked({ specs: [specOf('item', 'route: /items/[id]\nurl: /items/7\npurpose: p')], targets: [], excludes: ['/items/7'] });

    expect(got?.specs[0]?.run).toBe('excluded');
  });

  it('a crawl reads every spec it is not told to leave out', () => {
    const got = asked({ mode: 'crawl', targets: [], excludes: ['/checkout'] });

    expect(got?.specs.map((s) => [s.id, s.run])).toEqual([['checkout', 'excluded'], ['home', 'yes']]);
  });

  it('takes a known secret and a token out of every text', () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_X0zQ0GQ0E';
    const list = [specOf('a', `route: /a\npurpose: p\nflows: [{ id: in, steps: [type hunter2-pass, "open /x?token=${token}"] }]\ninvariants: [never hunter2-pass]`)];
    const got = asked({ specs: list, scrub: (text) => text.replaceAll('hunter2-pass', 'REDACTED') });

    expect(JSON.stringify(got)).not.toMatch(/hunter2|dozjg/);
    expect(got?.specs[0]?.flows[0]?.steps[0]).toBe('type REDACTED');
  });

  const digestOf = (frontmatter: string, body = ''): string => asked({ specs: [specOf('a', frontmatter, body)] })?.specs[0]?.digest as string;
  const A = 'route: /a\npurpose: p\nflows: [{ id: f, steps: [go] }]\ninvariants: [one, two]';

  it.each([
    ['the purpose', A.replace('purpose: p', 'purpose: another'), ''],
    ['the notes', A, 'new notes'],
    ['its tags', `${A}\ntags: [new]`, ''],
  ])('has the same digest when only %s changed', (_name, frontmatter, body) => {
    expect(digestOf(frontmatter, body)).toBe(digestOf(A));
  });

  it.each([
    ['a step', A.replace('[go]', '[stop]')],
    ['the status', `${A}\nstatus: approved`],
    ['the address it is read at', `${A}\nurl: /a?x=1`],
    ['the sign-in', `${A}\nauth: admin`],
    ['what counts as a duplicate request', `${A}\nchecks: { duplicate-requests: { crossOrigin: true } }`],
  ])('has another digest when %s changed', (_name, frontmatter) => {
    expect(digestOf(frontmatter)).not.toBe(digestOf(A));
  });

  it('has another digest when a text differs only past the cut', () => {
    const long = (end: string) => A.replace('[go]', `["${'x '.repeat(200)}${end}"]`);

    expect(digestOf(long('a'))).not.toBe(digestOf(long('b')));
  });

  it.each([['a crawl of another site', { anonymous: true }], ['a run with no config', { noConfig: true }]])('records nothing for %s', (_name, over) => {
    expect(asked(over)).toBeUndefined();
  });

  it('gives nothing and says so when it cannot be made: a run does not fail for it', () => {
    const warn = vi.fn();
    const list = specs();
    const got = runAskedOf({ specs: list, targets: [], mode: 'run', excludes: [], baseURL: BASE, scrub: () => { throw new Error('no scrubber'); } }, warn);

    expect(got).toBeUndefined();
    expect(warn).toHaveBeenCalledWith('what the specs asked for is not recorded in this report: no scrubber');
  });
});

/** A run with nothing to run: `--changed` affected no spec, so no browser starts. */
async function emptyRun(over: Partial<ExecuteArgs> = {}) {
  const dir = await makeTempDir('sj-run-asked-');
  const home = await makeTempDir('sj-run-asked-home-');
  const f = fakeIo(dir, { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, SMOKEJUMPER_API_KEY: 'sk-test-hunter2-pass' });
  const config = resolveConfig({ baseURL: BASE, exclude: ['/admin'] }, dir, join(dir, 'smokejumper.config.yaml'));
  const impact = { ...richReport().impact!, affected: [], reason: {}, newRoutes: [], warnings: [] };
  const args: ExecuteArgs = {
    io: f.io, opts: {}, config, mode: 'run', baseURL: config.baseURL, reachableURL: config.baseURL,
    specs: [specOf('admin', 'route: /admin\npurpose: p'), specOf('home', 'route: /\npurpose: p\ninvariants: [it says sk-test-hunter2-pass]')],
    targets: [], changed: { base: 'main', impact }, exclusion: { globs: ['/admin'], patterns: ['/admin'], paths: [], routes: [], by: 'exclude in the config' },
    ...over,
  };
  const { runDir } = await buildRunReport(args, { useBaseline: false });
  return JSON.parse(await readFile(join(runDir, 'report.json'), 'utf8')) as { run: { asked?: RunAsked; config: { settings: Array<{ key: string; items?: string[] }> } } };
}

describe('a run records what its specs asked for', () => {
  it('writes run.asked with every spec, the secrets of the run taken out, and the entries of the list settings', async () => {
    const { run } = await emptyRun();

    expect(run.asked?.specs.map((s) => [s.id, s.run, s.invariants])).toEqual([['admin', 'excluded', []], ['home', 'not-chosen', ['it says REDACTED']]]);
    expect(run.config.settings.find((s) => s.key === 'exclude')?.items).toEqual(['/admin']);
  });

  it('writes none for a crawl of another site', async () => {
    const { run } = await emptyRun({ anonymous: true });

    expect(run).not.toHaveProperty('asked');
  });
});
