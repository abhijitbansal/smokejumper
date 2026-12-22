import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { redactText } from '../packages/core/src/redact';
import { runCli } from '../packages/cli/src/program';
import { checkMarkdown, cliSurface, commandHelps, describeProblems, root, silentIo, type DocCheck } from './helpers/cli-docs';
import { brokenLinks } from './helpers/links';
import { withoutChanges } from './helpers/readme-changes';

/** The decision logs and the product spec record history and plans, so they may name commands that do not exist yet. */
const EXCLUDED_DOCS = ['docs/DECISIONS.md', 'docs/decisions-pending.md', 'docs/PLAN.md'];

/** Every `*.md` under `dir` (repo-relative, `/`-separated), at any depth, sorted. */
function markdownUnder(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap((entry) => {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return markdownUnder(rel);
      return entry.name.endsWith('.md') ? [rel] : [];
    })
    .sort();
}

/**
 * README.md, CONTRIBUTING.md and docs/*.md without the excluded files (docs/superpowers/ is a subdirectory, never read),
 * and every Markdown file under skills/ and commands/ (agents read both, so a command they name must exist).
 */
function userDocs(): string[] {
  const docs = readdirSync(join(root, 'docs'), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry) => `docs/${entry.name}`)
    .filter((file) => !EXCLUDED_DOCS.includes(file))
    .sort();
  return ['README.md', 'CONTRIBUTING.md', ...docs, ...markdownUnder('skills'), ...markdownUnder('commands')];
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
      'Not invocations: .smokejumper/runs, smokejumper.config.yaml, @smokejumper/core, `uses: smokejumper/action@v1`, the smokejumper Action.',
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
      'npx smokejumper run --config ./smokejumper.config.yaml --verbose',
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

  // `$smokejumper <job>` is how Codex names a skill, so it is a skill call and no CLI call (plan review 68)
  it('reads $smokejumper <job> as a skill call, and a shell prompt before a command as a command', () => {
    const sample = [
      'In Codex type `$smokejumper qa`, `$smokejumper crawl http://localhost:3000` or $smokejumper specs.',
      '```sh',
      '$smokejumper setup',
      '$ smokejumper frob',
      '$ smokejumper run --nope-flag',
      'echo $(smokejumper deploy)',
      '```',
    ].join('\n');
    const { problems, invocations } = checkMarkdown(sample, 'sample.md', cli);
    expect(problems.map(({ line, kind, command, name }) => ({ line, kind, command, name }))).toEqual([
      { line: 4, kind: 'command', command: undefined, name: 'frob' },
      { line: 5, kind: 'flag', command: 'run', name: '--nope-flag' },
      { line: 6, kind: 'command', command: undefined, name: 'deploy' },
    ]);
    // positive control: the checker ran on this text, and the one invocation it kept is the real one (line 5)
    expect(invocations.map((i) => ({ line: i.line, command: i.command }))).toEqual([{ line: 5, command: 'run' }]);
  });

  it('reads nested commands with the flags of the subcommand', () => {
    expect([...(cli.groups.get('skills') ?? [])]).toEqual(['install', 'status']);
    expect(cli.groups.has('run')).toBe(false);
    expect([...(cli.commands.get('skills install') ?? [])]).toEqual(expect.arrayContaining(['--agent', '--global', '--force', '--dry-run', '--cwd']));
    expect(cli.commands.get('skills status')?.has('--json')).toBe(true);
    expect(cli.commands.get('skills status')?.has('--force')).toBe(false);
  });

  it("checks a subcommand's flags against that subcommand, and reports an unknown subcommand", () => {
    const sample = [
      '```sh',
      'npx smokejumper skills install --agent claude --force',
      'npx smokejumper skills install --json',
      'npx smokejumper skills frob',
      'npx smokejumper skills status --json',
      '```',
      '`smokejumper skills <command>`',
    ].join('\n');
    const { problems, invocations } = checkMarkdown(sample, 'sample.md', cli);
    expect(problems.map(({ line, kind, command, name }) => ({ line, kind, command, name }))).toEqual([
      { line: 3, kind: 'flag', command: 'skills install', name: '--json' },
      { line: 4, kind: 'command', command: undefined, name: 'skills frob' },
    ]);
    expect(problems[1]?.message).toContain('install, status');
    expect(invocations.map((i) => i.command)).toEqual(['skills install', 'skills install', 'skills status', 'skills']);
  });
});

