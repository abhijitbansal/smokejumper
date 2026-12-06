import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserServer } from 'playwright';
import { isBuildCurrent, writeBuildStamp } from './fixture-build-cache.ts';
import { gate, lintManifest, scoreRun, type EvalMode, type EvalFinding, type ManifestItem, type Score } from './eval-score.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(root, 'fixtures', 'buggy-shop');
const cliBin = join(root, 'packages', 'cli', 'dist', 'cli.js');
const port = Number(process.env.FIXTURE_PORT ?? 3100);
const baseURL = `http://localhost:${port}`;
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', PREVIEW_URL: baseURL };

function exec(command: string, args: string[], cwd: string, extraEnv: Record<string, string> = {}, quiet = false): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...env, ...extraEnv } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d));
    child.stderr.on('data', (d: Buffer) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (!quiet && code !== 0) process.stderr.write(stdout + stderr);
      resolve({ code, stdout, stderr });
    });
  });
}

async function build(label: string, command: string, args: string[], cwd: string): Promise<void> {
  const r = await exec(command, args, cwd);
  if (r.code !== 0) throw new Error(`${label} failed (exit ${r.code})`);
}

const lockfile = join(root, 'pnpm-lock.yaml');
async function buildFixture(): Promise<string> {
  if (await isBuildCurrent(fixtureDir, lockfile)) return 'cached';
  await build('fixture build', process.execPath, [join(root, 'scripts', 'fixture.ts'), 'build'], root);
  await writeBuildStamp(fixtureDir, lockfile);
  return 'built';
}

function portFree(p: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(p, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function waitFor200(url: string, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status === 200) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`fixture did not answer 200 at ${url} within ${ms / 1000} s`);
}

interface CliRun {
  mode: EvalMode;
  wallMs: number;
  pages: number;
  findings: EvalFinding[];
  /** The process exit code; -1 when the process died on a signal. */
  exitCode: number;
  modelCalls: number;
  skippedFlows: number;
}

/** Each mode writes to its own runs dir (read by the fixture config), so parallel runs never share `latest.txt`. */
async function runCli(mode: EvalMode, ws: string): Promise<CliRun> {
  const args = mode === 'run' ? ['run', '--json', '--no-model'] : ['crawl', `${baseURL}/`, '--json'];
  const runsDir = await mkdtemp(join(tmpdir(), `sj-evalruns-${mode}-`));
  const started = Date.now();
  let r: Awaited<ReturnType<typeof exec>>;
  try {
    r = await exec(process.execPath, [cliBin, ...args], fixtureDir, { SMOKEJUMPER_BROWSER_WS: ws, SMOKEJUMPER_RUNS_DIR: runsDir }, true);
  } finally {
    await rm(runsDir, { recursive: true, force: true });
  }
  const wallMs = Date.now() - started;
  process.stderr.write(`--- ${mode} ---\n${r.stderr}`);
  let report: { findings: EvalFinding[]; pages: unknown[]; summary: { modelCalls: number; flows: { skipped: number } } };
  try {
    report = JSON.parse(r.stdout);
  } catch {
    throw new Error(`smokejumper ${mode} printed no report (exit ${r.code})`);
  }
  return { mode, wallMs, pages: report.pages.length, findings: report.findings, exitCode: r.code ?? -1, modelCalls: report.summary.modelCalls, skippedFlows: report.summary.flows.skipped };
}

function perRoute(findings: EvalFinding[]): string {
  const rows = new Map<string, Map<string, number>>();
  for (const f of findings) {
    const byCheck = rows.get(f.route) ?? new Map<string, number>();
    const key = `${f.source}${f.status === 'suppressed' ? ' (suppressed)' : ''}`;
    byCheck.set(key, (byCheck.get(key) ?? 0) + 1);
    rows.set(f.route, byCheck);
  }
  return [...rows.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([route, checks]) => `    ${route}: ${[...checks.entries()].map(([c, n]) => `${c} x${n}`).join(', ')}`)
    .join('\n');
}

