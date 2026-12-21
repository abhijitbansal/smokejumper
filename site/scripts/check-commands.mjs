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

/** One `npx smokejumper <rest>` line: its command has a section in docs/cli.md, its subcommand and flags are in the docs. */
function checkCli(line, rest) {
  const words = rest.split(/\s+/);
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
  checkCli(line, m[1]);
}

// Prompts the site tells a user to say: each must be a phrase the skill's description or the README gives.
const knownPhrases = `${skillMd.split('\n').slice(0, 5).join('\n')}\n${readme}`.toLowerCase();
for (const p of promptLines) {
  checkedOther += 1;
  if (!knownPhrases.includes(p.toLowerCase())) {
    problems.push(`prompt "${p}": not found in the SKILL.md description or README.md`);
  }
}

// The Try it page (src/try-content.ts): the same checks for its commands, plus its prompts, its version pin and
// the Playwright version it names, against the skill and the quickstart.
const { tryCommandLines, tryPrompts, PIN, PLAYWRIGHT } = await import('../src/try-content.ts');
const skillDir = join(here, '..', '..', 'skills', 'smokejumper');
let checkedTry = 0;

const skillPin = /pinned to version (\d+\.\d+\.\d+)/.exec(skillMd)?.[1];
if (skillPin !== PIN) problems.push(`try page pins smokejumper@${PIN}, but skills/smokejumper/SKILL.md pins ${skillPin ?? 'nothing'}`);
if (!quickstart.includes(`playwright@${PLAYWRIGHT}`)) problems.push(`try page names Playwright ${PLAYWRIGHT}: not found as playwright@${PLAYWRIGHT} in docs/quickstart.md`);

for (const line of tryCommandLines) {
  checkedTry += 1;
  // The installer's own flags (-a, -y) belong to `skills`, not to this repository: check the part the docs print.
  if (line.startsWith('npx skills add')) {
    const base = line.split(' -a ')[0];
    if (!quickstart.includes(base)) problems.push(`${line}: "${base}" not found word for word in docs/quickstart.md`);
    continue;
  }
  const pkg = /\bsmokejumper@(\S+)/.exec(line)?.[1];
  if (pkg && pkg !== PIN) problems.push(`${line}: version ${pkg} is not the pinned ${PIN}`);
  const pw = /\bplaywright@(\S+)/.exec(line)?.[1];
  if (pw && pw !== PLAYWRIGHT) problems.push(`${line}: Playwright ${pw} is not ${PLAYWRIGHT}`);
  const m = /^npx smokejumper\s+(.*)$/.exec(line);
  if (!m) continue; // npm, npx playwright, npx skills remove, rm, git, ls: not this CLI
  checkCli(line, m[1]);
}

// A prompt must be something the skill routes: a phrase of the skill's own text, found in the file it names.
for (const p of tryPrompts) {
  checkedTry += 1;
  const file = join(skillDir, p.ground.file);
  if (!readFileSync(file, 'utf8').toLowerCase().includes(p.ground.phrase.toLowerCase())) {
    problems.push(`prompt "${p.say}": "${p.ground.phrase}" not found in skills/smokejumper/${p.ground.file}`);
  }
}

console.log(`checked ${checked} smokejumper command lines against docs/cli.md and docs/review.md`);
console.log(`checked ${checkedTry} commands and prompts of the Try it page against the docs, SKILL.md and the pin ${PIN}`);
console.log(`checked ${checkedOther} skill install lines and agent prompts against quickstart.md, SKILL.md and README.md`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('all commands exist');
