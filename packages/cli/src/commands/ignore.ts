import { resolve } from 'node:path';
import { addIgnoreEntries, IGNORE_FILE, readIgnoreFile, redactDeep, redactText, removeIgnoreEntries, writeIgnoreFile, type IgnoreEntry, type IgnoreFile } from '@smokejumper/core';
import { MAX_IGNORE_REASON, type ResolvedConfig } from '@smokejumper/spec';
import type { Command } from 'commander';
import { entriesFor, type IgnoreRequest } from '../ignore-add';
import type { Io } from '../io';
import { setOutcome } from '../outcome';
import { loadProjectConfig, noConfigMessage } from '../project-config';
import { plainLine } from '../text';
import { readReport } from './run-files';
import { resolveRunArg } from './run-ref';
import { guarded, type GlobalOptions } from './shared';

export interface IgnoreOptions extends GlobalOptions {
  everywhere?: string[];
  reason?: string;
  run?: string;
  undo?: string[];
  list?: boolean;
  json?: boolean;
}

const FINDING_ID = /^[0-9a-f]{12}$/;
/** The most characters of a finding's message in a line of the terminal, and the most problems that are listed. */
const LINE_MESSAGE = 120;
const MAX_PROBLEMS = 10;
const COMMIT_IT = 'Commit this file, so that everyone on the project ignores the same findings. It takes effect with the next run.';

function fail(io: Io, ...messages: string[]): number {
  for (const message of messages) io.err(`error: ${message}\n`);
  return 2;
}

/** Why the flags and ids cannot go together, or null. */
function usageProblem(ids: readonly string[], options: IgnoreOptions): string | null {
  const { everywhere = [], undo, list, reason, run } = options;
  const adding = ids.length > 0 || everywhere.length > 0;
  const addFlags = reason !== undefined || run !== undefined;
  if (list === true) return adding || undo !== undefined || addFlags ? '--list takes no other flag than --json, --cwd and --config, and no ids' : null;
  if (undo !== undefined && (adding || addFlags)) return '--undo takes no ids to add, no --reason and no --run';
  if (undo === undefined && !adding) return 'give the ids to ignore, or --undo <ids...> to take entries back, or --list';
  const bad = [...ids, ...everywhere, ...(undo ?? [])].find((id) => !FINDING_ID.test(id));
  if (bad !== undefined) return `"${plainLine(bad.slice(0, 40))}" is not a finding id: an id is the 12 characters 0-9 and a-f of a finding`;
  const twice = ids.find((id) => everywhere.includes(id));
  if (twice !== undefined) return `${twice} is given both for its own page and with --everywhere; give it once`;
  return undo === undefined ? reasonProblem(reason) : null;
}

function reasonProblem(reason: string | undefined): string | null {
  if (reason === undefined) return `--reason is required: say why, in one line of up to ${MAX_IGNORE_REASON} characters`;
  const fits = reason.trim() !== '' && reason.length <= MAX_IGNORE_REASON && !/[\r\n]/.test(reason);
  return fits ? null : `--reason must be one line of 1 to ${MAX_IGNORE_REASON} characters`;
}

function lineOf(entry: IgnoreEntry): string {
  const where = entry.scope === 'everywhere' ? 'everywhere' : `on ${plainLine(redactText(entry.route ?? '?'))}`;
  const message = plainLine(redactText(entry.message));
  const short = message.length > LINE_MESSAGE ? `${message.slice(0, LINE_MESSAGE)}…` : message;
  return `  ${plainLine(entry.id)}  ${plainLine(entry.check)}  ${where}  ${short}`;
}

const findings = (n: number): string => (n === 1 ? '1 finding' : `${n} findings`);

/** `--list`: the entries of the file. The config's rules are not entries, so only their number is said. */
function printList(io: Io, options: IgnoreOptions, config: ResolvedConfig, path: string, file: IgnoreFile | null): number {
  const entries = redactDeep(file?.entries ?? []);
  setOutcome(io, 'ignore', { entries: entries.length });
  if (options.json) {
    io.out(`${JSON.stringify({ file: path, entries }, null, 2)}\n`);
    return 0;
  }
  if (entries.length === 0) io.out(`nothing is ignored: ${path} holds no entry\n`);
  else io.out(`${entries.length === 1 ? '1 entry' : `${entries.length} entries`} in ${path}:\n`);
  for (const e of entries) io.out(`${lineOf(e)}\n      reason: ${plainLine(e.reason)} (added ${plainLine(e.addedAt.slice(0, 10))})\n`);
  const rules = config.ignore.length;
  if (rules > 0) io.out(`the config's ignore also has ${rules === 1 ? '1 rule' : `${rules} rules`}, which --list does not show\n`);
  return 0;
}

