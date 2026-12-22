import { resolve } from 'node:path';
import type { Command } from 'commander';
import { computeImpact, type ImpactResult } from '@smokejumper/impact';
import { ConfigError, isDynamicRoute, loadSpecs, type Framework, type ResolvedConfig, type Spec } from '@smokejumper/spec';
import { errorText, specWarningText, warnLine } from '../error-text';
import { impactWithout } from '../exclude';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import type { GlobalOptions } from './shared';
import { jsonText, plainLine } from '../text';

export interface ImpactOptions extends GlobalOptions {
  base?: string;
  head?: string;
  /** false leaves out staged, unstaged and untracked changes. Unset: included unless --head names another ref (D95). */
  workingTree?: boolean;
  json?: boolean;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Indented rows with every column but the last padded to its widest cell. */
export function rows(cells: string[][]): string[] {
  const widths: number[] = [];
  for (const row of cells) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  // a cell may hold a file name of the repository: cleaned here, so no row can become two
  return cells.map((row) => plainLine(`  ${row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] ?? 0))).join('  ')}`).trimEnd());
}

function table(result: ImpactResult, framework: Framework, base: string, head: string | undefined, workingTree: boolean): string {
  const lines = [
    `impact of ${base}...${head ?? 'HEAD'} (${workingTree ? 'working tree included' : 'committed changes only'})`,
    `framework: ${framework}`,
    `changed: ${plural(result.changedFiles.length, 'file')}, ${result.ignoredFiles.length} ignored`,
  ];
  if (result.escalated) {
    lines.push('escalated: every spec runs', ...rows(result.escalations.map((e) => [e.rule, e.file === '' ? '(git)' : e.file, e.detail])));
  }
  if (result.affected.length === 0) {
    lines.push('affected: none');
  } else {
    lines.push(
      `affected: ${plural(result.affected.length, 'spec')}${result.escalated ? ' (all)' : ''}`,
      ...rows(result.affected.map((id) => [id, (result.reason[id] ?? []).join(', ')])),
    );
  }
  if (result.newRoutes.length > 0) lines.push(`new routes without a spec: ${result.newRoutes.length}`, ...rows(result.newRoutes.map((r) => [r])));
  if (result.warnings.length > 0) lines.push(`warnings: ${result.warnings.length}`, ...rows(result.warnings.map((w) => [w])));
  return `${lines.join('\n')}\n`;
}

/** The specs of the project; null, after saying which files are invalid, when one is. The warnings of the others go to stderr. */
async function loadSpecsOrSay(config: ResolvedConfig, io: Io): Promise<Spec[] | null> {
  const loaded = await loadSpecs(resolve(config.root, config.specsDir), config.root);
  if (loaded.errors.length > 0) {
    io.err(`error: ${loaded.errors.length} spec file(s) are invalid:\n`);
    for (const err of loaded.errors) io.err(`  ${errorText(err.message)}\n`);
    return null;
  }
  for (const w of loaded.warnings) io.err(`warning: ${specWarningText(w)}\n`);
  return loaded.specs;
}

/** Prints the result as JSON, or as the table. */
function printResult(result: ImpactResult, options: ImpactOptions, framework: Framework, base: string, io: Io): void {
  if (options.json) {
    const { affected, reason, escalated, escalations, changedFiles, ignoredFiles, newRoutes, warnings } = result;
    io.out(`${jsonText({ affected, reason, escalated, escalations, changedFiles, ignoredFiles, newRoutes, warnings })}\n`);
    return;
  }
  const workingTree = options.workingTree ?? (options.head === undefined || options.head === 'HEAD');
  io.out(table(result, framework, base, options.head, workingTree));
}

/**
 * `smokejumper impact --base <ref> [--head <ref>] [--no-working-tree] [--json]`: maps the diff to
 * the specs it affects with computeImpact and prints the result, as JSON (`affected`, `reason`,
 * `escalated`, `escalations`, `changedFiles`, `ignoredFiles`, `newRoutes`, `warnings`) or as a
 * table, on stdout. Impact never fails a change: exit 0 whatever it finds (a git failure is a
 * `git-error` escalation), and 2 only for bad input, config or spec errors, or an unknown framework.
 */
export async function runImpact(options: ImpactOptions, io: Io): Promise<number> {
  const fail = (message: string): number => {
    io.err(`error: ${errorText(message)}\n`);
    return 2;
  };
  const base = options.base;
  if (base === undefined || base === '') return fail('missing --base <ref>');
  if (options.head === '') return fail('--head must not be empty');
  try {
    const { cwd, config, search } = await loadProjectConfig(io, { ...options, needed: true });
    if (!config) return fail(noConfigMessage(cwd, 'init', search));
    for (const w of config.warnings) warnLine(io, w);

    const specs = await loadSpecsOrSay(config, io);
    if (specs === null) return 2;

    let result: ImpactResult;
    try {
      result = await computeImpact({
        projectRoot: config.root,
        base,
        head: options.head,
        workingTree: options.workingTree,
        specs,
        framework: config.framework,
        specsDir: config.specsDir,
        cacheDir: config.cache.dir,
        runsDir: config.runsDir,
        ignore: config.impact.ignore,
        global: config.impact.global,
      });
    } catch (e) {
      // computeImpact throws only for an unknown framework; git failures come back as escalations.
      return fail((e as Error).message);
    }

    result = impactWithout(result, specs, config);
    setOutcome(io, 'impact', { affected: result.affected.length, newRoutes: result.newRoutes.length, newDynamic: result.newRoutes.filter(isDynamicRoute).length, escalated: result.escalated });
    printResult(result, options, config.framework, base, io);
    return 0;
  } catch (e) {
    if (e instanceof ConfigError) return fail(e.message);
    return fail(`unexpected failure: ${(e as Error).message}`);
  }
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('impact')
    .description('print the specs a git diff affects and why (no browser, never fails a change)')
    .requiredOption('--base <ref>', 'git ref the change is compared with, such as origin/main')
    .option('--head <ref>', 'git ref with the change (default: HEAD plus the working tree)')
    .option('--no-working-tree', 'leave out staged, unstaged and untracked changes (the default with --head)')
    .option('--json', 'print the result as JSON')
    .action(async (_opts: ImpactOptions, cmd: Command) => {
      const { workingTree, ...rest } = cmd.optsWithGlobals<ImpactOptions>();
      // Defining only --no-working-tree makes commander default it to true; only an explicit flag
      // counts, so that --head alone leaves the working tree out (D95).
      const explicit = cmd.getOptionValueSource('workingTree') === 'cli';
      setCode(await runImpact(explicit ? { ...rest, workingTree } : rest, io));
    });
}
