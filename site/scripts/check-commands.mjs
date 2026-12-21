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
const tryContent = await import('../src/try-content.ts');
const { tryCommandLines, tryPrompts, PIN, PLAYWRIGHT, remove } = tryContent;
const skillDir = join(here, '..', '..', 'skills', 'smokejumper');
let checkedTry = 0;
/** Lines the page shows that nothing here can check against the docs: they are counted apart and printed (T27). */
const uncheckedTry = [];

const skillPin = /pinned to version (\d+\.\d+\.\d+)/.exec(skillMd)?.[1];
if (skillPin !== PIN) problems.push(`try page pins smokejumper@${PIN}, but skills/smokejumper/SKILL.md pins ${skillPin ?? 'nothing'}`);
if (!quickstart.includes(`playwright@${PLAYWRIGHT}`)) problems.push(`try page names Playwright ${PLAYWRIGHT}: not found as playwright@${PLAYWRIGHT} in docs/quickstart.md`);

for (const line of tryCommandLines) {
  // The installer's own flags (-a, -y) belong to `skills`, not to this repository: check the part the docs print.
  if (line.startsWith('npx skills add')) {
    checkedTry += 1;
    const base = line.split(' -a ')[0];
    if (!quickstart.includes(base)) problems.push(`${line}: "${base}" not found word for word in docs/quickstart.md`);
    uncheckedTry.push(`${line}   (only the part before " -a " is checked; the installer's own flags are not)`);
    continue;
  }
  const pkg = /\bsmokejumper@(\S+)/.exec(line)?.[1];
  if (pkg && pkg !== PIN) problems.push(`${line}: version ${pkg} is not the pinned ${PIN}`);
  const pw = /\bplaywright@(\S+)/.exec(line)?.[1];
  if (pw && pw !== PLAYWRIGHT) problems.push(`${line}: Playwright ${pw} is not ${PLAYWRIGHT}`);
  const m = /^npx smokejumper\s+(.*)$/.exec(line);
  if (!m) {
    // npm, npx playwright, npx skills remove, rm, git, ls: not this CLI, so nothing here can check them.
    uncheckedTry.push(line);
    continue;
  }
  checkedTry += 1;
  checkCli(line, m[1]);
}

// A prompt must be something the skill routes: a phrase of the skill's own text, found in the file it names.
const weakPrompts = [];
for (const p of tryPrompts) {
  checkedTry += 1;
  const file = join(skillDir, p.ground.file);
  if (!readFileSync(file, 'utf8').toLowerCase().includes(p.ground.phrase.toLowerCase())) {
    problems.push(`prompt "${p.say}": "${p.ground.phrase}" not found in skills/smokejumper/${p.ground.file}`);
  }
  if (!p.say.toLowerCase().includes(p.ground.phrase.toLowerCase())) weakPrompts.push(p);
}

// The clean-up (T1, T2, T9): the saved sign-ins go first, the config and the .gitignore lines last, what git holds
// is looked at before anything is removed, and no command can drop a folder or an unsaved edit the reader did not name.
const signIns = remove.steps.findIndex((s) => /delete the saved sign-ins/i.test(s.label));
const checkGit = remove.steps.findIndex((s) => s.lines.some((l) => l.text.startsWith('git ls-files')));
const removeConfig = remove.steps.findIndex((s) => s.lines.some((l) => /^rm\b.*smokejumper\.config/.test(l.text)));
const removeFolders = remove.steps.findIndex((s) => s.lines.some((l) => /^rm\b.*\bsmokejumper\b(?!\.config)/.test(l.text) && !l.text.includes('rm .auth')));
const gitignore = remove.steps.findIndex((s) => /\.gitignore/.test(s.label));
if (signIns < 0) problems.push('clean-up: no step "Delete the saved sign-ins"');
if (signIns >= 0 && !remove.steps[signIns].lines.some((l) => l.text.startsWith('rm .auth/'))) {
  problems.push('clean-up: the sign-in step has no command that deletes a named file under .auth/');
}
if (checkGit < 0) problems.push('clean-up: no step runs "git ls-files" to see what git already holds');
if (gitignore < 0) problems.push('clean-up: no step edits .gitignore');
if (signIns >= 0 && removeConfig >= 0 && signIns > removeConfig) problems.push('clean-up: the saved sign-ins are deleted after the config that names their path');
if (signIns >= 0 && gitignore >= 0 && signIns > gitignore) problems.push('clean-up: the saved sign-ins are deleted after the .gitignore line that hides them');
if (gitignore >= 0 && gitignore !== remove.steps.length - 1) problems.push('clean-up: the .gitignore step is not the last step');
if (checkGit >= 0 && [removeConfig, removeFolders].some((i) => i >= 0 && i < checkGit)) {
  problems.push('clean-up: something is removed before "git ls-files" shows what git already holds');
}
const wholePage = JSON.stringify(tryContent);
if (/git checkout\s+--\s+\.gitignore/.test(wholePage)) problems.push('the page tells the reader to run "git checkout -- .gitignore"');
if (/\brm\s+-\w*r\w*f|\brm\s+-\w*f\w*r/.test(wholePage)) problems.push('the page shows an "rm -rf" command: name each path with its own rm line');
console.log(`checked ${checked} smokejumper command lines against docs/cli.md and docs/review.md`);
console.log(`checked ${checkedTry} commands and prompts of the Try it page against the docs, SKILL.md and the pin ${PIN}`);
console.log(`NOT checked against anything: ${uncheckedTry.length} lines of the Try it page (shell, git, npm and installer lines), and the clean-up order only by the rules above:`);
for (const line of uncheckedTry) console.log(`  ${line}`);
console.log(`${weakPrompts.length} of ${tryPrompts.length} prompts are grounded by a phrase of the skill, not by the words the user says:`);
for (const p of weakPrompts) console.log(`  "${p.say}" (grounded on "${p.ground.phrase}")`);
console.log(`checked ${checkedOther} skill install lines and agent prompts against quickstart.md, SKILL.md and README.md`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('all commands exist');
