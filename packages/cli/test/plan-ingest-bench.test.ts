import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { makeTempDir } from '../../../test/helpers/tmp';
import type { PlanPack } from '../src/commands/plan-answer';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { configYaml } from './helpers';

// A measurement, not a test: it asserts nothing and is skipped unless SMOKEJUMPER_BENCH is set to the path of a file. It runs
// `plan --ingest` of a pack of N routes with no flow (N drafts, all entries of specs.yaml) and appends the wall time to that file (D385).
//   env SMOKEJUMPER_BENCH=/abs/path/bench.txt npx -y pnpm@12.23.0 vitest run --project unit packages/cli/test/plan-ingest-bench.test.ts
const DRAFTS = Number(process.env['SMOKEJUMPER_BENCH_DRAFTS'] ?? 200);

describe.skipIf(process.env['SMOKEJUMPER_BENCH'] === undefined)('plan --ingest of many drafts (measurement)', { timeout: 300_000 }, () => {
  it(`writes ${DRAFTS} drafts`, async () => {
    const cwd = await makeTempDir('sj-ingest-bench-');
    const runDir = join(cwd, '.smokejumper', 'runs', '20261211-090000-abcd');
    const planDir = join(runDir, 'plan');
    await mkdir(planDir, { recursive: true });
    await writeFile(join(cwd, 'smokejumper.config.yaml'), configYaml({ baseURL: 'http://127.0.0.1:1', framework: 'generic' }));
    const routes = Array.from({ length: DRAFTS }, (_, i) => `/r${String(i).padStart(3, '0')}`);
    const answerPath = join(planDir, 'answer.json');
    const pack: PlanPack = {
      schemaVersion: 1,
      runDir,
      configPath: join(cwd, 'smokejumper.config.yaml'),
      specsDir: join(cwd, 'smokejumper', 'specs'),
      baseURL: 'http://localhost:3100',
      routes: routes.map((route, i) => ({ route, url: `http://localhost:3100${route}`, title: `Page ${i}`, links: [], screenshot: `plan/${i}.png`, snapshot: `plan/${i}.yml` })),
      answerPath,
      ingestCommand: `smokejumper plan --ingest '${answerPath}'`,
    };
    await writeFile(join(planDir, 'pack.json'), JSON.stringify(pack));
    await writeFile(
      answerPath,
      JSON.stringify({ drafter: { model: 'm', harness: 'h' }, drafts: routes.map((route) => ({ route, purpose: `What ${route} is for.`, flows: [], invariants: ['It loads'] })) }),
    );
    const f = fakeIo(cwd);
    const start = performance.now();
    const code = await runCli(['plan', '--ingest', answerPath], f.io);
    const ms = Math.round(performance.now() - start);
    await appendFile(process.env['SMOKEJUMPER_BENCH'] as string, `plan --ingest ${DRAFTS} drafts: exit ${code}, ${ms} ms\n`);
  });
});
