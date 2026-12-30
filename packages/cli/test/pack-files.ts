import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** All that the agents of the pack in `dir` read of its pages, in one text: `pack.md` of the one that joins, then the page jobs. The picture jobs are not in it. */
export async function packFiles(dir: string): Promise<string> {
  const jobs = (await readdir(join(dir, 'review'))).filter((name) => /^pages-\d+\.md$/.test(name)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return (await Promise.all(['pack.md', ...jobs].map((name) => readFile(join(dir, 'review', name), 'utf8')))).join('\n');
}
