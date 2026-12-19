import { execFileSync, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSkillCommands, SKILL_COMMAND_GUIDANCE, type CommandHelp } from './skill-commands.ts';

// Writes skills/smokejumper/references/commands.md from the built CLI's --help (D242).
// Run it again after any change to a command, a flag, a help text or a guidance line:
//   npx -y pnpm@12.23.0 gen:skill-commands
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cliDir = join(root, 'packages', 'cli');
const cliBin = join(cliDir, 'dist', 'cli.js');
const target = join('skills', 'smokejumper', 'references', 'commands.md');

/** `--help` of the program (`''`) or of one command path such as `skills install`, with no colour so Commander writes 80 columns. */
function helpOf(path: string): CommandHelp {
  const words = path === '' ? [] : path.split(' ');
  const child = spawnSync(process.execPath, [cliBin, ...words, '--help'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1' },
  });
  if (child.status !== 0) {
    process.stderr.write(child.stderr);
    process.exit(1);
  }
  return { path, help: child.stdout };
}

execFileSync(join(cliDir, 'node_modules', '.bin', 'tsup'), { cwd: cliDir, stdio: 'pipe' });
const helps = ['', ...Object.keys(SKILL_COMMAND_GUIDANCE)].map(helpOf);
writeFileSync(join(root, target), renderSkillCommands(helps));
console.log(`wrote ${target}`);
