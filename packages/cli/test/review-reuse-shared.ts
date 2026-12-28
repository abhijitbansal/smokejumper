import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { expect } from 'vitest';
import type { PageResult, Report } from '@smokejumper/core';
import { pg, project, report, review, TINY_PNG } from './review-shared';

// Two runs of one project whose pages are the same, for the tests of a stored answer.

export const FIRST = '20261206-090000-abcd';
export const SECOND = '20261207-090000-abcd';
export const THIRD = '20261208-090000-abcd';
export const STORE = '.review-answers';

export const pages = (routes: string[] = ['/pricing', '/about'], over: Partial<PageResult> = {}): PageResult[] =>
  routes.flatMap((route) => [pg(route, 375, over), pg(route, 1440, over)]);

/** A crawl, which lists nothing of an earlier review, made with no sign-in. */
export function crawl(id: string, over: Partial<Report> = {}, run: Partial<Report['run']> = {}): Report {
  const base = report(pages());
  return { ...base, ...over, run: { ...base.run, id, mode: 'crawl', signedIn: false, ...run } };
}

/** A further run of the project, with the files a run folder holds. */
export async function addRun(runsDir: string, rep: Report): Promise<string> {
  const dir = join(runsDir, rep.run.id);
  for (const folder of ['screenshots', 'snapshots']) await mkdir(join(dir, folder), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(rep));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const page of rep.pages) {
    if (page.screenshot) await writeFile(join(dir, page.screenshot), TINY_PNG);
    if (page.snapshot) await writeFile(join(dir, page.snapshot), `- heading "${page.route}"\n`);
  }
  return dir;
}

export const finding = (over: Record<string, unknown> = {}) => ({
  route: '/pricing',
  viewport: 375,
  category: 'visual',
  severity: 'medium',
  confidence: 'high',
  title: 'The notice covers the price',
  detail: 'A cookie notice hides "$10" on the phone.',
  evidence: 'pricing@375.png shows it',
  loss: 'A visitor cannot read the price.',
  ...over,
});

export const answer = (model: string | undefined, over: Record<string, unknown> = {}) => ({
  reviewer: model === undefined ? {} : { model, harness: 'test' },
  answers: [{ route: '/pricing', question: 1, found: true }],
  findings: [finding()],
  ...over,
});

export async function pack(cwd: string, dir: string, args: string[] = []) {
  const done = await review(cwd, [dir, ...args]);
  expect(done).toMatchObject({ code: 0 });
  return done;
}

/** Writes the answer of job `n` and attaches it. */
export async function attach(cwd: string, dir: string, given: unknown, args: string[] = [], n = 1) {
  const file = join(dir, 'review', `visual-answer-${n}.json`);
  await writeFile(file, JSON.stringify(given));
  return review(cwd, [dir, '--ingest', file, ...args]);
}

/** A project whose first run was packed and answered by `model`. */
export async function answered(rep: Report = crawl(FIRST), given: unknown = answer('model-a')) {
  const p = await project(rep, rep.run.id);
  await pack(p.cwd, p.dir);
  expect(await attach(p.cwd, p.dir, given)).toMatchObject({ code: 0 });
  return p;
}

export const read = (dir: string, name: string): Promise<string> => readFile(join(dir, 'review', name), 'utf8');
export const hasAnswer = async (dir: string, n = 1): Promise<boolean> => (await readdir(join(dir, 'review'))).includes(`visual-answer-${n}.json`);
export const storedFiles = (runsDir: string): Promise<string[]> => readdir(join(runsDir, STORE)).catch(() => []);
export const reviewOf = async (dir: string) => (JSON.parse(await readFile(join(dir, 'report.json'), 'utf8')) as Report).review;

/** The one entry of the store, and a way to put another in its place. */
export async function onlyEntry(runsDir: string) {
  const names = await storedFiles(runsDir);
  expect(names).toEqual([expect.stringMatching(/^[0-9a-f]{64}\.json$/)]);
  const file = join(runsDir, STORE, names[0] as string);
  const json = JSON.parse(await readFile(file, 'utf8')) as { readings: Array<Record<string, any>> } & Record<string, unknown>;
  return { file, key: basename(file, '.json'), json, put: (value: unknown) => writeFile(file, typeof value === 'string' ? value : JSON.stringify(value)) };
}
