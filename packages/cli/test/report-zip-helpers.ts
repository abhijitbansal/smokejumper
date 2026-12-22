// Helpers of the tests of `report --zip`: a run folder with files in it, the command, and the zip read back.
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { renderJson } from '@smokejumper/report';
import { report } from '../../report/test/helpers';
import { runCli } from '../src/program';
import { fakeIo } from './fake-io';
import { tempProject } from './helpers';
import { readZip } from './zip-reader';

export const RUN_ID = '20261219-221500-pat-tester-a1b2';
export const ZIP = `smokejumper-${RUN_ID}.zip`;
export const COPY = `smokejumper-${RUN_ID}.html`;
export const TREE = `.smokejumper/runs/${RUN_ID}`;

/** The `report.json` of the run folders of these tests: valid, with the run id of `RUN_ID`, of a run that was not signed in. */
export const REPORT_JSON = renderJson(report([], { run: { ...report([]).run, id: RUN_ID, signedIn: false } }));

export async function put(root: string, rel: string, content: Buffer | string): Promise<void> {
  await mkdir(dirname(join(root, rel)), { recursive: true });
  await writeFile(join(root, rel), content);
}

/** A project with one run in it: the files given, and a valid `report.json` and a `report.html` unless the files bring their own. */
export async function project(files: Readonly<Record<string, Buffer | string>>) {
  const cwd = await tempProject();
  const dir = join(cwd, TREE);
  for (const [rel, content] of Object.entries({ 'report.html': 'a page', 'report.json': REPORT_JSON, ...files })) await put(dir, rel, content);
  await writeFile(join(cwd, '.smokejumper/runs/latest.txt'), `${RUN_ID}\n`);
  return { cwd, dir, zip: join(cwd, ZIP) };
}

export async function cli(cwd: string, args: string[]) {
  const f = fakeIo(cwd);
  const code = await runCli(['report', ...args], f.io);
  return { code, stdout: f.stdout(), stderr: f.stderr() };
}

export const filesIn = async (zip: string) => readZip(await readFile(zip));
export const namesIn = async (zip: string): Promise<string[]> => (await filesIn(zip)).map((file) => file.name);
export const inRun = (rel: string): string => `smokejumper-${RUN_ID}/${rel}`;
