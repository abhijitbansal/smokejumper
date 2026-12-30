import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '@smokejumper/core';
import { makeTempDir } from '../../../test/helpers/tmp';
import { RUN_ID, TINY_PNG, pg, project, report, review } from './review-shared';
import { packFiles } from './pack-files';

const SHOT = 'screenshots/a@1440-flows.png';

/** A run of `/a` with one journey that passed, as `report.json` of a run holds it. */
const rep = (): Report => ({
  ...report([pg('/a', 1440), pg('/a', 1440, { kind: 'flows', specId: 'a', screenshot: SHOT, snapshot: undefined })]),
  flows: [{ specId: 'a', route: '/a', flowId: 'order', viewport: 1440, status: 'passed', attempts: 1, steps: [], modelCalls: 0, durationMs: 1 }],
  judgments: [],
  judgeInputs: [],
  warnings: [],
});

const packJson = async (dir: string) => JSON.parse(await readFile(join(dir, 'review', 'pack.json'), 'utf8')) as { routes: Array<{ route: string; journeys?: unknown }> };

describe('review and the picture of a journey', () => {
  it('ingests an answer against a pack whose route has a journey, and keeps the coverage', async () => {
    const { cwd, dir } = await project(rep());
    expect((await review(cwd, [dir])).code).toBe(0);
    expect((await packJson(dir)).routes.map((r) => [r.route, r.journeys])).toEqual([['/a', [{ viewport: 1440, screenshot: SHOT }]]]);
    const answer = join(dir, 'review', 'answer.json');
    await mkdir(join(dir, 'review'), { recursive: true });
    await writeFile(answer, JSON.stringify({ reviewer: {}, findings: [], reviewed: [{ route: '/a', viewports: [1440] }] }));
    const r = await review(cwd, [dir, '--ingest', answer]);
    expect([r.code, r.stderr]).toEqual([0, '']);
    const attached = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as { run: { id: string }; review: { coverage: { reviewed: unknown } } };
    expect([attached.run.id, attached.review.coverage.reviewed]).toEqual([RUN_ID, [{ route: '/a', viewports: [1440] }]]);
  });

  it('never names a picture that is a link out of the run', async () => {
    const { cwd, dir } = await project(rep());
    const outside = join(await makeTempDir('sj-outside-'), 'secret.png');
    await writeFile(outside, TINY_PNG);
    await rm(join(dir, SHOT));
    await symlink(outside, join(dir, SHOT));
    const r = await review(cwd, [dir]);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(`warning: /a at 1440: ${SHOT}: resolves outside the run folder and is left out of the pack\n`);
    expect((await packJson(dir)).routes.map((route) => [route.route, route.journeys])).toEqual([['/a', undefined]]);
    expect(await packFiles(dir)).not.toContain('-flows.png');
  });
});
