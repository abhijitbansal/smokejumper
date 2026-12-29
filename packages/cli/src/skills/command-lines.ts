import type { CommandResult, CommandStatus, FileKind } from './commands';

/** The text of `skills install` and `skills status` about the commands and the agent: a group line for the many, a file line for the few that need a word. */

const NOUN: Record<FileKind, string> = { commands: 'command', agents: 'agent' };
const count = (n: number, kind: FileKind): string => `${n} ${NOUN[kind]}${n === 1 ? '' : 's'}`;
/** `smokejumper-qa.md` is typed as `/smokejumper-qa`; an agent has no slash. */
const typed = (file: string, kind: FileKind): string => `${kind === 'commands' ? '/' : ''}${file.replace(/\.md$/, '')}`;

const SKIPPED: Record<NonNullable<CommandResult['reason']>, string> = {
  edited: 'edited; --force to replace',
  'not-ours': 'differs and was not written by smokejumper; --force to replace',
  linked: 'a link; --force replaces the link, not its target',
  'not-a-file': 'not a file; not written',
  'folder-linked': 'a folder above is a link; nothing read or written',
  'foreign-marker': 'not a smokejumper marker, so the commands are written without hashes; --force to replace',
};

/** `folder` is as shown to the user: relative to the project root, absolute under the home directory. */
export function installCommandLines(results: readonly CommandResult[], folder: string, dryRun: boolean, kind: FileKind = 'commands'): string[] {
  const lines: string[] = [];
  for (const [outcome, now, would] of [['installed', 'installed', 'would install'], ['updated', 'updated', 'would update']] as const) {
    const group = results.filter((r) => r.outcome === outcome);
    if (group.length > 0) lines.push(`${dryRun ? would : now} ${folder} (${count(group.length, kind)}: ${group.map((r) => typed(r.file, kind)).join(', ')})`);
  }
  const same = results.filter((r) => r.outcome === 'unchanged');
  if (same.length > 0) lines.push(`unchanged ${folder} (${count(same.length, kind)})`);
  const through = results.find((r) => r.reason === 'folder-linked')?.through;
  if (through !== undefined) return [`skipped ${folder} (${through} is a link; nothing read or written)`];
  for (const r of results) {
    const path = `${folder}/${r.file}`;
    if (r.outcome === 'skipped') lines.push(`skipped ${path} (${kind === 'agents' ? SKIPPED[r.reason ?? 'edited'].replace('the commands are', 'the agent is') : SKIPPED[r.reason ?? 'edited']})`);
    else if (r.outcome === 'removed') lines.push(`${dryRun ? 'would remove' : 'removed'} ${path} (no longer shipped)`);
    else if (r.outcome === 'kept') lines.push(`kept ${path} (no longer shipped, but you edited it)`);
  }
  return lines;
}

export function statusCommandLines(rows: readonly CommandStatus[], folder: string, kind: FileKind = 'commands'): string[] {
  const through = rows.find((r) => r.state === 'linked')?.through;
  if (through !== undefined) return [`linked ${folder} (${through} is a link; not read)`];
  const lines: string[] = [];
  for (const state of ['current', 'missing'] as const) {
    const group = rows.filter((r) => r.state === state);
    if (group.length > 0) lines.push(`${state} ${folder} (${count(group.length, kind)})`);
  }
  for (const r of rows) {
    if (r.state === 'outdated' || r.state === 'modified') lines.push(`${r.state} ${folder}/${r.file}`);
    else if (r.state === 'obsolete') lines.push(`obsolete ${folder}/${r.file} (no longer shipped; skills install removes it unless you edited it)`);
  }
  return lines;
}
