import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RUN_ID_PATTERN } from '@smokejumper/core';
import { runCli, tempProject } from './helpers';

async function projectWithRuns(ids: string[], latest?: string): Promise<string> {
  const cwd = await tempProject();
  const base = join(cwd, '.smokejumper', 'runs');
  for (const id of ids) {
    await mkdir(join(base, id), { recursive: true });
    await writeFile(join(base, id, 'report.html'), `<html>${id}</html>`);
  }
  if (latest) await writeFile(join(base, 'latest.txt'), `${latest}\n`);
  return cwd;
}

describe('report command', () => {
  const ids = ['20261201-100000-aaaa', '20261202-100000-bbbb', '20261203-100000-cccc'];

  it('--print prints the path of the latest report.html', async () => {
    const cwd = await projectWithRuns(ids, ids[2]);
    const r = await runCli(['report', '--print'], { cwd });
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe(join(cwd, '.smokejumper', 'runs', ids[2]!, 'report.html'));
  });

  it('prints a given run id, and "latest" is the default', async () => {
    const cwd = await projectWithRuns(ids, ids[2]);
    const one = await runCli(['report', ids[0]!, '--print'], { cwd });
    expect(one.stdout.trim()).toBe(join(cwd, '.smokejumper', 'runs', ids[0]!, 'report.html'));
    const latest = await runCli(['report', 'latest', '--print'], { cwd });
    expect(latest.stdout.trim()).toBe(join(cwd, '.smokejumper', 'runs', ids[2]!, 'report.html'));
  });

  it('prints instead of opening when stdout is not a terminal or CI is set', async () => {
    const cwd = await projectWithRuns(ids, ids[2]);
    const piped = await runCli(['report'], { cwd });
    expect(piped.code).toBe(0);
    expect(piped.stdout.trim()).toMatch(/report\.html$/);
    const ci = await runCli(['report'], { cwd, env: { CI: 'true' } });
    expect(ci.stdout.trim()).toMatch(/report\.html$/);
  });

  it('an unknown run id exits 2 and lists the 5 most recent ids, newest first', async () => {
    // the newest one carries a computer name, as a run of 0.3 does by default
    const many = Array.from({ length: 7 }, (_, i) => (i === 6 ? `2026120${i + 1}-100000-dev-mbp-000${i}` : `2026120${i + 1}-100000-000${i}`));
    const cwd = await projectWithRuns(many, many[6]);
    const r = await runCli(['report', 'nope', '--print'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('unknown run "nope"');
    // the id pattern of the code, without its anchors: an id of either shape
    const listed = r.stderr.match(new RegExp(RUN_ID_PATTERN.source.slice(1, -1), 'g'));
    expect(listed).toEqual([many[6], many[5], many[4], many[3], many[2]]);
  });

  it('a run directory without report.html is unknown, and a typed path without one says so', async () => {
    const cwd = await projectWithRuns(ids, ids[2]);
    await mkdir(join(cwd, '.smokejumper', 'runs', 'empty'), { recursive: true });
    expect((await runCli(['report', 'empty', '--print'], { cwd })).code).toBe(2);
    const traversal = await runCli(['report', '../..', '--print'], { cwd });
    expect(traversal.code).toBe(2);
    expect(traversal.stderr).toContain('no report.html in ');
  });

  it('exits 2 when there are no runs yet', async () => {
    const r = await runCli(['report', '--print'], { cwd: await tempProject() });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('no runs');
  });

  it('latest.txt pointing at a missing run exits 2 listing real ids', async () => {
    const cwd = await projectWithRuns(ids, '20990101-000000-dead');
    const r = await runCli(['report', '--print'], { cwd });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(ids[2]!);
  });
});
