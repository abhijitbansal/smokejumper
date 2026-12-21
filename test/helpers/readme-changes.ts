/** The README's changelog, and the version headings of the package CHANGELOG it has to keep up with. */

const HEADING = '## What changed';
const RELEASE = /^### (\d+\.\d+\.\d+)$/;

export interface ReleaseBlock {
  version: string;
  /** The lines under the version heading that hold text. */
  lines: string[];
}

const linesOf = (text: string): string[] => text.split(/\r?\n/);

/** Where the section starts and ends (the next `## ` heading), or an empty range when there is none. */
function sectionRange(lines: string[]): [number, number] {
  const start = lines.indexOf(HEADING);
  if (start < 0) return [0, 0];
  const next = lines.findIndex((line, at) => at > start && line.startsWith('## '));
  return [start, next < 0 ? lines.length : next];
}

/** The lines of a README without its "What changed" section: the overview. */
export function withoutChanges(readme: string): string[] {
  const lines = linesOf(readme);
  const [start, end] = sectionRange(lines);
  return [...lines.slice(0, start), ...lines.slice(end)];
}

/** The version blocks of the README's "What changed" section, in the order they stand. */
export function releaseBlocks(readme: string): ReleaseBlock[] {
  const lines = linesOf(readme);
  const blocks: ReleaseBlock[] = [];
  for (const line of lines.slice(...sectionRange(lines))) {
    const version = RELEASE.exec(line)?.[1];
    if (version !== undefined) blocks.push({ version, lines: [] });
    else if (line.trim() !== '') blocks.at(-1)?.lines.push(line);
  }
  return blocks;
}

/** The `## <version>` headings of a changesets CHANGELOG, in the order of the file (newest first). */
export function changelogVersions(changelog: string): string[] {
  return linesOf(changelog).flatMap((line) => /^## (\d+\.\d+\.\d+)$/.exec(line)?.[1] ?? []);
}
