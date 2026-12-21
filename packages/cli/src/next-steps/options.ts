import type { Command } from 'commander';
import type { OptionInfo, OptionTable } from './types';

/** `<url>` in `--base-url <url>`: the name a placeholder takes in a hint; a name a shell word cannot hold is `value`. */
function argNameOf(flags: string): string | null {
  const name = /[<[]([^\]>]+)[\]>]/.exec(flags)?.[1];
  return name === undefined ? null : /^[a-z-]+$/.test(name) ? name : 'value';
}

/** The words after `smokejumper` that reach `command`: `run`, `skills install`; '' for the program itself. */
function pathOf(command: Command): string {
  const names: string[] = [];
  for (let at: Command | null = command; at !== null && at.parent !== null; at = at.parent) names.unshift(at.name());
  return names.join(' ');
}

function walk(command: Command, table: Map<string, Map<string, OptionInfo>>): void {
  const options = new Map<string, OptionInfo>();
  for (const option of command.options) {
    if (option.long !== undefined) options.set(option.long, { takesValue: option.required || option.optional, arg: argNameOf(option.flags) });
  }
  table.set(pathOf(command), options);
  for (const child of command.commands) walk(child, table);
}

/** The options of every command of the program, by the path of the command: what a hint reads to carry a flag onto another command. */
export function optionTableOf(program: Command): OptionTable {
  const table = new Map<string, Map<string, OptionInfo>>();
  walk(program, table);
  return table;
}
