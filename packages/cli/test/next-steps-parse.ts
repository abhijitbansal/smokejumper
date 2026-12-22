import { Command, CommanderError } from 'commander';
import { buildProgram } from '../src/program';
import { fakeIo } from './fake-io';
import { shellSplit } from './next-steps-shell';

export type Parsed =
  | { ok: true; path: string[]; args: unknown[]; opts: Record<string, unknown> }
  | { ok: false; error: string };

/** Every command of the tree gets an action that only records what Commander made of the words. The real options and arguments stay. */
function recordOnly(command: Command, seen: { value: Parsed | undefined }): void {
  for (const child of command.commands) recordOnly(child, seen);
  // a group (`skills`, `spec`, `logs`) keeps no action of its own: `skills frob` must stay an error
  if (command.commands.length > 0) return;
  command.action((...received: unknown[]) => {
    const action = received[received.length - 1] as Command;
    const path: string[] = [];
    for (let at: Command | null = action; at !== null && at.parent !== null; at = at.parent) path.unshift(at.name());
    seen.value = { ok: true, path, args: [...action.processedArgs], opts: action.optsWithGlobals() };
  });
}

/** The words of a hint's command line, tokenised as a shell does and then parsed by the real program with the actions swapped for a recorder. */
export async function parseWords(argv: readonly string[]): Promise<Parsed> {
  const program = buildProgram(fakeIo('/tmp').io, () => {});
  const seen: { value: Parsed | undefined } = { value: undefined };
  // the root keeps no action: an unknown command must stay an error
  for (const command of program.commands) recordOnly(command, seen);
  try {
    await program.parseAsync([...argv], { from: 'user' });
  } catch (e) {
    return { ok: false, error: e instanceof CommanderError ? `${e.code}: ${e.message}` : String(e) };
  }
  return seen.value ?? { ok: false, error: 'no command ran' };
}

/** `npx smokejumper plan '/a b'`: split like a shell, the prefix taken off, the rest parsed by the real program. */
export async function parseHint(command: string): Promise<Parsed> {
  const words = shellSplit(command);
  const rest = words[0] === 'npx' && words[1] === 'smokejumper' ? words.slice(2) : words[0] === 'smokejumper' ? words.slice(1) : null;
  if (rest === null) return { ok: false, error: `not a smokejumper command line: ${command}` };
  return parseWords(rest);
}
