import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Io } from '../../packages/cli/src/io';
import { buildProgram } from '../../packages/cli/src/program';

/** The repository root. */
export const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

type Program = ReturnType<typeof buildProgram>;

export interface CliSurface {
  /** Command path -> every flag it accepts: its own, help and the global ones, long and short forms. `run`, `skills` (the group) and `skills install` are paths. */
  commands: Map<string, Set<string>>;
  /** Group name -> its subcommand names, without Commander's implicit help. */
  groups: Map<string, Set<string>>;
  /** Flags accepted before the command name. */
  global: Set<string>;
  /** Global flags that take a value (`--cwd <dir>`): the next word is the value, not the command. */
  valued: Set<string>;
}

export const silentIo: Io = {
  cwd: root,
  env: {},
  stdoutIsTTY: false,
  platform: process.platform,
  out: () => {},
  err: () => {},
  open: async () => {},
};

/** The commands and flags as the CLI registers them, read through commander's own help model (what --help prints). */
export function cliSurface(): CliSurface {
  const program = buildProgram(silentIo, () => {});
  const help = program.createHelp();
  const flagsOf = (cmd: Program, valuedOnly = false): string[] =>
    help
      .visibleOptions(cmd)
      .filter((option) => !valuedOnly || option.required || option.optional)
      .flatMap((option) => [option.long, option.short])
      .filter((flag): flag is string => flag !== undefined);
  const global = new Set(flagsOf(program));
  const commands = new Map<string, Set<string>>();
  const groups = new Map<string, Set<string>>();
  for (const cmd of help.visibleCommands(program)) {
    commands.set(cmd.name(), new Set([...flagsOf(cmd), ...global]));
    const subcommands = help.visibleCommands(cmd).filter((sub) => sub.name() !== 'help');
    if (subcommands.length === 0) continue;
    groups.set(cmd.name(), new Set(subcommands.map((sub) => sub.name())));
    for (const sub of subcommands) commands.set(`${cmd.name()} ${sub.name()}`, new Set([...flagsOf(sub), ...global]));
  }
  return { commands, groups, global, valued: new Set(flagsOf(program, true)) };
}

export interface CommandHelp {
  path: string;
  help: string;
}

/**
 * `--help` at `width` columns of the program (path `''`) and of every command and subcommand but `help`,
 * in registration order, a group before its subcommands. A path is the words after `smokejumper`: `skills install`.
 */
export function commandHelps(width = 80): CommandHelp[] {
  const helps: CommandHelp[] = [];
  const walk = (cmd: Program, path: string): void => {
    helps.push({ path, help: cmd.configureHelp({ helpWidth: width }).helpInformation().trimEnd() });
    for (const sub of cmd.commands.filter((c) => c.name() !== 'help')) walk(sub, path === '' ? sub.name() : `${path} ${sub.name()}`);
  };
  walk(buildProgram(silentIo, () => {}), '');
  return helps;
}

export interface Invocation {
  file: string;
  line: number;
  command: string;
  flags: string[];
}
export interface Problem {
  file: string;
  line: number;
  kind: 'command' | 'flag' | 'global-flag';
  command?: string;
  name: string;
  message: string;
}
export interface DocCheck {
  invocations: Invocation[];
  problems: Problem[];
}

/**
 * A `smokejumper` that starts an invocation: not part of a path, a file name or a package name, and not `$smokejumper`
 * (how Codex names a skill: `$smokejumper qa` is a job of the skill, no CLI call). A shell prompt is `$ smokejumper`,
 * with a space, and still counts.
 */
