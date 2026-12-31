/**
 * npm for a job that runs the Action before its version is on npm: it gives out one packed build as `smokejumper` and sends every
 * other name on to npm. The Action then installs its own CLI exactly as it does for a user, from this commit.
 *
 * `node scripts/local-registry.ts --package <file.tgz>` starts it in a process of its own, which lives as long as the job, and points
 * npm to it in the later steps (GITHUB_ENV). It listens on the loopback only.
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const NAME = 'smokejumper';
const NPM = 'https://registry.npmjs.org';
const START_MS = 20_000;

interface Input {
  file: string;
  upstream: string;
  /** 0: any free one */
  port: number;
}

interface Started {
  url: string;
  version: string;
}

function manifestOf(file: string): { name: string; version: string } {
  const manifest = JSON.parse(execFileSync('tar', ['-xzOf', file, 'package/package.json'], { encoding: 'utf8' })) as { name: string; version: string };
  if (manifest.name !== NAME) throw new Error(`${file} is the package ${manifest.name}, not ${NAME}`);
  return manifest;
}

const urlOf = (server: Server): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

export async function startRegistry({ file, upstream, port }: Input): Promise<Server> {
  const manifest = manifestOf(file);
  const packed = readFileSync(file);
  const integrity = `sha512-${createHash('sha512').update(packed).digest('base64')}`;
  const tarball = `/${NAME}/-/${NAME}-${manifest.version}.tgz`;
  const server = createServer((request, response) => {
    if (request.url === tarball) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' }).end(packed);
    } else if (request.url === `/${NAME}`) {
      const version = { ...manifest, dist: { tarball: urlOf(server) + tarball, integrity } };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ name: NAME, 'dist-tags': { latest: manifest.version }, versions: { [manifest.version]: version } }));
    } else if (!request.url?.startsWith('/')) {
      // joined to the address of npm, it would name another host
      response.writeHead(400).end();
    } else {
      response.writeHead(307, { location: upstream + request.url }).end();
    }
  });
  await new Promise<void>((done, failed) => server.once('error', failed).listen(port, '127.0.0.1', done));
  return server;
}

const tell = (message: Started | { error: string }): void => void process.send?.(message, () => process.disconnect?.());

/** The process that stays: it serves, and tells the one that started it where. */
async function serve(file: string): Promise<void> {
  const server = await startRegistry({ file, upstream: NPM, port: 0 });
  const started: Started = { url: urlOf(server), version: manifestOf(file).version };
  tell(started);
}

/** The step of the job: it ends when the other process answers. That one shares no stream with it, or the step would wait for its end. */
async function start(file: string): Promise<void> {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve', '--package', file], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const limit = setTimeout(() => child.kill(), START_MS);
  const { url, version } = await new Promise<Started>((done, failed) => {
    child.once('message', (message: Started | { error: string }) => ('error' in message ? failed(new Error(message.error)) : done(message)));
    child.once('error', failed);
    child.once('exit', (code) => failed(new Error(`the registry ended with exit code ${code} before it answered`)));
  }).finally(() => clearTimeout(limit));
  child.unref();
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `npm_config_registry=${url}\n`);
  process.stdout.write(`${NAME} ${version} is served at ${url} (process ${child.pid})\n`);
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { package: { type: 'string' }, serve: { type: 'boolean' } } });
  if (values.package === undefined) throw new Error('--package <file.tgz> is missing');
  const file = resolve(values.package);
  if (!values.serve) return start(file);
  await serve(file).catch((e: Error) => {
    tell({ error: e.message });
    process.exitCode = 1;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: Error) => {
    process.stderr.write(`error: ${e.message}\n`);
    process.exit(1);
  });
}
