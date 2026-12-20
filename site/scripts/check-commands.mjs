// Checks that every command the site shows exists in the CLI docs (docs/cli.md, docs/review.md).
// Run from site/:  npm run check:commands
// Node 22.18+ runs the TypeScript content file directly.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const docsDir = join(here, '..', '..', 'docs');
const cliDoc = readFileSync(join(docsDir, 'cli.md'), 'utf8');
const reviewDoc = readFileSync(join(docsDir, 'review.md'), 'utf8');
const all = `${cliDoc}\n${reviewDoc}`;

const quickstart = readFileSync(join(docsDir, 'quickstart.md'), 'utf8');
const readme = readFileSync(join(here, '..', '..', 'README.md'), 'utf8');
const skillMd = readFileSync(join(here, '..', '..', 'skills', 'smokejumper', 'SKILL.md'), 'utf8');

const { commandLines, promptLines } = await import('../src/content.ts');

const headings = new Set([...cliDoc.matchAll(/^## (\S+)/gm)].map((m) => m[1]));
const problems = [];
let checked = 0;
let checkedOther = 0;

for (const line of commandLines) {
  if (line.startsWith('npx skills add')) {
    // The skills.sh installer is not this CLI: the line must appear word for word in the quickstart.
    checkedOther += 1;
    if (!quickstart.includes(line)) problems.push(`${line}: not found word for word in docs/quickstart.md`);
    continue;
  }
  const m = /^npx smokejumper\s+(.*)$/.exec(line);
  if (!m) continue; // npm i -D smokejumper, npx playwright install chromium: not this CLI
  checked += 1;
  const words = m[1].split(/\s+/);
  const sub = words[0];
  if (!headings.has(sub)) problems.push(`${line}: no "## ${sub}" section in docs/cli.md`);
  const second = words[1];
  if (second && !second.startsWith('-') && !second.startsWith('http') && !/^[./<]/.test(second)) {
    if (!all.includes(`${sub} ${second}`)) problems.push(`${line}: "${sub} ${second}" not found in the docs`);
  }
  for (const flag of words.filter((w) => w.startsWith('--'))) {
    if (!all.includes(flag)) problems.push(`${line}: flag ${flag} not found in the docs`);
  }
}

// Prompts the site tells a user to say: each must be a phrase the skill's description or the README gives.
const knownPhrases = `${skillMd.split('\n').slice(0, 5).join('\n')}\n${readme}`.toLowerCase();
for (const p of promptLines) {
  checkedOther += 1;
  if (!knownPhrases.includes(p.toLowerCase())) {
    problems.push(`prompt "${p}": not found in the SKILL.md description or README.md`);
  }
}

console.log(`checked ${checked} smokejumper command lines against docs/cli.md and docs/review.md`);
console.log(`checked ${checkedOther} skill install lines and agent prompts against quickstart.md, SKILL.md and README.md`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('all commands exist');
