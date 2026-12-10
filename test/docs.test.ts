import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { redactText } from '../packages/core/src/redact';
import type { Io } from '../packages/cli/src/io';
import { buildProgram, runCli } from '../packages/cli/src/program';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The decision logs and the product spec record history and plans, so they may name commands that do not exist yet. */
const EXCLUDED_DOCS = ['docs/DECISIONS.md', 'docs/decisions-pending.md', 'docs/PLAN.md'];

/** README.md, CONTRIBUTING.md and docs/*.md without the excluded files (docs/superpowers/ is a subdirectory, never read). */
function userDocs(): string[] {
  const docs = readdirSync(join(root, 'docs'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => `docs/${entry.name}`)
    .filter((file) => !EXCLUDED_DOCS.includes(file))
    .sort();
  return ['README.md', 'CONTRIBUTING.md', ...docs];
}

type Program = ReturnType<typeof buildProgram>;

interface CliSurface {
  /** Command name -> every flag it accepts: its own, help and the global ones, long and short forms. */
  commands: Map<string, Set<string>>;
  /** Flags accepted before the command name. */
  global: Set<string>;
  /** Global flags that take a value (`--cwd <dir>`): the next word is the value, not the command. */
  valued: Set<string>;
}

const silentIo: Io = {
  cwd: root,
  env: {},
  stdoutIsTTY: false,
  platform: process.platform,
  out: () => {},
  err: () => {},
  open: async () => {},
};

/** The commands and flags as the CLI registers them, read through commander's own help model (what --help prints). */
function cliSurface(): CliSurface {
  const program = buildProgram(silentIo, () => {});
  const help = program.createHelp();
  const flagsOf = (cmd: Program, valuedOnly = false): string[] =>
    help
      .visibleOptions(cmd)
      .filter((option) => !valuedOnly || option.required || option.optional)
      .flatMap((option) => [option.long, option.short])
      .filter((flag): flag is string => flag !== undefined);
  const global = new Set(flagsOf(program));
  const commands = new Map(help.visibleCommands(program).map((cmd) => [cmd.name(), new Set([...flagsOf(cmd), ...global])]));
  return { commands, global, valued: new Set(flagsOf(program, true)) };
}

interface Invocation {
  file: string;
  line: number;
  command: string;
  flags: string[];
}
interface Problem {
  file: string;
  line: number;
  kind: 'command' | 'flag' | 'global-flag';
  command?: string;
  name: string;
  message: string;
}
interface DocCheck {
  invocations: Invocation[];
  problems: Problem[];
}

/** A `smokejumper` that starts an invocation: not part of a path, a file name or a package name. */
const INVOCATION = /(?<![\w./@-])smokejumper(?=[ \t])/g;
/** The same in prose, with the word after it. */
const PROSE_INVOCATION = /(?<![\w./@-])smokejumper[ \t]+([a-z][\w-]*)/g;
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
function checkMarkdown(text: string, file: string, cli: CliSurface): DocCheck {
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
      const command = words[i];
      if (command === undefined || !COMMAND_WORD.test(command)) continue;
      const accepted = cli.commands.get(command);
      if (accepted === undefined) {
        unknownCommand(line, command, '');
        continue;
      }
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

let scanned: { files: string[]; checks: DocCheck[] } | undefined;
function scanUserDocs(): { files: string[]; checks: DocCheck[] } {
  if (scanned === undefined) {
    const cli = cliSurface();
    const files = userDocs();
    scanned = { files, checks: files.map((file) => checkMarkdown(readFileSync(join(root, file), 'utf8'), file, cli)) };
  }
  return scanned;
}

const describeProblems = (problems: Problem[]): string => problems.map((p) => `${p.file}:${p.line}: ${p.message}`).join('\n');

describe('the docs checker', () => {
  const cli = cliSurface();

  it('reads the registered commands and their flags from the CLI itself', () => {
    expect([...cli.commands.keys()]).toEqual(expect.arrayContaining(['init', 'crawl', 'impact', 'run', 'baseline', 'report', 'comment', 'help']));
    expect(cli.commands.has('deploy')).toBe(false);
    expect([...(cli.commands.get('impact') ?? [])]).toEqual(expect.arrayContaining(['--base', '--head', '--no-working-tree', '--json', '--cwd']));
    expect(cli.commands.get('run')?.has('--no-working-tree')).toBe(false);
    expect([...cli.valued].sort()).toEqual(['--config', '--cwd']);
  });

  it('reports a made-up command and a made-up flag, in code spans, code blocks and prose', () => {
    const sample = [
      'Run `npx smokejumper deploy --prod` first.',
      'Then smokejumper finds the bugs.',
      '```sh',
      'npx smokejumper run --frobnicate --json',
      'npx smokejumper --cwd apps/web crawl http://localhost:3000 --max-pages 5 \\',
      '  --dev-server --bogus',
      'npx smokejumper --nope run',
      'npx smokejumper impact --base main --no-working-tree | jq -r .affected',
      '```',
      'Use `smokejumper run --print --no-working-tree` for the path.',
      'Not invocations: .smokejumper/runs, smokejumper.config.ts, @smokejumper/core, `uses: smokejumper/action@v1`, the smokejumper Action.',
      'Placeholders: `npx smokejumper <command> --help`, `smokejumper [options] [command]`, `npx smokejumper`.',
      '```yaml',
      '- run: npx smokejumper comment --report "$SJ_REPORT" # --unchecked-in-a-comment',
      '```',
    ].join('\n');
    const { problems, invocations } = checkMarkdown(sample, 'sample.md', cli);
    expect(problems.map(({ line, kind, command, name }) => ({ line, kind, command, name }))).toEqual([
      { line: 1, kind: 'command', command: undefined, name: 'deploy' },
      { line: 2, kind: 'command', command: undefined, name: 'finds' },
      { line: 4, kind: 'flag', command: 'run', name: '--frobnicate' },
      { line: 5, kind: 'flag', command: 'crawl', name: '--bogus' },
      { line: 7, kind: 'global-flag', command: undefined, name: '--nope' },
      { line: 10, kind: 'flag', command: 'run', name: '--print' },
      { line: 10, kind: 'flag', command: 'run', name: '--no-working-tree' },
    ]);
    expect(problems[0]?.message).toContain(`registered commands: ${[...cli.commands.keys()].join(', ')}`);
    expect(problems[2]?.message).toMatch(/^"smokejumper run --frobnicate": run has no option --frobnicate; accepted: /);
    for (const flag of ['--spec', '--base-url', '--dev-server', '--json', '--cwd']) expect(problems[2]?.message).toContain(flag);
    expect(invocations.map(({ line, command, flags }) => ({ line, command, flags }))).toEqual([
      { line: 4, command: 'run', flags: ['--frobnicate', '--json'] },
      { line: 5, command: 'crawl', flags: ['--max-pages', '--dev-server', '--bogus'] },
      { line: 7, command: 'run', flags: [] },
      { line: 8, command: 'impact', flags: ['--base', '--no-working-tree'] },
      { line: 10, command: 'run', flags: ['--print', '--no-working-tree'] },
      { line: 14, command: 'comment', flags: ['--report'] },
    ]);
  });

  it('accepts real commands with their own flags, global flags on either side and usage brackets', () => {
    const sample = [
      '```sh',
      'npx smokejumper --cwd apps/web --quiet run --spec checkout --json',
      'npx smokejumper run --config ./smokejumper.config.mts --verbose',
      'smokejumper crawl <url> [--max-pages <n>] [--viewports <w,w>] [--dev-server] [--json]',
      'smokejumper impact --base <ref> [--head <ref>] [--no-working-tree] [--json]',
      'smokejumper report latest --print && smokejumper --version',
      'smokejumper help run',
      '```',
      'In prose: smokejumper init writes the config, and smokejumper baseline records findings.',
    ].join('\n');
    const { problems, invocations } = checkMarkdown(sample, 'sample.md', cli);
    expect(describeProblems(problems)).toBe('');
    expect(invocations.map((i) => i.command)).toEqual(['run', 'run', 'crawl', 'impact', 'report', 'help', 'init', 'baseline']);
  });
});

describe('README.md, CONTRIBUTING.md and docs/*.md', () => {
  it('cover the reference pages and leave out the decision logs, the product spec and docs/superpowers', () => {
    const { files } = scanUserDocs();
    expect(files).toEqual(
      expect.arrayContaining([
        'README.md',
        'CONTRIBUTING.md',
        'docs/action.md',
        'docs/checks.md',
        'docs/cli.md',
        'docs/config.md',
        'docs/impact.md',
        'docs/report-schema.md',
        'docs/specs.md',
      ]),
    );
    for (const excluded of EXCLUDED_DOCS) expect(files).not.toContain(excluded);
    expect(files.filter((f) => f.startsWith('docs/superpowers/'))).toEqual([]);
  });

  it('name only registered smokejumper commands', () => {
    const problems = scanUserDocs().checks.flatMap((c) => c.problems.filter((p) => p.kind === 'command'));
    expect(describeProblems(problems)).toBe('');
  });

  it('write only flags that the command (or the CLI, before the command) accepts', () => {
    const problems = scanUserDocs().checks.flatMap((c) => c.problems.filter((p) => p.kind !== 'command'));
    expect(describeProblems(problems)).toBe('');
  });

  it('invoke every command, with flags, so the checks above are not vacuous', () => {
    const invocations = scanUserDocs().checks.flatMap((c) => c.invocations);
    expect([...new Set(invocations.map((i) => i.command))]).toEqual(
      expect.arrayContaining(['init', 'crawl', 'impact', 'run', 'baseline', 'report', 'comment']),
    );
    const withFlags = new Set(invocations.filter((i) => i.flags.length > 0).map((i) => i.command));
    expect([...withFlags]).toEqual(expect.arrayContaining(['crawl', 'impact', 'run', 'baseline', 'report', 'comment']));
  });
});

const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

describe('guide prose that states a fact about the product', () => {
  it('README step 6 describes the summary lines the CLI prints', () => {
    const readme = readFileSync(join(root, 'README.md'), 'utf8');
    const step = readme.slice(readme.indexOf('### 6. Run the specs'), readme.indexOf('### 7.'));
    expect(step.length).toBeGreaterThan(0);
    expect(step).toContain('warning(s) (see the report, or use --verbose)');
    expect(step).toContain('[severity] source route@viewports: message');
    expect(step).not.toContain('and the target');
    expect(step).not.toContain('prints `1 warning(s)`');
  });

  it('CONTRIBUTING.md counts the bullets after "Know <n> things about this build:"', () => {
    const lines = readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8').split('\n');
    const at = lines.findIndex((line) => /Know \w+ things about this build:$/.test(line));
    expect(at).toBeGreaterThanOrEqual(0);
    const word = /Know (\w+) things about this build:$/.exec(lines[at] as string)?.[1] as string;
    const rest = lines.slice(at + 1);
    const bullets = rest.slice(rest.findIndex((l) => l.startsWith('- ')));
    const count = bullets.findIndex((l) => !l.startsWith('- ') && l.trim() !== '');
    const listed = (count === -1 ? bullets : bullets.slice(0, count)).filter((l) => l.startsWith('- ')).length;
    expect(listed).toBeGreaterThan(1);
    expect(NUMBER_WORDS.indexOf(word) + 1, `"Know ${word} things" before ${listed} bullets`).toBe(listed);
  });

  it('AGENTS.md names both gated fixtures, and says the plan trailer instruction is superseded', () => {
    const lines = readFileSync(join(root, 'AGENTS.md'), 'utf8').split('\n');
    const graph = lines.find((line) => line.includes('depend on `smokejumper` only') || line.includes('depends on `smokejumper` only'));
    const gate = lines.find((line) => line.includes('`eval` is a gate'));
    const header = lines.find((line) => line.includes('docs/superpowers/plans/'));
    expect(graph, 'the package graph line for the fixtures').toContain('fixtures/held-out-vite');
    expect(gate, 'the eval gate line').toContain('fixtures/held-out-vite');
    expect(header, 'the header line that names the plan').toContain('D170');
  });

  it('config.md lists plan as a reader of crawl.maxPages and crawl.exclude', () => {
    const rows = readFileSync(join(root, 'docs/config.md'), 'utf8').split('\n');
    for (const key of ['crawl.maxPages', 'crawl.exclude']) {
      const row = rows.find((line) => line.startsWith(`| \`${key}\` |`));
      expect(row, `the config.md table row for ${key}`).toBeDefined();
      const usedBy = (row as string).split('|').slice(1, -1).pop() as string;
      expect(usedBy, `${key}: "Used today by" cell`).toContain('`plan`');
    }
  });

  it('every exit-3 description names all four causes', () => {
    const descriptions = [
      ['docs/cli.md', '- Exit 3'],
      ['docs/cli.md', '| 3 |'],
      ['README.md', '| 3 |'],
    ].map(([file, start]) => {
      const line = readFileSync(join(root, file as string), 'utf8').split('\n').find((l) => l.startsWith(start as string));
      return [`${file} "${start}"`, line] as const;
    });
    for (const [where, line] of descriptions) {
      expect(line, `${where}: the exit-3 description`).toBeDefined();
      expect(line, where).toMatch(/time/);
      expect(line, where).toMatch(/model/);
      expect(line, where).toMatch(/threw/);
      expect(line, where).toMatch(/approved spec/);
    }
  });

  it('the anonymous-crawl paragraphs in README.md and docs/cli.md say SMOKEJUMPER_HEADERS is the exception', () => {
    const paragraphs = ['README.md', 'docs/cli.md'].map((file) => {
      const text = readFileSync(join(root, file), 'utf8');
      return [file, text.split('\n').find((line) => line.includes('running anonymously') && line.includes('SMOKEJUMPER_HEADERS'))] as const;
    });
    for (const [file, paragraph] of paragraphs) {
      expect(paragraph, `${file}: the paragraph naming the anonymous crawl and SMOKEJUMPER_HEADERS`).toBeDefined();
      expect(paragraph, file).toContain('`SMOKEJUMPER_HEADERS` is the exception: it applies to any crawl, so do not export it when you crawl a site that must not see the token');
    }
  });

  it('report-schema.md types flaky as a boolean, like the schema', () => {
    const text = readFileSync(join(root, 'docs/report-schema.md'), 'utf8');
    expect(text).toContain('flaky?: boolean');
    expect(text).not.toContain('flaky?: true');
  });

  it('report-schema.md shows the redacted URL exactly as redactText prints it, host kept', () => {
    const redacted = redactText('https://user:pw@host/a');
    expect(redacted).toBe('https://REDACTED@host/a');
    const text = readFileSync(join(root, 'docs/report-schema.md'), 'utf8');
    expect(text).toContain(redacted);
    expect(text).toContain('`https://user:pw@host` becomes `https://REDACTED@host`');
  });

  it('releasing.md lists dist/main-*.js in the "What the package contains" table', () => {
    const text = readFileSync(join(root, 'docs/releasing.md'), 'utf8');
    const section = text.split('## What the package contains')[1]?.split('\n## ')[0] ?? '';
    const firstCells = section
      .split('\n')
      .filter((line) => line.startsWith('|'))
      .map((line) => line.split('|')[1]?.trim());
    expect(firstCells).toContain('`dist/main-*.js`');
  });

  it('the interactive diagram carries the page-pass landing checks', () => {
    const json = readFileSync(join(root, 'docs/diagrams/architecture.diagram.json'), 'utf8');
    expect(() => JSON.parse(json)).not.toThrow();
    expect(json).toContain('landing check');
    const html = readFileSync(join(root, 'docs/diagrams/architecture.html'), 'utf8');
    expect(html).toContain('landing check');
  });
});

describe('docs/cli.md copies of the CLI output', () => {
  const cliDoc = readFileSync(join(root, 'docs/cli.md'), 'utf8');
  const textBlocks = [...cliDoc.matchAll(/```text\n([\s\S]*?)\n```/g)].map((m) => m[1] as string);

  /** What `--help` prints at the 80 columns the page promises, for the program (`undefined`) or one command. */
  function helpText(command?: string): string {
    const program = buildProgram(silentIo, () => {});
    const target = command === undefined ? program : program.commands.find((c) => c.name() === command);
    if (target === undefined) throw new Error(`no command ${command}`);
    return target.configureHelp({ helpWidth: 80 }).helpInformation().trimEnd();
  }

  const helpBlocks = textBlocks.filter((block) => block.startsWith('Usage: smokejumper'));

  it('has one help block for the program and one for each command but help', () => {
    const named = helpBlocks.map((block) => /^Usage: smokejumper (?:([a-z][\w-]*) )?\[options\]/.exec(block)?.[1] ?? '(program)');
    const registered = buildProgram(silentIo, () => {}).commands.map((c) => c.name()).filter((name) => name !== 'help');
    expect(named.sort()).toEqual(['(program)', ...registered].sort());
  });

  it.each(helpBlocks.map((block) => [block.split('\n')[0] as string, block] as const))('the block "%s" is what --help prints', (usage, block) => {
    const command = /^Usage: smokejumper (?:([a-z][\w-]*) )?\[options\]/.exec(usage)?.[1];
    expect(block).toBe(helpText(command));
  });

  it('shows the error that a mistyped flag really prints, with every option the command accepts', async () => {
    const block = textBlocks.find((b) => b.startsWith("error: unknown option '--dev-sever'"));
    expect(block).toBeDefined();
    let stderr = '';
    const code = await runCli(['run', '--dev-sever'], { ...silentIo, err: (text) => (stderr += text) });
    expect(code).toBe(2);
    expect(`${block}\n`).toBe(stderr);
  });
});
