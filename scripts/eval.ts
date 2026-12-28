import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserServer } from 'playwright';
import { isBuildCurrent, writeBuildStamp } from './fixture-build-cache.ts';
import { beaconTrapProblem, startBackends, type Backends } from './held-out-backends.ts';
import { parsePreviewOrigin, previewEnv } from './eval-preview.ts';
import { watchServer } from './eval-servers.ts';
import { gate, gateContent, gateKeyboard, gateLayout, gatePageBasics, gatePerf, gateSecurity, lintHeldOutPerf, lintHeldOutSecurity, lintManifest, scoreCliRun, scoreContent, scoreKeyboard, scoreLayout, scorePageBasics, scorePerf, scoreSecurity, type EvalMode, type ContentScore, type EvalFinding, type KeyboardScore, type LayoutScore, type ManifestItem, type PerfScore, type Score, type ScorePage, type SecurityScore } from './eval-score.ts';
import { anonymousCrawlTarget, isMeasured, parseEvalArgs, parseLabels, scoreLabels, summarizeUrlRun, unmeasuredReasons, FALSE_POSITIVE_TARGET_PER_20_PAGES, type Label, type UrlFinding, type UrlRunReport } from './eval-url.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(root, 'fixtures', 'buggy-shop');
const heldOutDir = join(root, 'fixtures', 'held-out-vite');
const viteBin = join(heldOutDir, 'node_modules', 'vite', 'bin', 'vite.js');
const cliBin = join(root, 'packages', 'cli', 'dist', 'cli.js');
const port = Number(process.env.FIXTURE_PORT ?? 3100);
const baseURL = `http://localhost:${port}`;
// the CLI writes a run log (D344): the eval's logs go to a folder of their own, never to the home folder
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1', PREVIEW_URL: baseURL, SMOKEJUMPER_LOG_DIR: join(tmpdir(), 'smokejumper-eval-logs') };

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
  /** Every page pass of the report: the gate reads which were skipped or incomplete. */
  passes: ScorePage[];
  budgetExhausted: boolean;
  findings: EvalFinding[];
  /** The process exit code; -1 when the process died on a signal. */
  exitCode: number;
  modelCalls: number;
  skippedFlows: number;
  /** The report fields `eval --url` keeps. */
  urlReport: UrlRunReport;
}

/** One app the eval runs the CLI against: its folder (config, specs, manifest), its URL and what its config reads from the environment. */
interface Target {
  name: string;
  dir: string;
  baseURL: string;
  env: Record<string, string>;
  /** The crawl's start URL; defaults to the origin's root. */
  startURL?: string;
}

