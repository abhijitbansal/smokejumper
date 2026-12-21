import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHOICE_FILE, choiceText, resolveChoice } from '../src/compare/choice';
import { recordOf } from '../src/compare/record';
import { scanEarlier } from '../src/compare/scan';
import { makeTempDir } from '../../../test/helpers/tmp';
import { pageOf, reportOf, writeRun } from './analyze-fixture';
import { richReport } from './report-fixture';

const GROUP = 'pr-42';
const id = (day: number): string => `202612${String(day).padStart(2, '0')}-100000-a1b2`;

const reportFor = (runId: string, name: string | null = GROUP) => reportOf(runId, [pageOf('/a', 375)], { run: { ...richReport().run, id: runId, runName: name } });

async function project(days: number[], name: string | null = GROUP): Promise<{ runsDir: string; nowDir: string; now: ReturnType<typeof recordOf> }> {
  const runsDir = join(await makeTempDir('sj-choice-'), 'runs');
  for (const day of days) await writeRun(runsDir, name === null ? id(day) : `${name}/${id(day)}`, reportFor(id(day), name), {});
  const nowDir = join(runsDir, name === null ? id(20) : `${name}/${id(20)}`);
  await writeRun(runsDir, name === null ? id(20) : `${name}/${id(20)}`, reportFor(id(20), name), {});
  return { runsDir, nowDir, now: recordOf(reportFor(id(20), name)) };
}

const warnings = (): { list: string[]; warn: (text: string) => void } => {
  const list: string[] = [];
  return { list, warn: (text) => list.push(text) };
};

async function choose(nowDir: string, text: string | null): Promise<void> {
  if (text !== null) await writeFile(join(nowDir, CHOICE_FILE), text);
}

async function resolveWith(runsDir: string, nowDir: string, now: ReturnType<typeof recordOf>) {
  const w = warnings();
  const scan = await scanEarlier(runsDir, { id: now.runId, name: now.name, command: now.command, baseURL: now.baseURL });
  const chosen = await resolveChoice({ runsDir, runDir: nowDir, now, scan, warn: w.warn });
  return { chosen, warnings: w.list };
}

describe('compare.json: the choice kept in a run folder', () => {
  it('writes the schema version and the ref of the older run, and nothing else', () => {
    expect(JSON.parse(choiceText(`${GROUP}/${id(3)}`))).toEqual({ schemaVersion: 1, with: `${GROUP}/${id(3)}` });
  });

  it('there is none: no choice and no warning', async () => {
    const { runsDir, nowDir, now } = await project([3, 4]);
    expect(await resolveWith(runsDir, nowDir, now)).toEqual({ chosen: null, warnings: [] });
  });

  it('a run of the scan is the choice, whichever place it has in the list', async () => {
    const { runsDir, nowDir, now } = await project([3, 4, 5]);
    await choose(nowDir, choiceText(`${GROUP}/${id(3)}`));
    const { chosen, warnings: seen } = await resolveWith(runsDir, nowDir, now);
    expect(chosen?.rec.ref).toBe(`${GROUP}/${id(3)}`);
    expect(chosen?.dir).toBe(join(runsDir, GROUP, id(3)));
    expect(seen).toEqual([]);
  });

  it('a run that the scan did not list (another group, or past the bounds) is read from its place in the runs directory', async () => {
    const { runsDir, nowDir, now } = await project([4]);
    await writeRun(runsDir, id(2), reportFor(id(2), null), {});
    await choose(nowDir, choiceText(id(2)));
    const { chosen, warnings: seen } = await resolveWith(runsDir, nowDir, now);
    expect([chosen?.rec.ref, seen]).toEqual([id(2), []]);
  });

  it.each([
    ['a run that is gone', () => choiceText(`${GROUP}/${id(9)}`)],
    ['a run that is not older than this one', () => choiceText(`${GROUP}/${id(21)}`)],
    ['this run itself', () => choiceText(`${GROUP}/${id(20)}`)],
    ['text that is not JSON', () => 'not json'],
    ['JSON that is not the shape', () => JSON.stringify({ schemaVersion: 1, with: 7 })],
    ['another schema version', () => JSON.stringify({ schemaVersion: 2, with: `${GROUP}/${id(3)}` })],
    ['a path, which is never kept', () => JSON.stringify({ schemaVersion: 1, with: '../../elsewhere' })],
    ['a ref that leaves the runs directory', () => JSON.stringify({ schemaVersion: 1, with: `${GROUP}/../../${id(3)}` })],
  ])('%s: the default, and one warning that names compare.json', async (_name, text) => {
    const { runsDir, nowDir, now } = await project([3, 21]);
    await choose(nowDir, text());
    const { chosen, warnings: seen } = await resolveWith(runsDir, nowDir, now);
    expect(chosen).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(CHOICE_FILE);
  });

  it('a control character in the file is not echoed to the warning', async () => {
    const { runsDir, nowDir, now } = await project([3]);
    await choose(nowDir, JSON.stringify({ schemaVersion: 1, with: `${GROUP}/${id(9)}\u001b[31mEVIL` }));
    const { warnings: seen } = await resolveWith(runsDir, nowDir, now);
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toContain('\u001b');
  });

  it('a compare.json that is a symbolic link is not read (control: the same text as a plain file is)', async () => {
    const { runsDir, nowDir, now } = await project([3]);
    const outside = join(await makeTempDir('sj-choice-out-'), 'compare.json');
    await writeFile(outside, choiceText(`${GROUP}/${id(3)}`));
    await symlink(outside, join(nowDir, CHOICE_FILE));
    const linked = await resolveWith(runsDir, nowDir, now);
    expect(linked.chosen).toBeNull();
    expect(linked.warnings).toHaveLength(1);
    const { runsDir: runsB, nowDir: dirB, now: nowB } = await project([3]);
    await choose(dirB, choiceText(`${GROUP}/${id(3)}`));
    expect((await resolveWith(runsB, dirB, nowB)).chosen?.rec.ref).toBe(`${GROUP}/${id(3)}`);
  });

  it('a chosen run whose report.json cannot be read is the default with a warning', async () => {
    const { runsDir, nowDir, now } = await project([4]);
    await mkdir(join(runsDir, GROUP, id(2)), { recursive: true });
    await writeFile(join(runsDir, GROUP, id(2), 'report.json'), 'not json');
    await choose(nowDir, choiceText(`${GROUP}/${id(2)}`));
    const { chosen, warnings: seen } = await resolveWith(runsDir, nowDir, now);
    expect([chosen, seen.length]).toEqual([null, 1]);
  });
});
