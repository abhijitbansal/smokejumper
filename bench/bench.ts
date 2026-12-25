import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REVIEWERS, readScoring, type Reviewer, type Scoring } from './config.ts';
import { figuresOf } from './figures.ts';
import { checkReviewer, readSitting, SEALS, sealPart, type Sealed } from './material.ts';
import { printed } from './print.ts';

/** The one entry of the benchmark: `node bench/bench.ts <command> <folder>`. `README.md` gives the order. */

/** A mistake in how the command was called: exit code 2. */
class Usage extends Error {}

interface Command {
  args: string;
  help: string;
  run: (scoring: Scoring, args: string[]) => number | Promise<number>;
}

const say = (line: string): void => void process.stdout.write(`${line}\n`);

function oneOf<T extends string>(value: string | undefined, accepted: readonly T[], what: string): T {
  if (!accepted.includes(value as T)) throw new Usage(`${what}: ${JSON.stringify(value ?? '')} is not known; accepted: ${accepted.join(', ')}`);
  return value as T;
}

const COMMANDS: Record<string, Command> = {
  check: {
    args: '<A|B>',
    help: 'say what is missing or wrong in the files of one reviewer',
    run: (scoring, [who]) => {
      const reviewer: Reviewer = oneOf(who, REVIEWERS, 'reviewer');
      const problems = checkReviewer(scoring, reviewer);
      say(problems.length === 0 ? `${reviewer}: complete` : problems.join('\n'));
      return problems.length === 0 ? 0 : 1;
    },
  },
  seal: {
    args: `<${SEALS.join('|')}>`,
    help: 'write the hashes of one part, once; labels only when they are complete',
    run: (scoring, [what]) => {
      const part: Sealed = oneOf(what, SEALS, 'part');
      say(`${part}: ${sealPart(scoring, part)} files sealed`);
      return 0;
    },
  },
  score: {
    args: '',
    help: 'check every seal, then print the score and write lead/figures.json',
    run: (scoring) => {
      const data = readSitting(scoring);
      const figures = figuresOf(data);
      writeFileSync(join(scoring.folder, 'lead', 'figures.json'), `${JSON.stringify(figures, null, 1)}\n`);
      say(printed(figures, data.gone.length));
      return 0;
    },
  },
};

const usage = (): string =>
  ['usage: node bench/bench.ts <command> <folder> [arguments]', 'The folder is the private folder of one scoring; it holds scoring.json. The steps are in bench/README.md.', '', ...Object.entries(COMMANDS).map(([name, c]) => `  ${`${name} <folder> ${c.args}`.trimEnd().padEnd(44)} ${c.help}`)].join('\n');

async function main([name, folder, ...args]: string[]): Promise<number> {
  if (name === undefined || name === '--help' || name === 'help') throw new Usage(usage());
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (command === undefined) throw new Usage(`unknown command ${JSON.stringify(name)}\n${usage()}`);
  if (folder === undefined) throw new Usage(`${name} needs the private folder of the scoring`);
  return command.run(readScoring(folder), args);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exitCode = e instanceof Usage ? 2 : 1;
}
