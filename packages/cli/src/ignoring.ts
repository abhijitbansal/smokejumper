// What a run ignores (D413): `smokejumper/ignore.json` and the config's `ignore`, and the line about those that matched nothing.
import { readIgnoreFile, redactText, type Ignoring, type Report } from '@smokejumper/core';
import type { ResolvedConfig } from '@smokejumper/spec';
import { incompleteReasons } from './incomplete';
import { plainLine } from './text';

/** How many entries and rules the line names. */
const MAX_NAMED = 5;

export interface RunIgnores {
  ignoring?: Ignoring;
  /** what matched no finding; filled when the report is built */
  unused: string[];
}

/** The file and the rules for a run of the project's own app. A crawl of another site, or one with no config, reads neither. */
export async function runIgnores(run: { config: ResolvedConfig; anonymous?: boolean; noConfig?: boolean }): Promise<RunIgnores> {
  const unused: string[] = [];
  if (run.anonymous === true || run.noConfig === true) return { unused };
  const file = await readIgnoreFile(run.config.root);
  const onUnused = (names: string[]): void => void unused.push(...names);
  return { unused, ignoring: { rules: run.config.ignore, entries: file?.entries ?? [], onUnused } };
}

/**
 * Whether the run covered all the project has: every spec (or, with no spec, every page of a crawl), nothing left out and
 * nothing cut short. Only then does an entry that matched nothing say something about the entry.
 */
function coveredEverything(report: Report, run: { narrowed?: boolean; specs: number }): boolean {
  if (run.narrowed === true || report.run.excluded !== undefined) return false;
  if (report.run.mode === 'crawl' && (run.specs > 0 || (report.run.crawl?.moreFound ?? 0) > 0)) return false;
  return incompleteReasons(report).length === 0;
}

export function unusedIgnoreLine(unused: readonly string[], report: Report, run: { narrowed?: boolean; specs: number }): string | undefined {
  if (unused.length === 0 || !coveredEverything(report, run)) return undefined;
  const named = unused.slice(0, MAX_NAMED).map((name) => plainLine(redactText(name)));
  const more = unused.length - named.length;
  return `ignore: matched nothing in this run, so it may be out of date: ${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}`;
}