/** Each mode writes to its own runs dir (read by the fixture config), so parallel runs never share `latest.txt`. */
async function runCli(target: Target, mode: EvalMode, ws: string): Promise<CliRun> {
  const args = mode === 'run' ? ['run', '--json', '--no-model'] : ['crawl', target.startURL ?? `${target.baseURL}/`, '--json'];
  const runsDir = await mkdtemp(join(tmpdir(), `sj-evalruns-${mode}-`));
  const started = Date.now();
  let r: Awaited<ReturnType<typeof exec>>;
  try {
    r = await exec(process.execPath, [cliBin, ...args], target.dir, { ...target.env, GIT_CEILING_DIRECTORIES: root, SMOKEJUMPER_BROWSER_WS: ws, SMOKEJUMPER_RUNS_DIR: runsDir }, true);
  } finally {
    await rm(runsDir, { recursive: true, force: true });
  }
  const wallMs = Date.now() - started;
  process.stderr.write(`--- ${target.name} ${mode} ---\n${r.stderr}`);
  let report: {
    findings: Array<EvalFinding & UrlFinding>;
    pages: Array<UrlRunReport['pages'][number] & ScorePage>;
    summary: { modelCalls: number; budgetExhausted: boolean; flows: { skipped: number } };
  };
  try {
    report = JSON.parse(r.stdout);
  } catch {
    throw new Error(`smokejumper ${mode} on ${target.name} printed no report (exit ${r.code})`);
  }
  return {
    mode,
    wallMs,
    pages: report.pages.length,
    passes: report.pages,
    budgetExhausted: report.summary.budgetExhausted,
    findings: report.findings,
    exitCode: r.code ?? -1,
    modelCalls: report.summary.modelCalls,
    skippedFlows: report.summary.flows.skipped,
    urlReport: { exitCode: r.code ?? -1, budgetExhausted: report.summary.budgetExhausted, findings: report.findings, pages: report.pages },
  };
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
    await writeFile(join(dir, 'smokejumper.config.yaml'), `baseURL: ${JSON.stringify(baseURL)}\nspecsDir: drafts\nviewports: [1440]\n`);
    const plan = await exec(process.execPath, [cliBin, 'plan', '--all', '--no-model'], dir, {}, true);
    // skeleton drafts are entries of drafts/specs.yaml (D247), so the count is the one `plan` prints: "plan: drafted <n> spec(s)"
    const drafted = Number(/^plan: drafted (\d+) spec/m.exec(plan.stderr)?.[1] ?? 0);
    if (plan.code !== 0 || drafted === 0) return { ok: false, drafted, detail: `plan exited ${plan.code}: ${plan.stderr.slice(-300)}` };
    const check = await exec(process.execPath, [cliBin, 'run', '--spec', 'no-such-spec-zz'], dir, {}, true);
    const loaded = check.stderr.includes('matches no spec') && !check.stderr.includes('invalid');
    return { ok: loaded, drafted, detail: loaded ? '' : check.stderr.slice(-400) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const servers: ChildProcess[] = [];
let backends: Backends | undefined;
let browserServer: BrowserServer | undefined;
let stopping = false;

/** Watches a server the eval started: the returned promise rejects when it dies mid-run (see `watchServer`). The no-op catch only marks it handled, so a death between two races is not an unhandled rejection; a race still sees the rejection. */
function watchSpawned(child: ChildProcess, name: string): Promise<never> {
  const watcher = watchServer(child, name, () => stopping);
  watcher.catch(() => undefined);
  return watcher;
}

/** Runs `work` and fails with the watcher's error when a server it needs dies first, so unreachable pages are an eval error and not false positives. */
function whileServersLive<T>(work: Promise<T>, watchers: Array<Promise<never>>): Promise<T> {
  return Promise.race([work, ...watchers]);
}

function stopServers(): void {
  stopping = true;
  for (const server of servers) {
    if (!server.pid) continue;
    try {
      process.kill(-server.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  }
}
async function stopAll(): Promise<void> {
  stopServers();
  await backends?.close().catch(() => undefined);
  await browserServer?.close().catch(() => undefined);
}

/** `vite preview` on port 0 prints the address it got; read it from there, so no fixed port is ever used. */
function readPreviewOrigin(preview: ChildProcess, ms: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`vite preview printed no address within ${ms / 1000} s: ${out.slice(-300)}`)), ms);
    const onData = (d: Buffer): void => {
      out += d;
      const origin = parsePreviewOrigin(out);
      if (origin !== null) {
        clearTimeout(timer);
        resolve(origin);
      }
    };
    preview.stdout?.on('data', onData);
    preview.stderr?.on('data', onData);
    preview.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`vite preview exited ${code}: ${out.slice(-300)}`));
    });
  });
}

/** Builds the held-out app, starts its two backends and `vite preview` on free ports, and returns the target to run the CLI against, the backends (the beacon count) and the watcher of the preview server. */
async function startHeldOut(): Promise<{ target: Target; backends: Backends; watcher: Promise<never> }> {
  await build('held-out build', process.execPath, [viteBin, 'build'], heldOutDir);
  const started = await startBackends();
  backends = started;
  const runtimeEnv = { HELD_OUT_API_ORIGIN: started.apiOrigin, HELD_OUT_THIRD_PARTY_ORIGIN: started.thirdPartyOrigin };
  const preview = spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', '0', '--strictPort'], {
    cwd: heldOutDir,
    env: previewEnv(env, runtimeEnv),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  servers.push(preview);
  const watcher = watchSpawned(preview, 'vite preview');
  const origin = await readPreviewOrigin(preview, 60_000);
  await waitFor200(`${origin}/`, 60_000);
  return { target: { name: 'held-out-vite', dir: heldOutDir, baseURL: origin, env: { ...runtimeEnv, PREVIEW_URL: origin } }, backends: started, watcher };
}