/** `plan --no-model --all` into an empty specs dir, then check the drafts load: `run --spec <nothing>` parses every spec first. */
async function planCheck(): Promise<{ ok: boolean; drafted: number; detail: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'sj-evalplan-'));
  try {
    await writeFile(join(dir, 'smokejumper.config.mjs'), `export default { baseURL: '${baseURL}', specsDir: 'drafts', viewports: [1440] };\n`);
    const plan = await exec(process.execPath, [cliBin, 'plan', '--all', '--no-model'], dir, {}, true);
    const drafted = existsSync(join(dir, 'drafts')) ? (await readdir(join(dir, 'drafts'))).filter((f) => f.endsWith('.md')).length : 0;
    if (plan.code !== 0 || drafted === 0) return { ok: false, drafted, detail: `plan exited ${plan.code}: ${plan.stderr.slice(-300)}` };
    const check = await exec(process.execPath, [cliBin, 'run', '--spec', 'no-such-spec-zz'], dir, {}, true);
    const loaded = check.stderr.includes('matches no spec') && !check.stderr.includes('invalid');
    return { ok: loaded, drafted, detail: loaded ? '' : check.stderr.slice(-400) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

let server: ChildProcess | undefined;
let browserServer: BrowserServer | undefined;
function stopServer(): void {
  if (server?.pid) {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
}
async function stopAll(): Promise<void> {
  stopServer();
  await browserServer?.close().catch(() => undefined);
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    stopAll().finally(() => process.exit(130));
  });
}

async function main(): Promise<number> {
  const started = Date.now();
  if (!(await portFree(port))) {
    console.error(`eval: port ${port} is busy. Stop whatever uses it or set FIXTURE_PORT to a free port.`);
    return 2;
  }
  const [, fixtureState] = await Promise.all([
    build('CLI build', join(root, 'node_modules', '.bin', 'tsup'), [], join(root, 'packages', 'cli')),
    buildFixture(),
  ]);
  console.log(`fixture build: ${fixtureState}`);

  server = spawn(process.execPath, [join(root, 'scripts', 'fixture.ts'), 'start'], { cwd: root, env: { ...env, FIXTURE_PORT: String(port) }, stdio: 'ignore', detached: true });
  try {
    await waitFor200(`${baseURL}/`, 60_000);
    browserServer = await chromium.launchServer({ headless: true });
    const ws = browserServer.wsEndpoint();
    const manifest = JSON.parse(readFileSync(join(fixtureDir, 'manifest.json'), 'utf8')) as ManifestItem[];
    const lint = lintManifest(manifest);
    if (lint.length > 0) {
      for (const error of lint) console.error(`eval: ${error}`);
      return 2;
    }
    const runs = await Promise.all((['run', 'crawl'] as const).map((mode) => runCli(mode, ws)));
    const results = runs.map((cli) => ({
      run: cli,
      score: scoreRun({ findings: cli.findings, summary: { exitCode: cli.exitCode } }, manifest, { mode: cli.mode, flows: cli.mode === 'run', model: false }),
    }));
    console.log('\nmode   recall        pending  clean hits  false positives  trap hits  exit  pages  model calls  wall');
    let pass = true;
    for (const { run: r, score } of results) {
      console.log(
        `${r.mode.padEnd(6)} ${`${(score.recall * 100).toFixed(0)}% (${score.found.length}/${score.applicable})`.padEnd(13)} ${`${score.pending.found}/${score.pending.total}`.padEnd(8)} ${String(score.cleanRouteFindings).padEnd(11)} ${String(score.falsePositives.length).padEnd(16)} ${(score.trapHits.join(',') || '-').padEnd(10)} ${String(score.exitCode).padEnd(5)} ${String(r.pages).padEnd(6)} ${String(r.modelCalls).padEnd(12)} ${(r.wallMs / 1000).toFixed(1)} s`,
      );
      const g = gate(score);
      if (r.modelCalls > 0 || r.skippedFlows > 0) {
        g.pass = false;
        g.reasons.push(`${r.modelCalls} model call(s) and ${r.skippedFlows} skipped flow(s): the committed action cache should replay every fixture flow with no model`);
      }
      if (!g.pass) {
        pass = false;
        for (const reason of g.reasons) console.log(`  GATE FAIL (${r.mode}): ${reason}`);
      }
    }
    const planned = await planCheck();
    console.log(`\nplan --no-model --all: ${planned.drafted} drafts, ${planned.ok ? 'all validate' : `INVALID: ${planned.detail}`}`);
    if (!planned.ok) pass = false;
    console.log('\nfindings per route:');
    for (const { run: r } of results) console.log(`  ${r.mode}\n${perRoute(r.findings)}`);
    console.log('\nnot scored: the shipping-total judge bug (needs a model).');
    console.log(`eval wall time: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return pass ? 0 : 1;
  } finally {
    await stopAll();
  }
}

main().then(
  (code) => process.exit(code),
  async (e: unknown) => {
    await stopAll();
    console.error(`eval: ${(e as Error).message}`);
    process.exit(2);
  },
);