async function undoEntries(io: Io, options: IgnoreOptions, config: ResolvedConfig, file: IgnoreFile | null): Promise<number> {
  const ids = [...new Set(options.undo)];
  const removed = removeIgnoreEntries(file, ids);
  if (removed.unknown.length > 0) {
    return fail(io, `no entry for ${removed.unknown.join(', ')} in ${resolve(config.root, IGNORE_FILE)}; smokejumper ignore --list shows the entries. Nothing was written`);
  }
  const path = await writeIgnoreFile(config.root, removed.file);
  const gone = redactDeep((file?.entries ?? []).filter((e) => ids.includes(e.id)));
  setOutcome(io, 'ignore', { entries: removed.file.entries.length });
  if (options.json) io.out(`${JSON.stringify({ file: path, removed: gone }, null, 2)}\n`);
  else io.out(`${[`no longer ignoring ${findings(gone.length)}:`, ...gone.map(lineOf), `wrote ${path}`, COMMIT_IT].join('\n')}\n`);
  return 0;
}

/** The ids of the command line with their scope; an id given twice is one. */
function requestsOf(ids: readonly string[], everywhere: readonly string[]): IgnoreRequest[] {
  return [...[...new Set(ids)].map((id) => ({ id, everywhere: false })), ...[...new Set(everywhere)].map((id) => ({ id, everywhere: true }))];
}

function printAdded(io: Io, options: IgnoreOptions, path: string, added: IgnoreEntry[], updated: string[]): void {
  if (options.json) {
    io.out(`${JSON.stringify({ file: path, added, updated }, null, 2)}\n`);
    return;
  }
  const again = updated.length === 0 ? [] : [`${updated.length === 1 ? '1 of them was' : `${updated.length} of them were`} ignored already: the reason is updated`];
  const reason = added[0]?.reason ?? '';
  io.out(`${[`ignoring ${findings(added.length)}:`, ...added.map(lineOf), `reason: ${plainLine(reason)}`, ...again, `wrote ${path}`, COMMIT_IT].join('\n')}\n`);
}

async function addEntries(ids: readonly string[], io: Io, options: IgnoreOptions, config: ResolvedConfig, file: IgnoreFile | null): Promise<number> {
  const found = await resolveRunArg(io, options, options.run, 'report.json');
  if (!found.ok) return fail(io, found.message);
  const read = await readReport(found.dir);
  if ('error' in read) return fail(io, read.error);
  const made = entriesFor(requestsOf(ids, options.everywhere ?? []), {
    report: redactDeep(read.report),
    run: found.ref ?? found.dir,
    reportFile: resolve(found.dir, 'report.json'),
    reason: options.reason as string,
    now: new Date(),
  });
  if ('problems' in made) return fail(io, ...made.problems.slice(0, MAX_PROBLEMS), 'nothing was written');
  const known = new Set(file?.entries.map((e) => e.id));
  const next = addIgnoreEntries(file, made.entries);
  const path = await writeIgnoreFile(config.root, next);
  setOutcome(io, 'ignore', { entries: next.entries.length });
  const added = [...made.entries].sort((a, b) => (a.id < b.id ? -1 : 1));
  printAdded(io, options, path, added, added.filter((e) => known.has(e.id)).map((e) => e.id));
  return 0;
}

/**
 * `smokejumper ignore [ids...] [--everywhere <ids...>] [--reason <text>] [--run <run>] [--undo <ids...>] [--list] [--json]`:
 * writes `smokejumper/ignore.json` in the config's root (D413). It starts no browser and calls no model.
 */
export async function runIgnore(ids: readonly string[], options: IgnoreOptions, io: Io): Promise<number> {
  return guarded(io, options, async () => {
    const problem = usageProblem(ids, options);
    if (problem !== null) return fail(io, problem);
    const { cwd, config, search } = await loadProjectConfig(io, { ...options, needed: true });
    if (!config) return fail(io, noConfigMessage(cwd, 'init', search));
    const file = await readIgnoreFile(config.root);
    if (options.list) return printList(io, options, config, resolve(config.root, IGNORE_FILE), file);
    return options.undo === undefined ? addEntries(ids, io, options, config, file) : undoEntries(io, options, config, file);
  });
}

export function register(program: Command, io: Io, setCode: (code: number) => void): void {
  program
    .command('ignore')
    .description('record findings to ignore in smokejumper/ignore.json, take them back, or list them; an ignored finding never fails a run')
    .argument('[ids...]', 'ids of findings to ignore on their own page (findings[].id of report.json)')
    .option('--everywhere <ids...>', 'ids of findings to ignore on every page')
    .option('--reason <text>', `why they are ignored: one line of up to ${MAX_IGNORE_REASON} characters; required when adding`)
    .option('--run <run>', 'the run the ids are from: a run id, <name>/<id>, a run name or a run folder (default: the latest run)')
    .option('--undo <ids...>', 'take back the entries of these ids')
    .option('--list', 'list what smokejumper/ignore.json ignores')
    .option('--json', 'print the result as JSON on stdout')
    .action(async (ids: string[], _opts: IgnoreOptions, cmd: Command) => {
      setCode(await runIgnore(ids, cmd.optsWithGlobals<IgnoreOptions>(), io));
    });
}