interface ScoredRun {
  run: CliRun;
  score: Score;
  /** The advisory perf findings, scored apart from `score` (the gate never sees them). */
  perf: PerfScore;
  /** The advisory security findings, scored apart in the same way. */
  security: SecurityScore;
  /** The advisory layout findings, scored apart in the same way, on both apps. */
  layout: LayoutScore;
  /** The advisory content findings, on both apps. */
  content: ContentScore;
  /** The advisory page-basics findings, on both apps. */
  'page-basics': ContentScore;
  /** The advisory keyboard findings, on both apps. */
  keyboard: KeyboardScore;
}

const ADVISORY_GATES = { perf: gatePerf, security: gateSecurity, layout: gateLayout, content: gateContent, 'page-basics': gatePageBasics, keyboard: gateKeyboard };

async function scoreTarget(target: Target, manifest: ManifestItem[], ws: string): Promise<ScoredRun[]> {
  const runs = await Promise.all((['run', 'crawl'] as const).map((mode) => runCli(target, mode, ws)));
  return runs.map((run) => {
    const report = { findings: run.findings, pages: run.passes };
    return { run, score: scoreCliRun(run, manifest), perf: scorePerf(report, manifest, run.mode), security: scoreSecurity(report, manifest, run.mode), layout: scoreLayout(report, manifest, run.mode), content: scoreContent(report, manifest, run.mode), 'page-basics': scorePageBasics(report, manifest, run.mode), keyboard: scoreKeyboard(report, manifest, run.mode) };
  });
}

/** An advisory section of a score table, scored apart, whose failures still fail the target. True when every mode passes its gate. */
function printAdvisoryScores(check: keyof typeof ADVISORY_GATES, results: ScoredRun[]): boolean {
  let pass = true;
  for (const result of results) {
    const { mode } = result.run;
    const score = result[check];
    const fp = score.falsePositives.length;
    console.log(`${check} (advisory, scored apart): ${mode} recall ${(score.recall * 100).toFixed(0)}% (${score.found.length}/${score.applicable}), ${fp} false positive(s)`);
    const g = ADVISORY_GATES[check](score);
    if (g.pass) continue;
    pass = false;
    for (const reason of g.reasons) console.log(`  GATE FAIL (${check}, ${mode}): ${reason}`);
  }
  return pass;
}

/** Prints one score table and the gate failures of its rows; true when every row passes the gate. */
function printScores(results: ScoredRun[]): boolean {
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
  return pass;
}

/** The pending items and why they are not scored. A pending item that a run found fails that run's gate (`gate`), because its flag is stale. */
function printPending(manifest: ManifestItem[]): void {
  const pending = manifest.filter((i) => i.pending);
  if (pending.length === 0) return;
  console.log('\npending (planted bugs no check detects yet, not in recall):');
  for (const i of pending) console.log(`  ${i.id} [${i.modes.join(', ')}]: ${i.pendingReason ?? ''}`);
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    stopAll().finally(() => process.exit(130));
  });
}

const urlReportFile = 'eval-url.json';

/** Reads and validates a labels file; null (after printing why) when it cannot be used. */
function readLabels(path: string): Label[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    console.error(`eval: cannot read labels file ${path}: ${(e as Error).message}`);
    return null;
  }
  const parsed = parseLabels(raw);
  if ('error' in parsed) {
    console.error(`eval: ${path}: ${parsed.error}`);
    return null;
  }
  return parsed.labels;
}

/**
 * `eval --url <url>`: crawl any URL with no model and write `eval-url.json`. There is no planted truth, so it exits 0
 * whatever it finds, but 3 when the crawl did not complete (its figures are then not a measurement); with `--labels`
 * it also prints the false positives per 20 pages against the M7 target.
 */
