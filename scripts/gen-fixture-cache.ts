import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isBuildCurrent, writeBuildStamp } from './fixture-build-cache.ts';

// Generates fixtures/buggy-shop/.smokejumper/cache/*.json once, with a scripted stand-in for the model,
// so `pnpm eval` replays the fixture flows with no model call. Run it again only when a flow changes.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(root, 'fixtures', 'buggy-shop');
const cliBin = join(root, 'packages', 'cli', 'dist', 'cli.js');
const port = Number(process.env.FIXTURE_PORT ?? 3100);
const baseURL = `http://localhost:${port}`;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function scriptedReply(prompt: string): unknown {
  if (prompt.includes('Purpose:')) {
    return { verdicts: [{ index: 0, verdict: 'fail', reason: 'The total equals the items alone; the shipping line is not included.', evidence: 'Total: $117.00 beside Shipping: $5.00' }] };
  }
  if (prompt.includes('Fill shipping address with fixture data')) {
    return {
      actions: [
        { kind: 'fill', target: { label: 'Full name' }, value: 'Jane Tester' },
        { kind: 'fill', target: { label: 'Street address' }, value: '1 Test Street' },
      ],
    };
  }
  throw new Error(`no scripted answer for: ${prompt.slice(0, 160)}`);
}

function run(cmd: string, args: string[], cwd: string): void {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' } });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status})`);
}

/** The CLI bundle, built every time, and the fixture build, only when it is not current. */
async function buildAll(): Promise<void> {
  run(join(root, 'node_modules', '.bin', 'tsup'), [], join(root, 'packages', 'cli'));
  const lock = join(root, 'pnpm-lock.yaml');
  if (!(await isBuildCurrent(fixtureDir, lock))) {
    run(process.execPath, [join(root, 'scripts', 'fixture.ts'), 'build'], root);
    await writeBuildStamp(fixtureDir, lock);
  }
}

/** The scripted stand-in for the model, on a loopback port of its own. */
async function startFakeModel(): Promise<{ fake: Server; modelURL: string }> {
  const fake = createServer(async (req, res) => {
    const body = JSON.parse(await readBody(req)) as { messages: Array<{ role: string; content: unknown }> };
    const user = body.messages.find((m) => m.role === 'user');
    const text = typeof user?.content === 'string' ? user.content : ((user?.content ?? []) as Array<{ text?: string }>).map((p) => p.text ?? '').join('\n');
    try {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: 'scripted', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(scriptedReply(text)) }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } }));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: (e as Error).message } }));
    }
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  return { fake, modelURL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1` };
}

function startFixtureServer(): ChildProcess {
  return spawn(process.execPath, [join(root, 'scripts', 'fixture.ts'), 'start'], {
    cwd: root,
    env: { ...process.env, FIXTURE_PORT: String(port), NEXT_TELEMETRY_DISABLED: '1' },
    stdio: 'ignore',
    detached: true,
  });
}

async function waitForFixture(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${baseURL}/`)).status === 200) break;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** The cache folder of the fixture, emptied of its `.json` files. */
async function emptyCacheDir(): Promise<string> {
  const cacheDir = join(fixtureDir, '.smokejumper', 'cache');
  await mkdir(cacheDir, { recursive: true });
  for (const f of await readdir(cacheDir)) if (f.endsWith('.json')) await rm(join(cacheDir, f));
  return cacheDir;
}

/** The run of the two flow specs against the scripted model; async spawn, because the model runs in this process and must keep answering. */
function runFlows(modelURL: string): Promise<number | null> {
  return new Promise<number | null>((resolve, reject) => {
    const child = spawn(process.execPath, [cliBin, 'run', '--spec', '{checkout,deals}'], {
      cwd: fixtureDir,
      stdio: 'inherit',
      // the ceiling: the run reads no git state of this repository, so what it prints does not depend on its tree (D346)
      // and the run log (D344) goes to a folder of its own, never to the home folder
      env: { ...process.env, GIT_CEILING_DIRECTORIES: root, PREVIEW_URL: baseURL, SMOKEJUMPER_MODEL_BASE_URL: modelURL, SMOKEJUMPER_LOG_DIR: join(tmpdir(), 'smokejumper-eval-logs') },
    });
    child.on('error', reject);
    child.on('close', resolve);
  });
}

function stopServer(server: ChildProcess): void {
  if (!server.pid) return;
  try {
    process.kill(-server.pid, 'SIGTERM');
  } catch {
    // gone
  }
}

async function main(): Promise<void> {
  await buildAll();
  const { fake, modelURL } = await startFakeModel();
  const server = startFixtureServer();
  try {
    await waitForFixture();
    const cacheDir = await emptyCacheDir();
    const status = await runFlows(modelURL);
    console.log(`smokejumper run exited ${status}; cache files: ${(await readdir(cacheDir)).join(', ')}`);
  } finally {
    stopServer(server);
    fake.close();
  }
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(`gen-fixture-cache: ${(e as Error).message}`);
    process.exit(1);
  },
);
