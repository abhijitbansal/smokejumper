import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gate, scoreRun, type EvalMode, type EvalFinding, type ManifestItem, type Score } from './eval-score.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(root, 'fixtures', 'buggy-shop');
const cliBin = join(root, 'packages', 'cli', 'dist', 'cli.js');
const port = Number(process.env.FIXTURE_PORT ?? 3100);
const baseURL = `http://localhost:${port}`;
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', PREVIEW_URL: baseURL };

function run(label: string, command: string, args: string[], cwd: string): void {
  const r = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`eval: ${label} failed (exit ${r.status})`);
    process.exit(1);
  }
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
  exitCode: number | null;
}

function runCli(mode: EvalMode): CliRun {
  const args = mode === 'run' ? ['run', '--json'] : ['crawl', `${baseURL}/`, '--json'];
  const started = Date.now();
  const r = spawnSync(process.execPath, [cliBin, ...args], { cwd: fixtureDir, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const wallMs = Date.now() - started;
  process.stderr.write(r.stderr);
  let report: { findings: EvalFinding[]; pages: unknown[] };
  try {
    report = JSON.parse(r.stdout);
  } catch {
    throw new Error(`smokejumper ${mode} printed no report (exit ${r.status})`);
  }
  return { mode, wallMs, pages: report.pages.length, findings: report.findings, exitCode: r.status };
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

let server: ChildProcess | undefined;
function stopServer(): void {
  if (server?.pid) {
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    stopServer();
    process.exit(130);
  });
}

async function main(): Promise<number> {
  if (!(await portFree(port))) {
    console.error(`eval: port ${port} is busy. Stop whatever uses it or set FIXTURE_PORT to a free port.`);
    return 2;
  }
  run('CLI build', join(root, 'node_modules', '.bin', 'tsup'), [], join(root, 'packages', 'cli'));
  run('fixture build', process.execPath, [join(root, 'scripts', 'fixture.ts'), 'build'], root);

  server = spawn(process.execPath, [join(root, 'scripts', 'fixture.ts'), 'start'], { cwd: root, env: { ...env, FIXTURE_PORT: String(port) }, stdio: 'ignore', detached: true });
  try {
    await waitFor200(`${baseURL}/`, 60_000);
    const manifest = JSON.parse(readFileSync(join(fixtureDir, 'manifest.json'), 'utf8')) as ManifestItem[];
    const results: Array<{ run: CliRun; score: Score }> = [];
    for (const mode of ['run', 'crawl'] as const) {
      const cli = runCli(mode);
      results.push({ run: cli, score: scoreRun({ findings: cli.findings }, manifest, { mode, flows: false, model: false }) });
    }
    console.log('\nmode   recall        false positives  trap hits  pages  wall');
    let pass = true;
    for (const { run: r, score } of results) {
      console.log(
        `${r.mode.padEnd(6)} ${`${(score.recall * 100).toFixed(0)}% (${score.found.length}/${score.applicable})`.padEnd(13)} ${String(score.falsePositives.length).padEnd(16)} ${(score.trapHits.join(',') || '-').padEnd(10)} ${String(r.pages).padEnd(6)} ${(r.wallMs / 1000).toFixed(1)} s`,
      );
      const g = gate(score);
      if (!g.pass) {
        pass = false;
        for (const reason of g.reasons) console.log(`  GATE FAIL (${r.mode}): ${reason}`);
      }
    }
    console.log('\nfindings per route:');
    for (const { run: r } of results) console.log(`  ${r.mode}\n${perRoute(r.findings)}`);
    console.log('\nnot scored yet: flow-only bug (needs flows) and the shipping-total judge bug (needs a model).');
    return pass ? 0 : 1;
  } finally {
    stopServer();
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    stopServer();
    console.error(`eval: ${(e as Error).message}`);
    process.exit(2);
  },
);
