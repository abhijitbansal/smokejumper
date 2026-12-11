import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDir = join(root, 'fixtures', 'buggy-shop');
const port = process.env.FIXTURE_PORT ?? '3100';
const command = process.argv[2];

if (command !== 'build' && command !== 'start') {
  console.error('usage: node scripts/fixture.ts <build|start>');
  process.exit(2);
}

const nextBin = createRequire(join(fixtureDir, 'package.json')).resolve('next/dist/bin/next');
const args = command === 'build' ? [nextBin, 'build'] : [nextBin, 'start', '-p', port];
const child = spawn(process.execPath, args, {
  cwd: fixtureDir,
  stdio: 'inherit',
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
});
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
