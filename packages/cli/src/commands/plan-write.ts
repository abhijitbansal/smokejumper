import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { DraftSpecResult } from '@smokejumper/ai';
import { redactText } from '@smokejumper/core';
import { serializeSpec, specFileName } from '@smokejumper/spec';
import { draftSpecUrl } from './drafts';

export interface WriteDraftsArgs {
  specsDir: string;
  root: string;
  baseURL: string;
  drafts: Array<{ route: string; draft: DraftSpecResult }>;
}

/**
 * The text of the spec file of one draft: a route that carries the base path runs where it was drafted only with the url
 * that is left of it (D228 (4), D230).
 */
export function draftText(baseURL: string, route: string, draft: DraftSpecResult): string {
  const url = draftSpecUrl(baseURL, route);
  return serializeSpec(url === undefined ? draft.frontmatter : { ...draft.frontmatter, url }, draft.body);
}

/**
 * Writes each draft to a new file in `specsDir`, in order, and returns the files written (named from `root`).
 * It never overwrites: a name that exists (a file already there, or one made by a parallel run) is skipped for the next free one (D38).
 */
export async function writeDrafts(args: WriteDraftsArgs): Promise<Array<{ file: string; route: string }>> {
  const { specsDir, root, baseURL, drafts } = args;
  await mkdir(specsDir, { recursive: true });
  const taken = new Set((await readdir(specsDir)).filter((n) => n.endsWith('.md')));
  const written: Array<{ file: string; route: string }> = [];
  for (const { route, draft } of drafts) {
    for (;;) {
      // named from the redacted route: the file name is printed, and a `;jsessionid=` in a route is a credential
      const name = specFileName(redactText(route), taken);
      taken.add(name);
      try {
        await writeFile(join(specsDir, name), draftText(baseURL, route, draft), { flag: 'wx' });
        written.push({ file: relative(root, join(specsDir, name)), route });
        break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
  }
  return written;
}
