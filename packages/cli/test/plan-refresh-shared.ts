import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { legendText, loadSpecs } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { shellQuote } from '../src/commands/review-pack';
import { offeredSpecs } from '../src/commands/spec-refresh-answer';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

// `plan --refresh` and its ingest (D333, Task 7): a pack for the specs that exist, and an answer whose `specUpdates` are applied
// by the same code as the review pass's (drafts in place, everything else a proposal). No browser here: the pack is written by
// hand, as `plan --refresh` writes it; the browser run is `plan-pack.browser.test.ts`.

export const CONFIG = configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' });

export const PACKED_AT = '2026-12-19T23:30:00.000Z';

export const PACKED_DAY = '2026-12-19';

export const TODAY = new Date('2027-01-15T10:00:00.000Z');

export const DRAFTER = { model: 'claude-haiku-5-5', harness: 'claude-code' };

export const SPECS_REL = join('smokejumper', 'specs');

export const YAML_REL = join(SPECS_REL, 'specs.yaml');

export const LEGEND = legendText();

/** A draft the tool wrote (purpose, flows and invariants marked `ai`) and a draft with no mark at all (its purpose is the user's). */
export const SPECS_YAML = `pricing:
  route: /pricing
  purpose: Show the plans and their prices # from: ai (claude-code, 2026-01-01)
  flows:
    # from: ai (claude-code, 2026-01-01)
    - id: buy
      steps:
        - Click "Choose Pro"
  invariants:
    # from: ai (claude-code, 2026-01-01)
    - Prices are in dollars
  status: draft
about:
  route: /about
  purpose: Who we are
  status: draft
`;

export const CONTACT_MD = '---\nroute: /contact\npurpose: How to reach us\nstatus: approved\n---\nKeep me.\n';

export const ROUTES = ['/pricing', '/about', '/contact'];

export interface Fixture {
  cwd: string;
  runDir: string;
  planDir: string;
  specsDir: string;
  yamlPath: string;
  mdPath: string;
  answerPath: string;
  packPath: string;
}

export async function project(): Promise<Fixture> {
  const cwd = await makeTempDir('sj-plan-refresh-');
  const runDir = join(cwd, '.smokejumper', 'runs', '20261219-090000-abcd');
  const planDir = join(runDir, 'plan');
  const specsDir = join(cwd, SPECS_REL);
  await mkdir(planDir, { recursive: true });
  await mkdir(specsDir, { recursive: true });
  await writeFile(join(cwd, 'smokejumper.config.yaml'), CONFIG);
  await writeFile(join(specsDir, 'specs.yaml'), SPECS_YAML);
  await writeFile(join(specsDir, 'contact.md'), CONTACT_MD);
  return { cwd, runDir, planDir, specsDir, yamlPath: join(specsDir, 'specs.yaml'), mdPath: join(specsDir, 'contact.md'), answerPath: join(planDir, 'answer.json'), packPath: join(planDir, 'pack.json') };
}

/** The pack `plan --refresh` writes for the project, as a plain object so a test can edit it into a bad shape. */
export async function refreshPackOf(f: Fixture, over: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const specs = (await loadSpecs(f.specsDir, f.cwd)).specs;
  return {
    schemaVersion: 1,
    kind: 'refresh',
    packedAt: PACKED_AT,
    runDir: f.runDir,
    configPath: join(f.cwd, 'smokejumper.config.yaml'),
    specsDir: f.specsDir,
    baseURL: 'http://localhost:3100',
    routes: ROUTES.map((route, i) => ({ route, url: `http://localhost:3100${route}`, title: `Page ${i + 1}`, links: [], snapshot: `plan/${i + 1}.yml` })),
    answerPath: f.answerPath,
    ingestCommand: `smokejumper plan --ingest ${shellQuote(f.answerPath)}`,
    refreshable: offeredSpecs(specs, new Set(ROUTES)),
    ...over,
  };
}

export async function refreshProject(over: Record<string, unknown> = {}): Promise<Fixture> {
  const f = await project();
  await writeFile(f.packPath, JSON.stringify(await refreshPackOf(f, over)));
  return f;
}

/** A project with a draft pack (no `kind`), as `plan --pack` wrote it before 0.3. */
export async function draftProject(over: Record<string, unknown> = {}): Promise<Fixture> {
  const f = await project();
  const { kind: _kind, packedAt: _packedAt, refreshable: _refreshable, ...draftPack } = await refreshPackOf(f);
  await writeFile(f.packPath, JSON.stringify({ ...draftPack, routes: [{ route: '/new', url: 'http://localhost:3100/new', title: 'New', links: [], snapshot: 'plan/1.yml' }], ...over }));
  return f;
}

export async function ingest(f: Fixture, answer: unknown, args: string[] = []) {
  await writeFile(f.answerPath, typeof answer === 'string' ? answer : JSON.stringify(answer));
  const io = fakeIo(f.cwd);
  const code = await runCli(['plan', '--ingest', f.answerPath, ...args], io.io);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

export async function plan(cwd: string, args: string[], env: Record<string, string> = {}) {
  const io = fakeIo(cwd, env);
  const code = await runCli(['plan', ...args], io.io);
  return { code, stdout: io.stdout(), stderr: io.stderr() };
}

export const answerOf = (specUpdates: unknown[], drafter: Record<string, unknown> = DRAFTER) => ({ drafter, specUpdates });

export const read = (file: string): Promise<string> => readFile(file, 'utf8');

export const readOptional = (file: string): Promise<string | null> => read(file).catch(() => null);

export const sameText = (files: string[]): Promise<Array<string | null>> => Promise.all(files.map(readOptional));

export const specIds = async (f: Fixture): Promise<string[]> => (await loadSpecs(f.specsDir, f.cwd)).specs.map((s) => s.id).sort();

export const proposalsOf = async (f: Fixture) => JSON.parse(await read(join(f.runDir, 'spec-proposals.json'))) as { source: string; stamp: unknown; proposals: Array<Record<string, unknown>> };

export const showWith = (f: Fixture): string => `show it with: npx smokejumper spec proposals ${shellQuote(f.runDir)}`;
