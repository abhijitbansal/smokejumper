import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { legendText } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { shellQuote } from '../src/commands/review-pack';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';
import { configYaml } from './helpers';
import { withoutAttachedLine } from './attached-line';
import { packFiles } from './pack-files';

// The review pass refreshes specs (D332, Task 5): the pack offers the specs of its routes, and `review --ingest` applies the
// `specUpdates` of an answer to the drafts the tool wrote, proposes the rest, and never lets a skipped update fail the review.
// No browser: the run directory is built by hand, the commands run in process on a temp project.

export const RUN_ID = '20261206-090000-abcd';

export const STARTED_DAY = '2026-12-06';

export const TODAY = new Date('2027-01-15T10:00:00.000Z');

export const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export const CONFIG = configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' });

export const REVIEWER = { model: 'claude-haiku-5-5', harness: 'claude-code' };

export const SPECS_REL = join('smokejumper', 'specs');

export const YAML_REL = join(SPECS_REL, 'specs.yaml');

export const MD_REL = join(SPECS_REL, 'contact.md');

export const LEGEND = legendText();

/** What 0.3 writes for a draft: purpose, flows and invariants carry a mark of the tool. `about` is a draft with no mark at all. */
export const SPECS_YAML = `pricing:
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

export const CONTACT_MD = '---\nroute: /contact\npurpose: How to reach us\nstatus: approved\n---\nKeep me.\n';

export function pg(route: string, viewport: number): PageResult {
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

export const ROUTES = ['/pricing', '/about', '/contact'];

export const pagesOf = (routes: string[]): PageResult[] => routes.flatMap((r) => [pg(r, 375), pg(r, 1440)]);

export interface Fixture {
  cwd: string;
  dir: string;
  specsDir: string;
  yamlPath: string;
  mdPath: string;
}

export interface FixtureOptions {
  report?: Partial<Report>;
  specs?: boolean;
  config?: boolean;
  startedAt?: string;
}

/** A project with a config, three specs and a run directory built from a report and tiny PNG files. */
export async function fixture(opts: FixtureOptions = {}): Promise<Fixture> {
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
  if (opts.config !== false) await writeFile(join(cwd, 'smokejumper.config.yaml'), CONFIG);
  if (opts.specs !== false) {
    await mkdir(specsDir, { recursive: true });
    await writeFile(join(specsDir, 'specs.yaml'), SPECS_YAML);
    await writeFile(join(specsDir, 'contact.md'), CONTACT_MD);
  }
  return { cwd, dir, specsDir, yamlPath: join(specsDir, 'specs.yaml'), mdPath: join(specsDir, 'contact.md') };
}

export async function review(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['review', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: withoutAttachedLine(f.stderr()) };
}

export const answerOf = (specUpdates?: unknown[], over: Record<string, unknown> = {}) => ({
  reviewer: REVIEWER,
  findings: [],
  ...(specUpdates === undefined ? {} : { specUpdates }),
  ...over,
});

export async function ingest(fx: Fixture, answer: unknown, extra: string[] = [], cwd: string = fx.cwd) {
  const file = join(fx.dir, 'review', 'answer.json');
  await mkdir(join(fx.dir, 'review'), { recursive: true });
  await writeFile(file, JSON.stringify(answer));
  return review(cwd, [fx.dir, '--ingest', file, ...extra]);
}

export const read = (file: string): Promise<string> => readFile(file, 'utf8');

export const readJson = async (file: string) => JSON.parse(await read(file));

export const readOptional = (file: string): Promise<string | null> => read(file).catch(() => null);

export const packJson = (fx: Fixture) => readJson(join(fx.dir, 'review', 'pack.json'));

export const packMd = (fx: Fixture) => packFiles(fx.dir);

export const proposalsOf = async (fx: Fixture) => (await readJson(join(fx.dir, 'spec-proposals.json'))) as { stamp: unknown; proposals: Array<Record<string, unknown>> };

export const showWith = (fx: Fixture): string => `show it with: npx smokejumper spec proposals ${shellQuote(fx.dir)}`;

/** A pack for the fixture's run, built by the command, so every test starts from what a real `review` writes. */
export async function withPack(opts: FixtureOptions = {}, args: string[] = []): Promise<Fixture> {
  const fx = await fixture(opts);
  expect((await review(fx.cwd, [fx.dir, ...args])).code).toBe(0);
  return fx;
}

export const sameText = async (files: string[]): Promise<Array<string | null>> => Promise.all(files.map(readOptional));
