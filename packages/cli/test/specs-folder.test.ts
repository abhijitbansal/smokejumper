// The specs folder that `summary.md` names: it is the body of a pull request comment, so it holds what that comment may hold
// (D428). `executeAndReport` is run with the runner and the draft browser doubled: what is under test is what the CLI passes on
// to the files.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RunOutcome } from '@smokejumper/core';
import { loadConfigFile } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { executeAndReport } from '../src/commands/shared';
import { withSession } from '../src/session';
import { fakeIo } from './fake-io';

vi.mock('@smokejumper/core', async (importOriginal) => {
  const outcome: RunOutcome = { pages: [], findings: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-19T10:15:00.000Z', durationMs: 1, budgetExhausted: false };
  // a copy: the run adds to the warnings of the outcome it is given
  return { ...(await importOriginal<typeof import('@smokejumper/core')>()), executeRun: vi.fn(async () => ({ ...outcome, warnings: [] })) };
});

vi.mock('../src/commands/drafts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/commands/drafts')>()),
  draftInOwnBrowser: vi.fn(async () => ({ drafts: [{ route: '/promo', file: 'drafts/promo.md', drafted: 'model' }], texts: { 'drafts/promo.md': 'route: /promo\n' }, warnings: [] })),
}));

let server: Server;
let baseURL: string;
beforeAll(async () => {
  server = createServer((_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

/** The line of `summary.md` that names the specs folder, after `run --changed` found a new route, with `lines` in the config. */
async function adoptLine(lines: string, env: Record<string, string>): Promise<string | undefined> {
  const project = await makeTempDir('sj-specs-folder-');
  const file = join(project, 'smokejumper.config.yaml');
  await writeFile(file, `baseURL: ${baseURL}\n${lines}`);
  const fake = fakeIo(project, { CI: '', SMOKEJUMPER_LOG_DIR: join(await makeTempDir('sj-specs-folder-log-'), 'logs'), NO_COLOR: '1', ...env });
  const config = await loadConfigFile(file, env);
  const impact = { affected: [], reason: {}, escalated: false, escalations: [], changedFiles: [], ignoredFiles: [], newRoutes: ['/promo'], warnings: [] };
  await withSession(fake.io, {}, 'run', (session) =>
    executeAndReport({ io: session.io, opts: {}, config, mode: 'run', baseURL, reachableURL: baseURL, specs: [], targets: [], changed: { base: 'main', impact }, session }),
  { ticker: { start: () => () => undefined } });
  const runs = join(project, '.smokejumper', 'runs');
  const [id] = (await readdir(runs)).filter((name) => /^\d{8}-/.test(name));
  return (await readFile(join(runs, id as string, 'summary.md'), 'utf8')).split('\n').find((line) => line.startsWith('Adopt it:'));
}

const ADOPT = (folder: string): string => `Adopt it: copy it into ${folder} or run \`smokejumper plan /promo\`.`;

describe('the specs folder in summary.md', () => {
  it('is not named when it came from the environment', async () => {
    expect(await adoptLine('specsDir: ${SJ_DIR}\n', { SJ_DIR: 'qa/from-the-environment' })).toBe(ADOPT('your specs folder'));
  });

  it('masks a known secret of the config that a written folder holds', async () => {
    const lines = 'specsDir: qa/plain-deploy-key-0099\nhttp:\n  headers:\n    x-api-key: ${SJ_KEY}\n';

    expect(await adoptLine(lines, { SJ_KEY: 'plain-deploy-key-0099' })).toBe(ADOPT('qa/REDACTED/'));
  });

  it('control: is named as the config writes it', async () => {
    expect(await adoptLine('specsDir: qa/specs\n', {})).toBe(ADOPT('qa/specs/'));
  });
});
