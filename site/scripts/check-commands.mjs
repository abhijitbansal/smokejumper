// Checks that every command the site shows exists in the CLI docs (docs/cli.md): the command, its subcommand, and each
// flag, which counts only when the help block of that command lists it (scripts/cli-docs.mjs; the self-test is
// scripts/check-commands.selftest.mjs).
// Run from site/:  npm run check:commands
// Node 22.18+ runs the TypeScript content file directly.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCleanup } from './check-cleanup.mjs';
import { checkCliLine, readCliDocs } from './cli-docs.mjs';
import { readUninstall } from './uninstall-doc.mjs';
import { checkBlock, checkExcerpt, readConfigSources } from './config-settings.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..');
const docsDir = join(repoRoot, 'docs');
const cliDocs = readCliDocs(docsDir);

const quickstart = readFileSync(join(docsDir, 'quickstart.md'), 'utf8');
const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
const skillMd = readFileSync(join(repoRoot, 'skills', 'smokejumper', 'SKILL.md'), 'utf8');

const { commandLines, promptLines, slash, install } = await import('../src/content.ts');
const tryContent = await import('../src/try-content.ts');
const { tryCommandLines, trySlashLines, tryPrompts, PIN, PLAYWRIGHT } = tryContent;
const { CI_PIN, ciCommandLines, ciPrompts, settings: ciSettings } = await import('../src/ci-content.ts');

const problems = [];
let checked = 0;
let checkedOther = 0;

/** One `npx smokejumper <rest>` line: the docs give its command, its subcommand and each of its flags. */
function checkCli(line, rest) {
  problems.push(...checkCliLine(cliDocs, line, rest));
}

