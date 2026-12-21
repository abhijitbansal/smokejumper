// The oracle of check-commands.mjs: does docs/cli.md give this command line to this command?
// The docs print the help text of every command in a ```text block that starts `Usage: smokejumper <command> ...`.
// A flag counts for a command only when that block lists it (or the block of the global options does). In 0.3 a flag
// passed when its text stood anywhere in the docs, so `init --dev-server` passed.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** `Usage: smokejumper auth from-chrome [options] <name>` gives the key `auth from-chrome`; the global block gives ''. */
function usageKey(usageLine) {
  const words = usageLine.replace(/^Usage: smokejumper\s*/, '').split(/\s+/);
  const key = [];
  for (const w of words) {
    if (!w || w.startsWith('[') || w.startsWith('<')) break;
    key.push(w);
  }
  return key.join(' ');
}

/** The flags a help block lists: an option line starts two spaces in, `  -V, --version` or `  --flag <x>`. */
function flagsOf(block) {
  const flags = new Set();
  for (const m of block.matchAll(/^ {2}(?:-\w, )?(--[a-z][\w-]*)/gm)) flags.add(m[1]);
  return flags;
}

export function readCliDocs(docsDir) {
  const cliDoc = readFileSync(join(docsDir, 'cli.md'), 'utf8');
  /** key -> the flags of that command's own help block */
  const usages = new Map();
  for (const m of cliDoc.matchAll(/```text\n(Usage: smokejumper[^\n]*\n[\s\S]*?)```/g)) {
    const key = usageKey(m[1].split('\n')[0]);
    usages.set(key, flagsOf(m[1]));
  }
  if (!usages.has('')) throw new Error('docs/cli.md: no help block of the global options (Usage: smokejumper [options] [command])');
  return { usages, global: usages.get('') };
}

/** The longest key of the docs that starts the words: `auth from-chrome` over `auth`. */
function commandOf(docs, words) {
  for (let n = Math.min(words.length, 3); n > 0; n -= 1) {
    const key = words.slice(0, n).join(' ');
    if (key && docs.usages.has(key)) return key;
  }
  return null;
}

/** The problems of one `npx smokejumper <rest>` line; an empty list means the docs give the line to that command. */
export function checkCliLine(docs, line, rest) {
  const words = rest.split(/\s+/);
  const key = commandOf(docs, words.filter((w) => !w.startsWith('-')));
  if (!key) return [`${line}: "${words[0]}" has no help block in docs/cli.md`];
  const problems = [];
  const given = key.split(' ').length;
  const next = words.filter((w) => !w.startsWith('-'))[given];
  // A command that has subcommands in the docs (auth, spec, skills, logs) takes one of them as its next word.
  const subs = [...docs.usages.keys()].filter((k) => k.startsWith(`${key} `));
  if (subs.length > 0 && next !== undefined && !subs.includes(`${key} ${next}`)) {
    problems.push(`${line}: "${key} ${next}" has no help block in docs/cli.md (it has: ${subs.join(', ')})`);
  }
  const own = docs.usages.get(key);
  for (const flag of words.filter((w) => w.startsWith('--'))) {
    if (!own.has(flag) && !docs.global.has(flag)) problems.push(`${line}: docs/cli.md does not give ${flag} to "${key}"`);
  }
  return problems;
}
