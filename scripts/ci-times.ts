import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

/**
 * How long CI takes, from the logs of finished runs: `node scripts/ci-times.ts <run id>...` prints each run and its jobs, and
 * the slowest test files. With `--write` it also writes the table that balances the browser shards (`test/browser-times.json`).
 * It reads GitHub through `gh` and changes nothing there.
 */

export interface FileTime {
  project: 'unit' | 'browser';
  file: string;
  ms: number;
}

const FILE_LINE = /\s[✓❯×]\s+(unit|browser)\s+(\S+\.test\.ts) \(\d+ tests?[^)]*\)\s+(\d+)ms/;

/** The line vitest prints for a test file it has finished; a file that was skipped whole has no time and is left out. */
export function fileTimes(log: string): FileTime[] {
  return stripVTControlCharacters(log).split('\n').flatMap((line) => {
    const m = FILE_LINE.exec(line);
    return m === null ? [] : [{ project: m[1] as FileTime['project'], file: m[2] as string, ms: Number(m[3]) }];
  });
}

/** Each browser test file with the median of its times, in whole seconds from 1 up. */
export function medianSeconds(times: readonly FileTime[]): Record<string, number> {
  const byFile = new Map<string, number[]>();
  for (const { project, file, ms } of times) if (project === 'browser') byFile.set(file, [...(byFile.get(file) ?? []), ms]);
  return Object.fromEntries(
    [...byFile].sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, all]) => {
      const middle = all.sort((a, b) => a - b)[Math.floor(all.length / 2)] as number;
      return [file, Math.max(1, Math.round(middle / 1000))];
    }),
  );
}

export const minutesOf = (from: string, to: string): number => Math.round((Date.parse(to) - Date.parse(from)) / 6000) / 10;

interface JobInfo {
  id: number;
  name: string;
  conclusion: string | null;
  started_at: string;
  completed_at: string;
}

const gh = (path: string): string => execFileSync('gh', ['api', '--allow-escape-sequences', path], { encoding: 'utf8', maxBuffer: 1 << 28 });

function readRun(repo: string, id: string): FileTime[] {
  const run = JSON.parse(gh(`repos/${repo}/actions/runs/${id}`)) as { run_started_at: string; updated_at: string; conclusion: string | null };
  const { jobs } = JSON.parse(gh(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`)) as { jobs: JobInfo[] };
  const ran = jobs.filter((job) => job.conclusion !== 'skipped' && job.conclusion !== null);
  process.stdout.write(`run ${id}: ${run.conclusion}, ${minutesOf(run.run_started_at, run.updated_at)} min\n`);
  for (const job of ran) process.stdout.write(`  ${String(minutesOf(job.started_at, job.completed_at)).padStart(5)} min  ${job.conclusion}  ${job.name}\n`);
  return ran.flatMap((job) => fileTimes(gh(`repos/${repo}/actions/jobs/${job.id}/logs`)));
}

function main(): void {
  const args = process.argv.slice(2);
  const ids = args.filter((arg) => /^\d+$/.test(arg));
  const write = args.includes('--write');
  if (ids.length === 0 || ids.length + (write ? 1 : 0) !== args.length) {
    process.stderr.write('usage: node scripts/ci-times.ts <run id>... [--write]\n');
    process.exitCode = 2;
    return;
  }
  const repo = (JSON.parse(execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner'], { encoding: 'utf8' })) as { nameWithOwner: string }).nameWithOwner;
  const seconds = medianSeconds(ids.flatMap((id) => readRun(repo, id)));
  const total = Object.values(seconds).reduce((sum, value) => sum + value, 0);
  process.stdout.write(`${Object.keys(seconds).length} browser test files, ${(total / 60).toFixed(1)} min added up; the slowest:\n`);
  for (const [file, value] of Object.entries(seconds).sort(([, a], [, b]) => b - a).slice(0, 20)) process.stdout.write(`  ${String(value).padStart(4)} s  ${file}\n`);
  if (!write) return;
  // a run that left packages out measured only some files: the others keep the time they had
  const table = join(dirname(fileURLToPath(import.meta.url)), '..', 'test', 'browser-times.json');
  const merged = { ...(JSON.parse(readFileSync(table, 'utf8')) as Record<string, number>), ...seconds };
  writeFileSync(table, `${JSON.stringify(Object.fromEntries(Object.entries(merged).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