async function urlEval(url: string, labelsPath: string | undefined): Promise<number> {
  const labels = labelsPath === undefined ? undefined : readLabels(labelsPath);
  if (labels === null) return 2;
  await build('CLI build', join(root, 'node_modules', '.bin', 'tsup'), [], join(root, 'packages', 'cli'));
  // an empty folder: no project config, specs or auth, so the crawl is anonymous (D152)
  const dir = await mkdtemp(join(tmpdir(), 'sj-evalurl-'));
  try {
    browserServer = await chromium.launchServer({ headless: true });
    const run = await runCli(anonymousCrawlTarget(url, dir), 'crawl', browserServer.wsEndpoint());
    if (run.modelCalls > 0) throw new Error(`the crawl made ${run.modelCalls} model call(s); a URL eval runs with no model`);
    const summary = summarizeUrlRun(url, run.urlReport, run.wallMs);
    const file = resolve(urlReportFile);
    await writeFile(file, `${JSON.stringify(summary, null, 2)}\n`);
    // the summary holds the redacted url: a token in the query must not reach the console or a CI log
    console.log(`\neval --url ${summary.url}`);
    console.log(`  pages ${summary.pages}, findings ${summary.findings.length}, template groups ${summary.templateGroups}`);
    if (summary.skippedPages > 0) console.log(`  WARNING: ${summary.skippedPages} page(s) skipped for the time budget; they are not counted in pages or the rate`);
    const measured = isMeasured(summary);
    // exit 3 tells the weekly workflow to warn; the figures are written either way, with the exit code and the incomplete-page count
    const finish = measured ? 0 : 3;
    if (!measured) console.log(`  not measured: the crawl did not complete (${unmeasuredReasons(summary).join('; ')}); the figures cover the pages and checks that ran, and there is no target verdict`);
    console.log(`  wall ${(summary.wallMs / 1000).toFixed(1)} s, ${summary.pagesPerMinute.toFixed(1)} pages per minute`);
    console.log(`  wrote ${file}`);
    if (labels === undefined) return finish;
    const score = scoreLabels(summary, labels);
    const rate = score.falsePositivesPer20Pages === null ? 'no rate (no page crawled)' : score.falsePositivesPer20Pages.toFixed(2);
    console.log(`  labels: ${score.falsePositives} false positive(s), ${score.real} real, ${score.unlabelled} unlabelled`);
    if (score.unknownLabels.length > 0) console.log(`  labels matching no finding in this run: ${score.unknownLabels.join(', ')}`);
    console.log(`  false positives per 20 pages: ${rate} (target: under ${FALSE_POSITIVE_TARGET_PER_20_PAGES}); ${score.measured ? (score.targetMet ? 'target met' : 'target NOT met') : 'not measured'}`);
    if (score.unlabelled > 0) console.log('  the rate counts labelled findings only; label the rest for the real figure');
    return finish;
  } finally {
    await stopAll();
    await rm(dir, { recursive: true, force: true });
  }
}

interface Manifests {
  buggyShop: ManifestItem[];
  heldOut: ManifestItem[];
}

function readManifests(): Manifests {
  return {
    buggyShop: JSON.parse(readFileSync(join(fixtureDir, 'manifest.json'), 'utf8')) as ManifestItem[],
    heldOut: JSON.parse(readFileSync(join(heldOutDir, 'manifest.json'), 'utf8')) as ManifestItem[],
  };
}

