import { lstat, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { FULL_PAGE_MAX_HEIGHT, pngHeight, showHiddenCharacters, type Report } from '@smokejumper/core';
import { plainLine } from '../text';

export const UNSAFE_PATH = 'unsafe path in report.json';
export const OUTSIDE_PATH = 'screenshot path outside the run directory';
export const UNUSABLE_NAME = 'file name in report.json not usable';

// C0 controls (newline and ESC included) and DEL: a path that holds one could start a line of its own in pack.md
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

export type PathProblem = typeof UNSAFE_PATH | typeof OUTSIDE_PATH | typeof UNUSABLE_NAME;
export type PathCheck = { path: string } | { problem: PathProblem } | undefined;

/** The kinds of file of a run that a pack names to an agent. */
export type RunFileKind = 'screenshot' | 'snapshot' | 'requestLog';

/**
 * The only names the tool writes for them: the folder of the kind, then the slug of the route with its URL hashes
 * (`routeSlug`, `pageKey`, `keyFor`: lowercase letters, digits and `-`), `@<width>` and `-flows`, `-full` (a whole page)
 * or `-part1` to `-part10` (its slices); or `<spec id>-judge` for what the judge saw, with `-judge-narrow` for its second picture.
 */
const TOOL_FILE_NAMES: Record<RunFileKind, RegExp> = {
  screenshot: /^screenshots\/[a-z0-9-]+(?:@\d+(?:-dark)?(?:(?:-flows)?(?:-full)?|-part(?:[1-9]|10))|-judge(?:-narrow)?)\.png$/,
  snapshot: /^snapshots\/[a-z0-9-]+(?:@\d+(?:-dark)?(?:-flows)?|-judge)\.yml$/,
  requestLog: /^requests\/[a-z0-9-]+@\d+(?:-dark)?(?:-flows)?\.json$/,
};
/** A file system takes no longer name, so the tool never wrote one. */
const MAX_FILE_NAME_CHARACTERS = 255;

/**
 * A file of the run that a pack may **name**: inside the run (`checkRunPath`) and named as the tool names it. A path of
 * report.json is text of a run folder and pack.md prints it outside any quoting, so a name of any other shape is left out.
 * `own` is one more exact path that is the tool's: a `.md` spec is named by its file, so its judge files can hold any character.
 */
export function checkNamedPath(file: string | undefined, kind: RunFileKind, own?: string): PathCheck {
  const checked = checkRunPath(file);
  if (file === undefined || checked === undefined || 'problem' in checked || file === own) return checked;
  const name = file.slice(file.indexOf('/') + 1);
  return name.length <= MAX_FILE_NAME_CHARACTERS && TOOL_FILE_NAMES[kind].test(file) ? checked : { problem: UNUSABLE_NAME };
}

/**
 * A file of the run that the pack may name: a path inside the run directory, with no control character. A report is
 * input from outside, so `../x`, `/etc/x` and a path with a newline in it are dropped, and the problem says which.
 * `undefined` for a file the report does not name.
 */
export function checkRunPath(file: string | undefined): PathCheck {
  if (file === undefined) return undefined;
  if (CONTROL_CHARACTER.test(file)) return { problem: UNSAFE_PATH };
  if (isAbsolute(file)) return { problem: OUTSIDE_PATH };
  const clean = normalize(file);
  return clean === '..' || clean.startsWith(`..${sep}`) ? { problem: OUTSIDE_PATH } : { path: file };
}

/** `path` is strictly inside the folder `root` (both real paths). */
export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * The files of the run that a pack names are checked by their path alone (`checkRunPath`); this says whether the real path of
 * one lies outside the run, which is what a symbolic link out of the run does (D270). A file that is not there at all is not
 * "outside": the pack names it as before and the reader finds it missing. An entry that is there but whose real path cannot be
 * resolved (a link to a target that does not exist yet, or one in a folder this process may not read) counts as outside: the
 * reader of the pack may resolve it later or with other rights. `realRunDir` is `realpath(runDir)`; `rel` has passed `checkRunPath`.
 */
export async function resolvesOutsideRun(realRunDir: string, runDir: string, rel: string): Promise<boolean> {
  const path = resolve(runDir, rel);
  try {
    return !isInside(realRunDir, await realpath(path));
  } catch {
    return lstat(path).then(
      () => true,
      () => false,
    );
  }
}

/** What a file path of a report becomes when its real path leaves the run: `checkRunPath` says `OUTSIDE_PATH` for it, like any path out of the run. */
const LINKED_OUT = '../(a symbolic link to a file outside the run)';

/**
 * `report` for the pack of `review`: a screenshot or page text (of a page pass or of a judge input) whose real path lies
 * outside the run is replaced by a path that `checkRunPath` refuses, so the pack never names it and says why the route or the
 * spec was left out, and one warning per file is returned. The pack tells the agent to open these files, and a link out of a
 * downloaded run would make it read, and send to its model, a file that is not part of the run (D270).
 */
export async function withoutLinkedFiles(report: Report, runDir: string): Promise<{ report: Report; warnings: string[] }> {
  const warnings: string[] = [];
  const realRunDir = await realpath(runDir).catch(() => resolve(runDir));
  const safe = async (where: string, file: string | undefined): Promise<string | undefined> => {
    const checked = checkRunPath(file);
    if (file === undefined || checked === undefined || !('path' in checked)) return file;
    if (!(await resolvesOutsideRun(realRunDir, runDir, checked.path))) return file;
    warnings.push(`${where}: ${file}: resolves outside the run folder and is left out of the pack`);
    return LINKED_OUT;
  };
  const pages = [];
  for (const page of report.pages) {
    const where = `${page.route} at ${page.viewport}`;
    const screenshot = await safe(where, page.screenshot);
    const screenshotFull = await safe(where, page.screenshotFull);
    const snapshot = await safe(where, page.snapshot);
    const screenshotParts: string[] = [];
    for (const part of page.screenshotParts ?? []) {
      // a slice that is linked out is simply not listed: no pack line has to say why one slice is missing
      if ((await safe(where, part)) === part) screenshotParts.push(part);
    }
    pages.push({ ...page, ...(screenshot === undefined ? {} : { screenshot }), ...(screenshotFull === undefined ? {} : { screenshotFull }), ...(snapshot === undefined ? {} : { snapshot }), ...(page.screenshotParts === undefined ? {} : { screenshotParts }) });
  }
  const judgeInputs = [];
  for (const input of report.judgeInputs ?? []) {
    const where = `spec ${input.specId}`;
    const { narrow, ...wide } = input;
    // a narrow picture that is linked out is dropped, like a slice: the entry is judged from the wide one (D444)
    const keepNarrow = narrow !== undefined && (await safe(where, narrow.screenshot)) === narrow.screenshot;
    let kept = narrow;
    if (keepNarrow && narrow.slices !== undefined) {
      const screenshots: string[] = [];
      for (const part of narrow.slices.screenshots) if ((await safe(where, part)) === part) screenshots.push(part);
      // with a slice gone, the heights say more than the agent can open (D474)
      if (screenshots.length !== narrow.slices.screenshots.length) kept = { ...narrow, slices: { screenshots } };
    }
    judgeInputs.push({ ...wide, screenshot: (await safe(where, input.screenshot)) ?? input.screenshot, snapshot: (await safe(where, input.snapshot)) ?? input.snapshot, ...(keepNarrow ? { narrow: kept } : {}) });
  }
  return { report: { ...report, pages, ...(report.judgeInputs === undefined ? {} : { judgeInputs }) }, warnings };
}

/**
 * A value that comes from the site under review (a route, a URL, a message the page made a check print) or from a spec
 * file, as inline code on one line: hidden characters are shown as codes (`showHiddenCharacters`, first, because `plainLine`
 * drops the direction controls), control characters become spaces (`plainLine`) and a backtick becomes `'`, so the value cannot close the code span, open a fence, start a heading or a list item. Quoted as data, it reads as text to
 * look at, not to follow.
 */
export function siteValue(text: string): string {
  const one = plainLine(showHiddenCharacters(text)).replace(/`/g, "'");
  return `\`${one.trim() === '' ? '(empty)' : one}\``;
}

/** `file` when the pack may name it and it is a file of the run. */
export async function fileOfRun(runDir: string, realRunDir: string, file: string | undefined, kind: 'screenshot' | 'snapshot'): Promise<string | undefined> {
  const named = checkNamedPath(file, kind);
  if (named === undefined || !('path' in named) || (await resolvesOutsideRun(realRunDir, runDir, named.path))) return undefined;
  return (await stat(join(runDir, named.path)).then((s) => s.isFile(), () => false)) ? named.path : undefined;
}

/** The full picture of a page pass and, when it is cut at the limit of such a picture, how much of the page it holds. */
export interface WholePicture {
  file: string;
  height: number;
  top?: number;
}

/** `file` as the full picture of a page; `undefined` when it is not a file of the run or its height cannot be read. */
export async function wholePicture(runDir: string, realRunDir: string, file: string | undefined): Promise<WholePicture | undefined> {
  const named = await fileOfRun(runDir, realRunDir, file, 'screenshot');
  const height = named === undefined ? undefined : await pngHeight(join(runDir, named));
  if (named === undefined || height === undefined) return undefined;
  return height < FULL_PAGE_MAX_HEIGHT ? { file: named, height } : { file: named, height, top: FULL_PAGE_MAX_HEIGHT };
}

/** What the full picture is called: "whole page" only where it is one. */
export const wholeLabel = (top: number | undefined): string => (top === undefined ? 'whole page' : `the top ${top} px in one picture`);

/** `text` names this route, not one that only starts or ends like it (`/a` is not in `/about`, `/a/b` or `/x/a`). */
export function namesRoute(text: string, route: string): boolean {
  const escaped = route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // the host of a written address is no part of a route
  return new RegExp(`(?<![\\w/-])${escaped}(?![\\w-]|/[\\w[:-]|\\.\\w)`).test(text.replace(/https?:\/\/[^/\s]+/g, ' '));
}
