import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { reviewAnswerJsonSchema, routeSlug, type Finding, type PageResult, type Report } from '@smokejumper/core';
import { pageJobs, renderPageJob } from '../src/commands/review-economy';
import { renderJudgeOnlyMarkdown, type ReviewPack } from '../src/commands/review-pack';
import { renderReadersMarkdown } from '../src/commands/review-readers';
import { runCli } from '../src/program';
import { makeTempDir } from '../../../test/helpers/tmp';
import { withoutAttachedLine } from './attached-line';
import { fakeIo } from './fake-io';
import { richReport } from './report-fixture';

export const RUN_ID = '20261206-090000-abcd';

/** A 1x1 transparent PNG: the pack only names screenshot files, but a run directory holds real ones. */
export const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export function pg(route: string, viewport: number, over: Partial<PageResult> = {}): PageResult {
  // the name a run gives the file (`pageKey`): a pack names no other
  const slug = routeSlug(route);
  return {
    route,
    url: `http://localhost:3100${route}`,
    viewport,
    kind: 'page',
    status: 200,
    durationMs: 100,
    metrics: {},
    screenshot: `screenshots/${slug}@${viewport}.png`,
    snapshot: `snapshots/${slug}@${viewport}.yml`,
    ...over,
  };
}

export const gatingFinding = (): Finding => ({ ...(richReport().findings[1] as Finding), route: '/pricing', url: 'http://localhost:3100/pricing', message: 'Text is clipped horizontally' });

export function report(pages: PageResult[], findings: Finding[] = []): Report {
  return { ...richReport(), run: { ...richReport().run, id: RUN_ID }, pages, findings };
}

export const TWO_ROUTES = (): Report => report([pg('/pricing', 375), pg('/pricing', 1440), pg('/about', 375), pg('/about', 1440)], [gatingFinding()]);

/** A project folder with one run directory in `.smokejumper/runs`, built from a report and tiny PNG files; no browser. */
export async function project(rep: Report = TWO_ROUTES(), dirName = RUN_ID) {
  const cwd = await makeTempDir('sj-review-');
  const runsDir = join(cwd, '.smokejumper', 'runs');
  const dir = join(runsDir, dirName);
  await mkdir(join(dir, 'screenshots'), { recursive: true });
  await mkdir(join(dir, 'snapshots'), { recursive: true });
  await writeFile(join(dir, 'report.json'), JSON.stringify(rep));
  await writeFile(join(dir, 'report.html'), '<html></html>');
  for (const p of rep.pages) {
    if (p.screenshot) await writeFile(join(dir, p.screenshot), TINY_PNG);
    if (p.snapshot) await writeFile(join(dir, p.snapshot), `- heading "${p.route}"\n`);
  }
  await writeFile(join(runsDir, 'latest.txt'), `${dirName}\n`);
  return { cwd, dir, runsDir };
}

export async function review(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['review', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: withoutAttachedLine(f.stderr()) };
}

/** The answer schema as a pack with no instruction of the user writes it (D595): without the two keys that ask about one. */
export function schemaWithoutInstructions(): object {
  const schema = reviewAnswerJsonSchema() as { properties: { instructions?: unknown; findings: { items: { properties: { instruction?: unknown } } } } };
  delete schema.properties.instructions;
  delete schema.properties.findings.items.properties.instruction;
  return schema;
}

/** All that the agents of a thorough pack are given to read, in one text: `pack.md` of the one that joins, then the page job, with every route in one. */
export function packText(pack: ReviewPack, note?: string, { asksVersion = false }: { asksVersion?: boolean } = {}): string {
  if (pack.judgeOnly) return renderJudgeOnlyMarkdown(pack, note);
  const [job] = pageJobs(pack, [pack.routes]);
  return `${renderReadersMarkdown(pack, [], note)}\n${job === undefined ? '' : renderPageJob(job, { asksVersion, cut: new Set(), pictures: [] })}`;
}
