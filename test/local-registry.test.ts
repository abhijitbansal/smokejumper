// The stand-in for npm of the jobs that run the Action before its version is on npm (plan 0.9, task 11): it gives out the packed
// build under the name smokejumper and sends every other name on.
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { startRegistry } from '../scripts/local-registry.ts';
import { makeTempDir } from './helpers/tmp';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const portOf = (server: Server): number => (server.address() as AddressInfo).port;

/** npm, as far as the registry reaches it: it answers each path with that path. */
async function fakeNpm(): Promise<string> {
  const server = createServer((request, response) => response.end(`npm has ${request.url}`));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  return `http://127.0.0.1:${portOf(server)}`;
}

/** A package with no dependencies, packed as npm packs: every file under `package/`. */
async function packed(name = 'smokejumper'): Promise<string> {
  const dir = await makeTempDir('sj-registry-');
  mkdirSync(join(dir, 'package'));
  writeFileSync(join(dir, 'package/package.json'), JSON.stringify({ name, version: '7.8.9', bin: { smokejumper: 'cli.js' } }));
  writeFileSync(join(dir, 'package/cli.js'), "#!/usr/bin/env node\nconsole.log('the packed build');\n");
  execFileSync('tar', ['-czf', 'build.tgz', 'package'], { cwd: dir });
  return join(dir, 'build.tgz');
}

async function registry(file: string): Promise<string> {
  const server = await startRegistry({ file, upstream: await fakeNpm(), port: 0 });
  servers.push(server);
  return `http://127.0.0.1:${portOf(server)}`;
}

describe('the local registry', () => {
  it('listens on the loopback only', async () => {
    const server = await startRegistry({ file: await packed(), upstream: 'http://127.0.0.1:9', port: 0 });
    servers.push(server);
    expect((server.address() as AddressInfo).address).toBe('127.0.0.1');
  });

  it('names the version of the packed file, its address and its integrity', async () => {
    const file = await packed();
    const url = await registry(file);

    const answer = await (await fetch(`${url}/smokejumper`)).json();

    expect(answer).toMatchObject({ name: 'smokejumper', 'dist-tags': { latest: '7.8.9' } });
    expect(Object.keys(answer.versions)).toEqual(['7.8.9']);
    expect(answer.versions['7.8.9']).toMatchObject({
      bin: { smokejumper: 'cli.js' },
      dist: { tarball: `${url}/smokejumper/-/smokejumper-7.8.9.tgz`, integrity: `sha512-${createHash('sha512').update(readFileSync(file)).digest('base64')}` },
    });
  });

  it('sends every other name on, with its query', async () => {
    const url = await registry(await packed());
    for (const path of ['/commander', '/@scope%2fname?write=true', '/smokejumper-other']) {
      expect(await (await fetch(url + path)).text(), path).toBe(`npm has ${path}`);
    }
  });

  it('gives npm the packed build, which it installs and runs', async () => {
    const url = await registry(await packed());
    const dir = await makeTempDir('sj-registry-use-');

    // the cache of this test alone, or an earlier 7.8.9 would answer
    await promisify(execFile)('npm', ['install', '--prefix', dir, '--ignore-scripts', '--no-audit', '--no-fund', 'smokejumper@7.8.9'], {
      cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir, npm_config_registry: url, npm_config_cache: join(dir, 'cache'), npm_config_update_notifier: 'false' },
    });

    expect(execFileSync(join(dir, 'node_modules/.bin/smokejumper'), { encoding: 'utf8' })).toBe('the packed build\n');
  });

  it('refuses the package of another name', async () => {
    await expect(startRegistry({ file: await packed('other'), upstream: 'http://127.0.0.1:9', port: 0 })).rejects.toThrow('is the package other, not smokejumper');
  });
});

describe('the command that starts it for the later steps of a job', () => {
  const start = (args: string[], env: Record<string, string>) =>
    promisify(execFile)(process.execPath, ['scripts/local-registry.ts', ...args], { env: { PATH: process.env.PATH ?? '', ...env } });

  it('ends when the registry answers, which stays, and points npm to it in the later steps', async () => {
    const dir = await makeTempDir('sj-registry-env-');
    const file = join(dir, 'env');
    writeFileSync(file, 'EARLIER=1\n');

    const { stdout } = await start(['--package', await packed()], { GITHUB_ENV: file });

    const { pid, url } = /^smokejumper 7\.8\.9 is served at (?<url>http:\/\/127\.0\.0\.1:\d+) \(process (?<pid>\d+)\)\n$/.exec(stdout)?.groups ?? {};
    try {
      expect(readFileSync(file, 'utf8')).toBe(`EARLIER=1\nnpm_config_registry=${url}\n`);
      expect((await fetch(`${url}/smokejumper`)).status).toBe(200);
    } finally {
      process.kill(Number(pid));
    }
  });

  it.each([
    [[], '--package <file.tgz> is missing'],
    [['--package', '/no/such.tgz'], '/no/such.tgz'],
  ])('fails with %j', async (args, message) => {
    await expect(start(args, {})).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining(message) });
  });
});