const INVOCATION = /(?<![\w./@$-])smokejumper(?=[ \t])/g;
/** The same in prose, with the word after it. */
const PROSE_INVOCATION = /(?<![\w./@$-])smokejumper[ \t]+([a-z][\w-]*)/g;
const COMMAND_WORD = /^[a-z][\w-]*$/;
const FLAG = /^--?[A-Za-z][\w-]*/;
/** Shell words that end one command: what follows belongs to another program. */
const SEPARATORS = new Set(['|', '||', '&&', ';', '&']);
const FENCE = /^\s*(`{3,}|~{3,})/;
const CODE_SPAN = /(`+)([\s\S]*?[^`])\1(?!`)/g;

/** The words of one command line after `smokejumper`, up to a separator, a comment or the end of a `$( )` or code span. */
function commandWords(rest: string): string[] {
  const words: string[] = [];
  for (const token of rest.trim().split(/\s+/)) {
    if (token === '' || SEPARATORS.has(token) || token.startsWith('#')) break;
    const end = token.search(/[`);]/);
    if (end === -1) {
      words.push(token);
      continue;
    }
    if (end > 0) words.push(token.slice(0, end));
    break;
  }
  return words;
}

/** `--max-pages` from `--max-pages`, `[--max-pages`, `--max-pages=5` or `[--json]`; null for anything else. */
function flagIn(word: string): string | null {
  return FLAG.exec(word.replace(/^[[({]+/, ''))?.[0] ?? null;
}

/**
 * Every `smokejumper <word>` in a Markdown text, and every flag written right after one in a code
 * span or a fenced code block. Prose counts for commands, so a sentence never shows a reader a
 * command that does not exist; flags are checked in code only. Global flags may come before the
 * command (`smokejumper --cwd app run`); a placeholder such as `<command>` is not checked.
 */
export function checkMarkdown(text: string, file: string, cli: CliSurface): DocCheck {
  const result: DocCheck = { invocations: [], problems: [] };
  const registered = [...cli.commands.keys()].join(', ');
  const problem = (line: number, kind: Problem['kind'], name: string, message: string, command?: string): void => {
    result.problems.push({ file, line, kind, name, message, ...(command === undefined ? {} : { command }) });
  };
  const unknownCommand = (line: number, word: string, where: string): void =>
    problem(
      line,
      'command',
      word,
      `"smokejumper ${word}"${where} names no smokejumper command; registered commands: ${registered}. In prose that is not a command, write Smokejumper or rephrase.`,
    );

  const checkCode = (code: string, line: number): void => {
    for (const match of code.matchAll(INVOCATION)) {
      const words = commandWords(code.slice((match.index ?? 0) + match[0].length));
      let i = 0;
      for (; i < words.length && FLAG.test(words[i] as string); i++) {
        const word = words[i] as string;
        const flag = flagIn(word) ?? word;
        if (!cli.global.has(flag)) {
          problem(line, 'global-flag', flag, `"smokejumper ${word}": ${flag} is not a global option; accepted before the command: ${[...cli.global].join(', ')}`);
        } else if (cli.valued.has(flag) && !word.includes('=')) {
          i++;
        }
      }
      let command = words[i];
      if (command === undefined || !COMMAND_WORD.test(command)) continue;
      if (cli.commands.get(command) === undefined) {
        unknownCommand(line, command, '');
        continue;
      }
      // A group (`skills`) is followed by a subcommand, whose flags are then checked against the subcommand's own.
      const subcommands = cli.groups.get(command);
      const next = words[i + 1];
      if (subcommands !== undefined && next !== undefined && COMMAND_WORD.test(next)) {
        if (!subcommands.has(next)) {
          problem(line, 'command', `${command} ${next}`, `"smokejumper ${command} ${next}" names no subcommand of ${command}; subcommands: ${[...subcommands].join(', ')}.`);
          continue;
        }
        i++;
        command = `${command} ${next}`;
      }
      const accepted = cli.commands.get(command) as Set<string>;
      const flags = words
        .slice(i + 1)
        .map(flagIn)
        .filter((flag): flag is string => flag !== null);
      for (const flag of flags) {
        if (!accepted.has(flag)) {
          problem(line, 'flag', flag, `"smokejumper ${command} ${flag}": ${command} has no option ${flag}; accepted: ${[...accepted].join(', ')}`, command);
        }
      }
      result.invocations.push({ file, line, command, flags });
    }
  };

  const checkProse = (prose: string, line: number): void => {
    for (const match of prose.matchAll(PROSE_INVOCATION)) {
      const command = match[1] as string;
      if (cli.commands.has(command)) result.invocations.push({ file, line, command, flags: [] });
      else unknownCommand(line, command, ' in prose');
    }
  };

  let fence: string | null = null;
  let continued: { text: string; line: number } | null = null;
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = index + 1;
    const opener = FENCE.exec(raw)?.[1];
    if (fence !== null) {
      if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length && raw.trim() === opener) {
        if (continued) checkCode(continued.text, continued.line);
        fence = null;
        continued = null;
        return;
      }
      const start: { text: string; line: number } = continued ?? { text: '', line };
      const joined = `${start.text} ${raw}`;
      // A shell line ending in a backslash goes on in the next line.
      if (/\\$/.test(raw)) {
        continued = { text: joined.slice(0, -1), line: start.line };
        return;
      }
      continued = null;
      checkCode(joined, start.line);
      return;
    }
    if (opener !== undefined) {
      fence = opener;
      return;
    }
    let prose = '';
    let last = 0;
    for (const span of raw.matchAll(CODE_SPAN)) {
      checkCode(span[2] as string, line);
      prose += `${raw.slice(last, span.index)} `;
      last = (span.index ?? 0) + span[0].length;
    }
    checkProse(prose + raw.slice(last), line);
  });
  return result;
}

export const describeProblems = (problems: Problem[]): string => problems.map((p) => `${p.file}:${p.line}: ${p.message}`).join('\n');