/** The scored run of buggy-shop and what it prints; true when its recall, its advisory sections and its plan check pass. */
async function scoreBuggyShop(manifests: Manifests, ws: string, fixtureWatcher: ReturnType<typeof watchSpawned>): Promise<boolean> {
  const buggyShop = await whileServersLive(scoreTarget({ name: 'buggy-shop', dir: fixtureDir, baseURL, env: {} }, manifests.buggyShop, ws), [fixtureWatcher]);
  console.log('\n== buggy-shop (Next.js) ==');
  const scoresPass = printScores(buggyShop);
  console.log('');
  const perfPass = printAdvisoryScores('perf', buggyShop);
  const securityPass = printAdvisoryScores('security', buggyShop);
  const layoutPass = printAdvisoryScores('layout', buggyShop);
  const contentPass = printAdvisoryScores('content', buggyShop);
  const basicsPass = printAdvisoryScores('page-basics', buggyShop);
  const keyboardPass = printAdvisoryScores('keyboard', buggyShop);
  const planned = await planCheck();
  console.log(`\nplan --no-model --all: ${planned.drafted} drafts, ${planned.ok ? 'all validate' : `INVALID: ${planned.detail}`}`);
  const pass = scoresPass && perfPass && securityPass && layoutPass && contentPass && basicsPass && keyboardPass && planned.ok;
  console.log('\nfindings per route:');
  for (const { run: r } of buggyShop) console.log(`  ${r.mode}\n${perRoute(r.findings)}`);
  console.log('\nnot scored: the shipping-total judge bug (needs a model).');
  return pass;
}

/** The scored run of held-out-vite and what it prints; true when its scores and its beacon trap pass. */
async function scoreHeldOut(heldOut: Awaited<ReturnType<typeof startHeldOut>>, manifests: Manifests, ws: string): Promise<boolean> {
  const heldOutScores = await whileServersLive(scoreTarget(heldOut.target, manifests.heldOut, ws), [heldOut.watcher]);
  console.log('\n== held-out-vite (Vite and React; its bugs differ from buggy-shop on purpose, scored separately) ==');
  const heldOutScored = printScores(heldOutScores);
  console.log('');
  const layoutPass = printAdvisoryScores('layout', heldOutScores);
  const contentPass = printAdvisoryScores('content', heldOutScores);
  const basicsPass = printAdvisoryScores('page-basics', heldOutScores);
  const keyboardPass = printAdvisoryScores('keyboard', heldOutScores);
  const beaconProblem = beaconTrapProblem(heldOut.backends.beaconCount());
  if (beaconProblem !== null) console.log(`  GATE FAIL (held-out-vite): ${beaconProblem}`);
  const pass = heldOutScored && layoutPass && contentPass && basicsPass && keyboardPass && beaconProblem === null;
  printPending(manifests.heldOut);
  console.log('\nfindings per route:');
  for (const { run: r } of heldOutScores) console.log(`  ${r.mode}\n${perRoute(r.findings)}`);
  return pass;
}

async function main(): Promise<number> {
  const args = parseEvalArgs(process.argv.slice(2));
  if ('error' in args) {
    console.error(`eval: ${args.error}`);
    return 2;
  }
  if (args.url !== undefined) return urlEval(args.url, args.labels);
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

  const fixtureServer = spawn(process.execPath, [join(root, 'scripts', 'fixture.ts'), 'start'], { cwd: root, env: { ...env, FIXTURE_PORT: String(port) }, stdio: 'ignore', detached: true });
  servers.push(fixtureServer);
  const fixtureWatcher = watchSpawned(fixtureServer, 'the buggy-shop fixture server');
  try {
    await waitFor200(`${baseURL}/`, 60_000);
    const manifests = readManifests();
    const lint = [...lintManifest(manifests.buggyShop), ...lintManifest(manifests.heldOut), ...lintHeldOutPerf(manifests.heldOut), ...lintHeldOutSecurity(manifests.heldOut)];
    if (lint.length > 0) {
      for (const error of lint) console.error(`eval: ${error}`);
      return 2;
    }
    const heldOut = await startHeldOut();
    browserServer = await chromium.launchServer({ headless: true });
    const ws = browserServer.wsEndpoint();

    // The two apps run one after the other: a pass of one never competes with a pass of the other for the CPU.
    const buggyShopPass = await scoreBuggyShop(manifests, ws, fixtureWatcher);
    const heldOutPass = await scoreHeldOut(heldOut, manifests, ws);

    console.log(`\nbuggy-shop: ${buggyShopPass ? 'pass' : 'FAIL'}; held-out-vite: ${heldOutPass ? 'pass' : 'FAIL'}`);
    console.log(`eval wall time: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return buggyShopPass && heldOutPass ? 0 : 1;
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
