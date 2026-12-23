// A user or password in an address of the run is access (D455), and the tab of a Lighthouse run has no logout guard: such a run
// is not measured. The runner, the browser and Lighthouse are doubles; the run around them is the real code.
import { readdir, readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { executeRun, type Report, type RunOutcome } from '@smokejumper/core';
import { resolveConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { executeAndReport, type ExecuteArgs } from '../src/commands/shared';
import { loadLighthouse } from '../src/lighthouse';
import { withSession } from '../src/session';
import { pageOf } from './analyze-fixture';
import { fakeIo } from './fake-io';

vi.mock('playwright', async (importOriginal) => {
  const actual = await importOriginal<typeof import('playwright')>();
  return { ...actual, chromium: { ...actual.chromium, launch: async () => ({ close: async () => undefined }) } };
});
vi.mock('@smokejumper/core', async (importOriginal) => ({ ...(await importOriginal<typeof import('@smokejumper/core')>()), executeRun: vi.fn() }));
vi.mock('../src/lighthouse', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/lighthouse')>()), loadLighthouse: vi.fn() }));

let server: Server;
let host: string;
beforeAll(async () => {
  server = createServer((_req, res) => res.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const measure = vi.fn(async () => Promise.reject(new Error('not measured')));
beforeEach(() => {
  measure.mockClear();
  vi.mocked(loadLighthouse).mockResolvedValue(measure);
  vi.mocked(executeRun).mockImplementation(
    async (): Promise<RunOutcome> => ({
      pages: [pageOf('/a', 375, { url: `http://${host}/a` })],
      findings: [], flows: [], judgments: [], judgeInputs: [], warnings: [], startedAt: '2026-12-23T10:00:00.000Z', durationMs: 1, budgetExhausted: false,
    }),
  );
});

/** A run of `crawl` (the start address is typed, the base address cut to its origin) or of `run` (the base address is typed). */
async function lighthouseRun(mode: 'crawl' | 'run', typed: string) {
  const project = await makeTempDir('sj-lighthouse-password-');
  const { io } = fakeIo(project, { CI: '', SMOKEJUMPER_LOG_DIR: await makeTempDir('sj-lighthouse-password-log-'), NO_COLOR: '1' });
  const baseURL = mode === 'crawl' ? `http://${host}` : typed;
  const config = resolveConfig({ baseURL, runIdHost: false }, project, null);
  const args: ExecuteArgs = {
    io, opts: { lighthouse: true }, config, mode, baseURL, reachableURL: typed, specs: [], targets: [],
    ...(mode === 'crawl' ? { crawl: { startURL: typed, maxPages: 5, excludes: [], viewports: [375] } } : {}),
  };
  await withSession(io, {}, mode, (session) => executeAndReport({ ...args, io: session.io, session }), { ticker: { start: () => () => undefined } });
  const runs = join(project, '.smokejumper', 'runs');
  const [run] = (await readdir(runs)).filter((name) => /^\d{8}-/.test(name));
  return (JSON.parse(await readFile(join(runs, run!, 'report.json'), 'utf8')) as Report).warnings;
}

const SKIPPED = 'lighthouse: skipped: the address holds a user or password, and a Lighthouse run cannot keep it from a logout or delete path';

describe('Lighthouse of a run whose address holds a user or password', () => {
  it.each(['crawl', 'run'] as const)('measures no page of %s, and says why', async (mode) => {
    const warnings = await lighthouseRun(mode, `http://ann:pw@${host}/`);

    expect(measure).not.toHaveBeenCalled();
    expect(warnings).toContain(SKIPPED);
  });

  it('measures the pages of an address without one (control)', async () => {
    const warnings = await lighthouseRun('crawl', `http://${host}/`);

    expect(measure).toHaveBeenCalledTimes(1);
    expect(warnings).not.toContain(SKIPPED);
  });
});
