// What `buildRunReport` hands back. Nothing is run: `--changed` affected no spec, so no browser starts. The page it writes must be
// the page of the extras it returns, so that a later step (a comparison, a hint) works from the same facts the page shows.
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { renderHtml, withSendNote } from '@smokejumper/report';
import { resolveConfig } from '@smokejumper/spec';
import { makeTempDir } from '../../../test/helpers/tmp';
import { buildRunReport } from '../src/commands/shared';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';

async function emptyRun(runName?: string) {
  const dir = await makeTempDir('sj-run-result-');
  const home = await makeTempDir('sj-run-result-home-');
  const f = fakeIo(dir, { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home });
  const config = resolveConfig({ baseURL: 'http://localhost:3000' }, dir, null);
  const impact = { ...richReport().impact!, affected: [], reason: {}, newRoutes: [], warnings: [] };
  const result = await buildRunReport(
    {
      io: f.io, opts: {}, config, mode: 'run', baseURL: config.baseURL, reachableURL: config.baseURL, specs: [], targets: [],
      changed: { base: 'main', impact }, ...(runName === undefined ? {} : { runName }),
    },
    { useBaseline: false },
  );
  return result;
}

describe('buildRunReport result', () => {
  it('returns the extras the report page was drawn with', async () => {
    const { report, runDir, shareablePath, extras } = await emptyRun();

    const onDisk = await readFile(join(runDir, 'report.html'), 'utf8');

    expect(extras).toBeDefined();
    const copyBytes = (await readFile(shareablePath)).length;
    // an empty run has no picture or log to put in the copy, so its note says so (U4)
    expect(onDisk).toBe(withSendNote(renderHtml(report, extras), basename(shareablePath), copyBytes, false));
  });

  it('returns the run folder, the shareable copy beside the page and the reference of the run', async () => {
    const { report, runDir, shareablePath, runRef } = await emptyRun();

    expect(shareablePath.startsWith(`${runDir}/`)).toBe(true);
    expect(basename(shareablePath)).toContain(report.run.id);
    expect(runRef).toBe(report.run.id);
    expect(basename(runDir)).toBe(report.run.id);
  });

  it('names the group in the reference of a run filed under --run-id', async () => {
    const { report, runRef } = await emptyRun('nightly');

    expect(runRef).toBe(`nightly/${report.run.id}`);
  });
});