describe('README.md, CONTRIBUTING.md, docs/*.md and skills/**/*.md', () => {
  it('cover the reference pages and the skill files, and leave out the decision logs, the product spec and docs/superpowers', () => {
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
        'skills/smokejumper/SKILL.md',
        'skills/smokejumper/references/commands.md',
        'commands/qa.md',
        'commands/compare.md',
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
      expect.arrayContaining(['init', 'crawl', 'impact', 'run', 'baseline', 'report', 'comment', 'skills install', 'skills status']),
    );
    const withFlags = new Set(invocations.filter((i) => i.flags.length > 0).map((i) => i.command));
    expect([...withFlags]).toEqual(expect.arrayContaining(['crawl', 'impact', 'run', 'baseline', 'report', 'comment', 'skills install']));
  });
});

const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

describe('guide prose that states a fact about the product', () => {
  it('the quickstart step 6 describes the summary lines the CLI prints', () => {
    const quickstart = readFileSync(join(root, 'docs/quickstart.md'), 'utf8');
    const step = quickstart.slice(quickstart.indexOf('### 6. Run the specs'), quickstart.indexOf('### 7.'));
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

  it('the anonymous-crawl paragraphs in docs/quickstart.md and docs/cli.md say SMOKEJUMPER_HEADERS is the exception', () => {
    const paragraphs = ['docs/quickstart.md', 'docs/cli.md'].map((file) => {
      const text = readFileSync(join(root, file), 'utf8');
      return [file, text.split('\n').find((line) => line.includes('running anonymously') && line.includes('SMOKEJUMPER_HEADERS'))] as const;
    });
    for (const [file, paragraph] of paragraphs) {
      expect(paragraph, `${file}: the paragraph naming the anonymous crawl and SMOKEJUMPER_HEADERS`).toBeDefined();
      expect(paragraph, file).toContain('`SMOKEJUMPER_HEADERS` is the exception: it applies to any crawl, so do not export it when you crawl a site that must not see the token');
    }
  });

  describe('the shareable copy paragraph of docs/cli.md (security: a run folder holds session cookies in traces/)', () => {
    const cliText = readFileSync(join(root, 'docs/cli.md'), 'utf8');
    const paragraph = cliText.split('\n').find((line) => line.startsWith('- **The shareable copy.**')) ?? '';

    it('is found, and the doc still says a run directory must not be shared (positive control)', () => {
      expect(paragraph.length).toBeGreaterThan(0);
      expect(cliText).toContain('do not share a run directory');
    });

    it('never tells a reader to send the whole run folder, in any user doc or skill file', () => {
      for (const file of userDocs()) {
        const text = readFileSync(join(root, file), 'utf8');
        expect(text, file).not.toMatch(/send the (whole|entire|full) run (folder|directory)/i);
      }
    });

    it('says that the copy shows the screens, offers the zip for every file, and never `traces/`', () => {
      expect(paragraph).toContain('SHOWS the screens of your app');
      expect(paragraph).toContain('send the zip of [`report --zip`]');
      expect(paragraph).toContain('never `traces/`');
      expect(paragraph).toContain('session cookie');
      expect(paragraph).toContain('authorization');
    });

    it('warns that the copy of a signed-in run shows what the signed-in session saw', () => {
      expect(paragraph).toContain('signed-in run');
      expect(paragraph).toContain('what the signed-in session saw');
      expect(paragraph).toContain('not made anonymous');
    });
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

  it('checks.md "Not recognised" names the escaped forms literally, in code spans (u002e, u002d, u0067)', () => {
    const text = readFileSync(join(root, 'docs/checks.md'), 'utf8');
    const section = text.split('### Not recognised')[1]?.split('\n## ')[0] ?? '';
    expect(section.length).toBeGreaterThan(0);
    // the backslash is the point: a list that says `.` for `.` calls a normal JWT unrecognised
    expect(section, 'a JWT dot written as an escape').toContain('`\\u002e`');
    expect(section, 'a Slack dash written as an escape').toContain('`\\u002d`');
    expect(section, 'a letter written as an escape').toContain('`\\u0067`');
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

describe('the README and the quickstart', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  const readmeLines = readme.split('\n');

  /** The lines under the `## ` heading `name`, up to the next `## ` heading. */
  const section = (name: string): string[] => {
    const at = readmeLines.indexOf(`## ${name}`);
    if (at < 0) return [];
    const rest = readmeLines.slice(at + 1);
    const next = rest.findIndex((line) => line.startsWith('## '));
    return next < 0 ? rest : rest.slice(0, next);
  };

  /** The `### ` and `## ` headings of a Markdown text outside code fences. */
  const headings = (text: string, prefix: '## ' | '### '): string[] => {
    let fenced = false;
    const found: string[] = [];
    for (const line of text.split('\n')) {
      if (line.startsWith('```')) fenced = !fenced;
      else if (!fenced && line.startsWith(prefix)) found.push(line.slice(prefix.length));
    }
    return found;
  };

  it('README.md is at most 120 lines, its release notes aside, and has no long paragraph', () => {
    // "What changed" grows by one block per release; test/readme-changes.test.ts bounds each block
    expect(withoutChanges(readme).length).toBeLessThanOrEqual(120);
    let fenced = false;
    const long: string[] = [];
    for (const line of readmeLines) {
      if (line.startsWith('```')) fenced = !fenced;
      else if (!fenced && !line.startsWith('|') && line.length > 200) long.push(line.slice(0, 80));
    }
    expect(long).toEqual([]);
  });

  it('README.md has its sections in order', () => {
    expect(readmeLines[0]).toBe('# smokejumper');
    expect(headings(readme, '## ')).toEqual(['What it catches', 'Install', 'Quickstart', 'Config', 'Commands','Specs', 'Output', 'With a coding agent', 'Exit codes', 'What changed', 'Docs', 'License']);
  });

  it('the README Commands table has one row per command', () => {
    const cells = section('Commands')
      .filter((line) => line.startsWith('|'))
      .map((line) => (line.split('|')[1] as string).trim())
      .filter((cell) => cell.startsWith('`'))
      .map((cell) => cell.replaceAll('`', '').replace(/^smokejumper /, ''))
      .sort();
    const top = [...cliSurface().commands.keys()].filter((name) => !name.includes(' ') && name !== 'help').sort();
    expect(cells).toEqual(top);
  });

  it('the README install block is the three commands', () => {
    const lines = section('Install');
    const open = lines.indexOf('```sh');
    const close = lines.indexOf('```', open + 1);
    expect(open).toBeGreaterThanOrEqual(0);
    expect(lines.slice(open + 1, close).join('\n')).toBe('npm i -D smokejumper\nnpx playwright install chromium\nnpx smokejumper skills install');
  });

  it('docs/quickstart.md keeps the ten steps in order', () => {
    const quickstart = readFileSync(join(root, 'docs/quickstart.md'), 'utf8');
    expect(headings(quickstart, '### ').filter((h) => /^\d/.test(h))).toEqual([
      '1. Install',
      '2. Install Chromium',
      '3. Write the starter files',
      '4. Crawl the running app',
      '5. Write a spec',
      '6. Run the specs',
      '7. Record a baseline on an existing app',
      '8. See what a change touches',
      '9. Run it in CI',
      '10. Use the skill',
    ]);
    expect(headings(quickstart, '## ')).toEqual(['What it does', 'Requirements', 'What it supports', 'Steps']);
  });

  it('README.md and docs/quickstart.md link only to files that exist', () => {
    for (const file of ['README.md', 'docs/quickstart.md']) {
      expect(brokenLinks(readFileSync(join(root, file), 'utf8'), join(root, file)), file).toEqual([]);
    }
    expect(brokenLinks('[x](docs/nowhere.md)', join(root, 'README.md'))).toEqual(['docs/nowhere.md']);
  });
});

describe('docs/cli.md copies of the CLI output', () => {
  const cliDoc = readFileSync(join(root, 'docs/cli.md'), 'utf8');
  const textBlocks = [...cliDoc.matchAll(/```text\n([\s\S]*?)\n```/g)].map((m) => m[1] as string);

  /** The command path a help block is for: `''` is the program, `skills install` a subcommand. */
  const USAGE = /^Usage: smokejumper ((?:[a-z][\w-]* )*)\[options\]/;
  const pathOf = (block: string): string | undefined => USAGE.exec(block)?.[1]?.trim();

  /** What `--help` prints at the 80 columns the page promises, for the program (`''`) or one command path. */
  function helpText(path: string): string {
    const found = commandHelps(80).find((h) => h.path === path);
    if (found === undefined) throw new Error(`no command ${path}`);
    return found.help;
  }

  const helpBlocks = textBlocks.filter((block) => block.startsWith('Usage: smokejumper'));

  it('has one help block for the program and one for each command and subcommand but help', () => {
    const named = helpBlocks.map((block) => pathOf(block) || '(program)');
    expect(named.sort()).toEqual(commandHelps().map((h) => h.path || '(program)').sort());
  });

  it.each(helpBlocks.map((block) => [block.split('\n')[0] as string, block] as const))('the block "%s" is what --help prints', (usage, block) => {
    expect(block).toBe(helpText(pathOf(usage) as string));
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
