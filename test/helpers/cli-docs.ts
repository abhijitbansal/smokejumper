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

/** What follows `smokejumper` in a command line: the subcommand path it names, and whether a subcommand word was used up. */
interface ResolvedCommand {
  path: string;
  usedNext: boolean;
}

/** One pass over a Markdown text: it collects the invocations it finds and the problems with them. */
class MarkdownChecker {
  readonly result: DocCheck = { invocations: [], problems: [] };
  private readonly file: string;
  private readonly cli: CliSurface;
  private fence: string | null = null;
  private continued: { text: string; line: number } | null = null;

  constructor(file: string, cli: CliSurface) {
    this.file = file;
    this.cli = cli;
  }

  /** Every line of the text, in order; a fenced block is code, the rest is prose with code spans. */
  scan(text: string): DocCheck {
    text.split(/\r?\n/).forEach((raw, index) => {
      const line = index + 1;
      const opener = FENCE.exec(raw)?.[1];
      if (this.fence !== null) this.scanFenced(raw, line, opener);
      else if (opener !== undefined) this.fence = opener;
      else this.scanProse(raw, line);
    });
    return this.result;
  }

  private problem(line: number, kind: Problem['kind'], name: string, message: string, command?: string): void {
    this.result.problems.push({ file: this.file, line, kind, name, message, ...(command === undefined ? {} : { command }) });
  }

  private unknownCommand(line: number, word: string, where: string): void {
    const registered = [...this.cli.commands.keys()].join(', ');
    this.problem(
      line,
      'command',
      word,
      `"smokejumper ${word}"${where} names no smokejumper command; registered commands: ${registered}. In prose that is not a command, write Smokejumper or rephrase.`,
    );
  }

  /** A line inside a fence: the closing line ends it, a line that ends in a backslash goes on in the next one. */
  private scanFenced(raw: string, line: number, opener: string | undefined): void {
    const fence = this.fence as string;
    if (opener !== undefined && opener[0] === fence[0] && opener.length >= fence.length && raw.trim() === opener) {
      if (this.continued) this.checkCode(this.continued.text, this.continued.line);
      this.fence = null;
      this.continued = null;
      return;
    }
    const start: { text: string; line: number } = this.continued ?? { text: '', line };
    const joined = `${start.text} ${raw}`;
    // A shell line ending in a backslash goes on in the next line.
    if (/\\$/.test(raw)) {
      this.continued = { text: joined.slice(0, -1), line: start.line };
      return;
    }
    this.continued = null;
    this.checkCode(joined, start.line);
  }

  private scanProse(raw: string, line: number): void {
    let prose = '';
    let last = 0;
    for (const span of raw.matchAll(CODE_SPAN)) {
      this.checkCode(span[2] as string, line);
      prose += `${raw.slice(last, span.index)} `;
      last = (span.index ?? 0) + span[0].length;
    }
    this.checkProse(prose + raw.slice(last), line);
  }

  private checkProse(prose: string, line: number): void {
    for (const match of prose.matchAll(PROSE_INVOCATION)) {
      const command = match[1] as string;
      if (this.cli.commands.has(command)) this.result.invocations.push({ file: this.file, line, command, flags: [] });
      else this.unknownCommand(line, command, ' in prose');
    }
  }

  private checkCode(code: string, line: number): void {
    for (const match of code.matchAll(INVOCATION)) {
      this.checkInvocation(commandWords(code.slice((match.index ?? 0) + match[0].length)), line);
    }
  }

  private checkInvocation(words: string[], line: number): void {
    let i = this.skipGlobalFlags(words, line);
    const command = words[i];
    if (command === undefined || !COMMAND_WORD.test(command)) return;
    if (this.cli.commands.get(command) === undefined) {
      this.unknownCommand(line, command, '');
      return;
    }
    const resolved = this.resolve(command, words[i + 1], line);
    if (resolved === null) return;
    if (resolved.usedNext) i++;
    const flags = this.checkFlags(words.slice(i + 1), resolved.path, line);
    this.result.invocations.push({ file: this.file, line, command: resolved.path, flags });
  }

  /** The index of the command word: the global flags before it are checked, and the value of a valued one is skipped. */
  private skipGlobalFlags(words: string[], line: number): number {
    const { global, valued } = this.cli;
    let i = 0;
    for (; i < words.length && FLAG.test(words[i] as string); i++) {
      const word = words[i] as string;
      const flag = flagIn(word) ?? word;
      if (!global.has(flag)) {
        this.problem(line, 'global-flag', flag, `"smokejumper ${word}": ${flag} is not a global option; accepted before the command: ${[...global].join(', ')}`);
      } else if (valued.has(flag) && !word.includes('=')) {
        i++;
      }
    }
    return i;
  }

  /** A group (`skills`) is followed by a subcommand, whose flags are then checked against the subcommand's own. */
  private resolve(command: string, next: string | undefined, line: number): ResolvedCommand | null {
    const subcommands = this.cli.groups.get(command);
    if (subcommands === undefined || next === undefined || !COMMAND_WORD.test(next)) return { path: command, usedNext: false };
    if (!subcommands.has(next)) {
      this.problem(line, 'command', `${command} ${next}`, `"smokejumper ${command} ${next}" names no subcommand of ${command}; subcommands: ${[...subcommands].join(', ')}.`);
      return null;
    }
    return { path: `${command} ${next}`, usedNext: true };
  }

  private checkFlags(words: string[], command: string, line: number): string[] {
    const accepted = this.cli.commands.get(command) as Set<string>;
    const flags = words.map(flagIn).filter((flag): flag is string => flag !== null);
    for (const flag of flags) {
      if (!accepted.has(flag)) {
        this.problem(line, 'flag', flag, `"smokejumper ${command} ${flag}": ${command} has no option ${flag}; accepted: ${[...accepted].join(', ')}`, command);
      }
    }
    return flags;
  }
}

/**
 * Every `smokejumper <word>` in a Markdown text, and every flag written right after one in a code
 * span or a fenced code block. Prose counts for commands, so a sentence never shows a reader a
 * command that does not exist; flags are checked in code only. Global flags may come before the
 * command (`smokejumper --cwd app run`); a placeholder such as `<command>` is not checked.
 */
export function checkMarkdown(text: string, file: string, cli: CliSurface): DocCheck {
  return new MarkdownChecker(file, cli).scan(text);
}

export const describeProblems = (problems: Problem[]): string => problems.map((p) => `${p.file}:${p.line}: ${p.message}`).join('\n');