for (const line of commandLines) {
  if (line.startsWith('npx skills add')) {
    // The skills.sh installer is not this CLI: the line must appear word for word in the quickstart.
    checkedOther += 1;
    if (!quickstart.includes(line)) problems.push(`${line}: not found word for word in docs/quickstart.md`);
    continue;
  }
  if (/^npx playwright(?!@)/.test(line)) problems.push(`${line}: not pinned; write npx playwright@${PLAYWRIGHT} (F13)`);
  const m = /^npx smokejumper\s+(.*)$/.exec(line);
  if (!m) continue; // npm i -D smokejumper, npx playwright@x install chromium: not this CLI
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
const commandsDir = join(repoRoot, 'commands');

// The slash commands (0.4.0): the names, the one-line jobs and the first words must be the ones of commands/ and the skill.
let checkedSlash = 0;
for (const name of slash.names) {
  checkedSlash += 1;
  const file = join(commandsDir, `${name}.md`);
  if (!existsSync(file)) {
    problems.push(`slash command "${name}": commands/${name}.md does not exist`);
    continue;
  }
  const description = /^description:\s*(.+)$/m.exec(readFileSync(file, 'utf8'))?.[1]?.trim();
  if (description !== slash.jobs[name]) problems.push(`slash command "${name}": the site says "${slash.jobs[name]}", commands/${name}.md says "${description}"`);
  if (!new RegExp(`^\\|\\s*\`${name}[\\s\`]`, 'm').test(skillMd)) problems.push(`slash command "${name}": no row for it in the "Jobs by first word" table of SKILL.md`);
}
for (const f of readdirSync(commandsDir).filter((x) => x.endsWith('.md'))) {
  if (!slash.names.includes(f.replace(/\.md$/, ''))) problems.push(`commands/${f} exists, but the site does not name it in slash.names`);
}
for (const line of trySlashLines) {
  checkedSlash += 1;
  const name = /^\/smokejumper-([\w-]+)/.exec(line)?.[1];
  if (!name || !slash.names.includes(name)) problems.push(`try page shows "${line}": not one of the commands ${slash.names.join(', ')}`);
}
if (!skillMd.includes('`/smokejumper-<job>` (`skills install`)')) problems.push('SKILL.md no longer says that skills install gives /smokejumper-<job>');

// The config the site shows (scripts/config-settings.mjs). The two excerpts of the main page are runs of the file
// `init` writes: a setting that is off must be at its default. The blocks of the How it works page and of the README
// are example configs: each setting they name must exist.
const sources = readConfigSources(repoRoot);
let checkedConfig = 0;
for (const run of [install.config.excerpt, install.config.block ?? []]) {
  checkedConfig += run.filter((line) => line.trim()).length;
  if (!run.length) problems.push('content.ts: install.config has an empty excerpt');
  problems.push(...checkExcerpt(sources, run).map((p) => `config excerpt ${p}`));
}
const skillDir = join(here, '..', '..', 'skills', 'smokejumper');
let checkedTry = 0;
/** Lines the two pages show that nothing here can check against the docs: they are counted apart and printed (T27). */
const uncheckedTry = [];

const skillPin = /pinned to version (\d+\.\d+\.\d+)/.exec(skillMd)?.[1];
if (skillPin !== PIN) problems.push(`try page pins smokejumper@${PIN}, but skills/smokejumper/SKILL.md pins ${skillPin ?? 'nothing'}`);
if (!quickstart.includes(`playwright@${PLAYWRIGHT}`)) problems.push(`try page names Playwright ${PLAYWRIGHT}: not found as playwright@${PLAYWRIGHT} in docs/quickstart.md`);

if (CI_PIN !== PIN) problems.push(`the CI page installs ${CI_PIN}, but the try page pins ${PIN}`);
for (const line of [...tryCommandLines, ...ciCommandLines]) {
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
  const m = /^npx (?:--yes smokejumper@\S+|smokejumper)\s+(.*)$/.exec(line);
  if (!m) {
    if (/^npx playwright(?!@)/.test(line)) problems.push(`${line}: not pinned; write npx playwright@${PLAYWRIGHT} (pnpm and Yarn can resolve another version, F13)`);
    // npm, npx playwright, npx skills remove, rm, git, ls: not this CLI, so nothing here can check them.
    uncheckedTry.push(line);
    continue;
  }
  checkedTry += 1;
  checkCli(line, m[1]);
}

// A prompt must be something the skill routes: a phrase of the skill's own text, found in the file it names.
const weakPrompts = [];
for (const p of [...tryPrompts, ...ciPrompts]) {
  checkedTry += 1;
  const file = join(skillDir, p.ground.file);
  if (!readFileSync(file, 'utf8').toLowerCase().includes(p.ground.phrase.toLowerCase())) {
    problems.push(`prompt "${p.say}": "${p.ground.phrase}" not found in skills/smokejumper/${p.ground.file}`);
  }
  if (!p.say.toLowerCase().includes(p.ground.phrase.toLowerCase())) {
    weakPrompts.push(p);
    problems.push(`prompt "${p.say}": the words the user says do not hold the phrase "${p.ground.phrase}" that the skill routes on (T27)`);
  }
}

// The How it works page (src/how-content.ts): its commands exist, its version and Playwright pins are the try page's.
const { howCommandLines, HOW_PIN, ...howContent } = await import('../src/how-content.ts');
if (HOW_PIN !== PIN) problems.push(`how page describes ${HOW_PIN}, but the try page pins ${PIN}`);
const howText = JSON.stringify([howContent, howCommandLines]);
for (const [name, pinned] of [['smokejumper', PIN], ['playwright', PLAYWRIGHT]]) {
  for (const m of howText.matchAll(new RegExp(`\\b${name}@([0-9][0-9.]*[0-9])`, 'g'))) {
    if (m[1] !== pinned) problems.push(`how page: ${name}@${m[1]} is not the pinned ${pinned}`);
  }
}
let checkedHow = 0;
for (const line of howCommandLines) {
  const m = /^npx smokejumper\s+(.*)$/.exec(line);
  if (m) {
    checkedHow += 1;
    checkCli(line, m[1]);
  } else if (/^npx playwright(?!@)/.test(line)) {
    problems.push(`${line}: not pinned; write npx playwright@${PLAYWRIGHT}`);
  }
}

// The example configs: the How it works page (section "The config") and the README (section "Config").
const readmeBlock = /^## Config\n[\s\S]*?^```yaml\n([\s\S]*?)^```/m.exec(readme)?.[1];
if (!readmeBlock) problems.push('README.md has no YAML block in its Config section');
const blocks = [
  ...ciSettings.cards.filter((c) => c.yaml).map((c) => [`CI page, "${c.name}"`, c.yaml]),
  ...(howContent.config?.cards ?? []).filter((c) => c.yaml).map((c) => [`how page, "${c.name}"`, c.yaml]),
  ...(readmeBlock ? [['README.md Config', readmeBlock.split('\n')]] : []),
];
if (!howContent.config?.cards?.some((c) => c.yaml)) problems.push('how-content.ts: config.cards shows no YAML block');
for (const [where, lines] of blocks) problems.push(...checkBlock(sources, lines).map((p) => `${where}: ${p}`));

// The clean-up (T1, T2, T9, and the slash commands): order and exact paths, in scripts/check-cleanup.mjs.
const uninstall = readFileSync(join(docsDir, 'uninstall.md'), 'utf8');
problems.push(...checkCleanup(readUninstall(uninstall), slash.names, uninstall + JSON.stringify(tryContent)));
console.log(`checked ${checked} smokejumper command lines against docs/cli.md and docs/review.md`);
console.log(`checked ${checkedTry} commands and prompts of the Try it and CI pages against the docs, SKILL.md and the pin ${PIN}`);
console.log(`NOT checked against anything: ${uncheckedTry.length} lines of the Try it and CI pages (shell, git, npm and installer lines):`);
for (const line of uncheckedTry) console.log(`  ${line}`);
console.log(`${tryPrompts.length + ciPrompts.length - weakPrompts.length} of ${tryPrompts.length + ciPrompts.length} prompts hold a phrase of the skill in the words the user says`);
console.log(`checked ${checkedSlash} slash command names and lines, and ${checkedConfig} lines of the config excerpt, against commands/, SKILL.md and the config sources`);
console.log(`checked the setting names of ${blocks.length} example configs against packages/spec/src/config-reference.ts`);
console.log(`checked ${checkedHow} smokejumper command lines and the version pins of the How it works page`);
console.log(`checked ${checkedOther} skill install lines and agent prompts against quickstart.md, SKILL.md and README.md`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('all commands exist');
